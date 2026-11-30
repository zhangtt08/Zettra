// Opt-in: first-time DSH dependency download from the real public registry, then cache reuse on a second host start.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { mkdtemp, mkdir, readFile, writeFile, readdir, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), runtime = path.join(desktop, 'runtime-dist');
const [reportPath] = process.argv.slice(2);
assert.ok(reportPath, 'usage: dsh-real-registry-first-use.mjs <report.json>');
const registry = 'https://registry.npmjs.org/';
const fixture = await mkdtemp(path.join(os.tmpdir(), 'studio-fault-dsh-')), data = path.join(fixture, 'data'), cache = path.join(data, 'npm-cache');
await Promise.all([mkdir(data, { recursive: true }), mkdir(cache, { recursive: true })]);
const runtimeFiles = ['bridge.mjs', 'cli/index.js', 'cli/agent-studio-client.js'];
const hashFile = async (file) => createHash('sha256').update(await readFile(path.join(runtime, file))).digest('hex');
const runtimeBefore = Object.fromEntries(await Promise.all(runtimeFiles.map(async (file) => [file, await hashFile(file)])));

async function countFiles(root) {
  let total = 0, bytes = 0;
  async function visit(folder) {
    for (const entry of await readdir(folder, { withFileTypes: true }).catch(() => [])) {
      const file = path.join(folder, entry.name);
      if (entry.isDirectory()) await visit(file);
      else if (entry.isFile()) { total += 1; bytes += (await stat(file)).size; }
    }
  }
  await visit(root);
  return { total, bytes };
}
// npm writes housekeeping entries (update-notifier, session logs) on every run; only the content store proves nothing was re-downloaded.
const contentStore = async () => countFiles(path.join(cache, '_cacache/content-v2'));
const closure = path.join(cache, '_npx/38a0c23f971f9741/node_modules/@deepseek-ai/dsh/package.json');
// The fixture path reaches the engine through the environment, so leftovers are identified by process descent instead.
const owned = new Set();
async function liveOwned() {
  const { stdout } = await new Promise((resolve, reject) => {
    const probe = spawn('powershell.exe', ['-NoProfile', '-Command', 'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId | ConvertTo-Json -Compress'], { windowsHide: true });
    let text = '';
    probe.stdout.on('data', (chunk) => { text += chunk; });
    probe.on('exit', () => resolve({ stdout: text }));
    probe.on('error', reject);
  });
  const rows = JSON.parse(stdout || '[]');
  let added;
  do { added = false; for (const row of rows) if (owned.has(row.ParentProcessId) && !owned.has(row.ProcessId)) { owned.add(row.ProcessId); added = true; } } while (added);
  const alive = new Set(rows.map((row) => row.ProcessId));
  return [...owned].filter((pid) => alive.has(pid));
}
function open(env) {
  const child = spawn(path.join(runtime, 'node.exe'), [path.join(runtime, 'bridge.mjs')], { env: { ...process.env, LODY_DATA_DIR: data, LODY_SCHEDULES_DISABLED: '1', npm_config_cache: cache, npm_config_registry: registry, ...env }, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  const exited = once(child, 'exit'), pending = new Map();
  owned.add(child.pid);
  let next = 0, stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  createInterface({ input: child.stdout }).on('line', (line) => {
    let message; try { message = JSON.parse(line); } catch { return; }
    const row = pending.get(message.id);
    if (!row) return;
    pending.delete(message.id); clearTimeout(row.timer);
    if (message.ok) row.resolve(message.result); else row.reject(Error(message.error));
  });
  child.on('exit', () => { for (const row of pending.values()) { clearTimeout(row.timer); row.reject(Error('Bridge exited: ' + stderr.slice(-400))); } });
  const request = (action, payload, timeout = 240000) => new Promise((resolve, reject) => {
    const id = ++next, timer = setTimeout(() => { pending.delete(id); reject(Error('Timed out: ' + action)); }, timeout);
    pending.set(id, { resolve, reject, timer });
    child.stdin.write(JSON.stringify({ id, action, payload }) + '\n');
  });
  return { child, exited, request, stderr: () => stderr };
}
const checks = [], report = { registry, data, cache, startedAt: new Date().toISOString() };
try {
  const coldCache = await countFiles(cache);
  assert.equal(coldCache.total, 0, 'the first run must start from an empty private npm cache');

  const first = open({});
  try {
    await first.request('start');
    const config = await first.request('chatConnectAgent', { preset: 'deepseek' });
    const began = Date.now();
    const probe = await first.request('chatRefresh', { configId: config.id }, 300000);
    report.first = { ms: Date.now() - began, models: probe.models?.length || 0, error: probe.error || null, authRequired: Boolean(probe.authRequired) };
    assert.ok(!probe.error, 'the real registry first use must not report an error: ' + probe.error);
    assert.equal(Boolean(probe.authRequired), false, 'the real registry first use unexpectedly demanded authentication');
    assert.ok(report.first.models > 0, 'no model was initialized after the real registry download');
    const warmCache = await countFiles(cache);
    assert.ok(warmCache.total > coldCache.total, 'the real registry download produced no cache entries (' + warmCache.total + ' files)');
    const contentAfterFirst = await contentStore();
    assert.ok(contentAfterFirst.total > 0 && contentAfterFirst.bytes > 1024 * 1024, 'the npm content store stayed empty: ' + JSON.stringify(contentAfterFirst));
    const pinned = JSON.parse(await readFile(closure, 'utf8'));
    assert.equal(pinned.version, '0.2.1-rc.2', 'the downloaded closure is not the pinned DSH version: ' + pinned.version);
    report.first.cacheAfter = warmCache;
    report.first.contentAfter = contentAfterFirst;
    checks.push('a fresh private profile downloads the pinned DSH closure from ' + registry + ' in ' + report.first.ms + 'ms (' + warmCache.total + ' cache files, ' + Math.round(warmCache.bytes / 1048576) + ' MiB, ' + contentAfterFirst.total + ' content entries) and initializes ' + report.first.models + ' models without auth');
  } finally {
    await first.request('stop').catch(() => {});
    first.child.stdin.end();
    await first.exited.catch(() => {});
  }

  const reused = await countFiles(cache);
  const contentBefore = await contentStore();
  const second = open({});
  try {
    await second.request('start');
    const config = await second.request('chatConnectAgent', { preset: 'deepseek' });
    const began = Date.now();
    const probe = await second.request('chatRefresh', { configId: config.id }, 300000);
    report.second = { ms: Date.now() - began, models: probe.models?.length || 0, error: probe.error || null };
    assert.ok(!probe.error, 'the cached second run must not report an error: ' + probe.error);
    assert.equal(probe.models.length, report.first.models, 'the cached run exposed a different model count');
    const afterSecond = await countFiles(cache);
    const contentAfter = await contentStore();
    report.second.cacheAfter = afterSecond;
    report.second.contentAfter = contentAfter;
    report.second.housekeepingFiles = afterSecond.total - reused.total;
    assert.equal(contentAfter.total, contentBefore.total, 'the second host start added content-store entries (' + contentBefore.total + ' -> ' + contentAfter.total + '), so a real download happened again');
    assert.equal(contentAfter.bytes, contentBefore.bytes, 'the second host start wrote new content bytes (' + contentBefore.bytes + ' -> ' + contentAfter.bytes + ')');
    assert.ok(report.second.ms * 4 < report.first.ms, 'the cached start was not meaningfully faster: ' + report.second.ms + 'ms vs ' + report.first.ms + 'ms');
    checks.push('a second host start on the same cache re-initializes ' + report.second.models + ' models in ' + report.second.ms + 'ms (first run ' + report.first.ms + 'ms) with an unchanged content store; npm added ' + report.second.housekeepingFiles + ' housekeeping entries');
    // The probe must be able to fail: prove it sees the live bridge, otherwise an empty leftover list would be meaningless.
    const live = await liveOwned();
    assert.ok(live.length >= 1, 'the leftover probe cannot see a live bridge: ' + JSON.stringify(live));
    report.liveProcesses = live.length;
  } finally {
    await second.request('stop').catch(() => {});
    second.child.stdin.end();
    await second.exited.catch(() => {});
  }

  const shutdown = JSON.parse(await readFile(path.join(data, 'last-shutdown.json'), 'utf8').catch(() => ({ confirmed: null })));
  assert.equal(shutdown.confirmed, true, 'the final shutdown was not confirmed');
  assert.equal(shutdown.exitCode, 0, 'the final shutdown did not exit 0');
  const runtimeAfter = Object.fromEntries(await Promise.all(runtimeFiles.map(async (file) => [file, await hashFile(file)])));
  assert.deepEqual(runtimeAfter, runtimeBefore, 'the runtime changed during the real registry run');
  const leftovers = await liveOwned();
  assert.equal(leftovers.length, 0, 'real registry runs left owned node processes: ' + JSON.stringify(leftovers));
  checks.push('both host starts shut down confirmed with exit 0, keep the runtime bytes unchanged and leave no owned process');

  const result = { ok: true, ...report, checks, activationTested: false,
    limits: ['The download is real npm traffic to the public registry from this machine; no credentials, accounts or transcripts are involved.',
      'No model call was made: chatRefresh initializes the provider and lists models only.',
      'One private profile on one machine; it does not prove behaviour behind a corporate proxy or on another Windows install.'],
    testedAt: new Date().toISOString() };
  await mkdir(path.dirname(reportPath), { recursive: true });
  await writeFile(reportPath, JSON.stringify(result, null, 2) + '\n');
  console.log(JSON.stringify({ ok: true, checks: checks.length, first: report.first, second: report.second }));
} catch (failure) {
  const result = { ok: false, error: String(failure?.message ?? failure), ...report, checks, testedAt: new Date().toISOString() };
  await mkdir(path.dirname(reportPath), { recursive: true });
  await writeFile(reportPath, JSON.stringify(result, null, 2) + '\n');
  console.log(JSON.stringify(result));
  throw failure;
} finally {
  await delay(500);
}
