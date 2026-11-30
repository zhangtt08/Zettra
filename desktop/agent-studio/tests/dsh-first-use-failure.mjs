// Opt-in: first-time DSH dependency download failure and verified-cache recovery.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { mkdtemp, mkdir, readFile, cp, writeFile } from 'node:fs/promises';
import { randomUUID, createHash } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), runtime = path.join(desktop, 'runtime-dist');
const fixture = await mkdtemp(path.join(os.tmpdir(), 'studio-fault-dsh-')), data = path.join(fixture, 'data'), cache = path.join(data, 'npm-cache');
await Promise.all([mkdir(data, { recursive: true }), mkdir(cache, { recursive: true })]);
const runtimeFiles = ['bridge.mjs', 'cli/index.js', 'cli/agent-studio-client.js'];
const hashFile = async (file) => createHash('sha256').update(await readFile(path.join(runtime, file))).digest('hex');
const runtimeBefore = Object.fromEntries(await Promise.all(runtimeFiles.map(async (file) => [file, await hashFile(file)])));

let registryRequests = 0;
const server = http.createServer((request, response) => { registryRequests += 1; void response; setTimeout(() => request.socket.destroy(), 200); });
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;

function open(env) {
  const child = spawn(path.join(runtime, 'node.exe'), [path.join(runtime, 'bridge.mjs')], { env: { ...process.env, LODY_DATA_DIR: data, LODY_SCHEDULES_DISABLED: '1', npm_config_cache: cache, ...env }, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  const exited = once(child, 'exit'), pending = new Map();
  let next = 0;
  createInterface({ input: child.stdout }).on('line', (line) => {
    let row;
    try { row = JSON.parse(line); } catch { return; }
    const entry = pending.get(row.id);
    if (!entry) return;
    pending.delete(row.id);
    clearTimeout(entry.timer);
    row.ok ? entry.resolve(row.result) : entry.reject(Error(row.error));
  });
  child.on('exit', () => { for (const entry of pending.values()) { clearTimeout(entry.timer); entry.reject(Error('Owned engine exited')); } pending.clear(); });
  const request = (action, payload, timeout = 180000) => new Promise((resolve, reject) => {
    const id = ++next, timer = setTimeout(() => { pending.delete(id); reject(Error('Timeout ' + action)); }, timeout);
    pending.set(id, { resolve, reject, timer });
    child.stdin.write(JSON.stringify({ id, action, payload }) + '\n');
  });
  return { child, exited, request };
}

const checks = [];
const report = { syntheticOnly: true, fixture, failingRegistry: 'http://127.0.0.1:' + port + '/' };
const bridge = open({ npm_config_registry: report.failingRegistry, npm_config_fetch_retries: '0', npm_config_fetch_timeout: '5000' });
try {
  await bridge.request('start');
  const config = await bridge.request('chatConnectAgent', { preset: 'deepseek' });
  let started = Date.now();
  const firstError = await bridge.request('chatRefresh', { configId: config.id }, 120000).then(() => null, (error) => error.message);
  report.firstFailure = { ms: Date.now() - started, message: firstError };
  assert.ok(firstError, 'a first-time download failure must not be reported as success');
  assert.match(firstError, /依赖|下载|网络|npm|download|network/i, 'the failure must name the dependency download/network cause');
  assert.ok(Date.now() - started < 60000, 'the failure must be bounded');
  assert.ok(registryRequests > 0, 'the failing registry must actually have been contacted');
  checks.push('a first-time dependency download failure is bounded and names the npm network cause');

  started = Date.now();
  const retryError = await bridge.request('chatRefresh', { configId: config.id }, 120000).then(() => null, (error) => error.message);
  report.offlineRetry = { ms: Date.now() - started, message: retryError };
  assert.ok(retryError, 'the retry while the registry still fails must not pretend success');
  assert.match(retryError, /依赖|下载|网络|npm|download|network/i);
  checks.push('a retry while the registry still fails stays bounded and diagnosable');
  await bridge.request('stop').catch(() => {});
  bridge.child.stdin.end();
  await bridge.exited.catch(() => {});
  try { report.shutdown = JSON.parse(await readFile(path.join(data, 'last-shutdown.json'), 'utf8')); } catch { report.shutdown = null; }
  assert.equal(report.shutdown?.confirmed, true);
  assert.equal(report.shutdown?.exitCode, 0);
} finally {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}

const verifiedCache = path.join(desktop, 'runtime/state/magpie-integration/npm-cache');
const pinned = JSON.parse(await readFile(path.join(verifiedCache, '_npx/38a0c23f971f9741/node_modules/@deepseek-ai/dsh/package.json'), 'utf8'));
assert.equal(pinned.version, '0.2.1-rc.2');
await cp(verifiedCache, cache, { recursive: true, force: true });

const recovered = open({});
try {
  await recovered.request('start');
  const config = await recovered.request('chatConnectAgent', { preset: 'deepseek' });
  const started = Date.now();
  const probe = await recovered.request('chatRefresh', { configId: config.id }, 180000);
  report.recovery = { ms: Date.now() - started, models: probe.models?.length || 0, error: probe.error || null, authRequired: Boolean(probe.authRequired) };
  assert.ok(!probe.error, 'recovery must not report an error');
  assert.equal(Boolean(probe.authRequired), false);
  assert.ok((probe.models?.length || 0) > 0, 'the verified cached closure must initialize the provider');
  checks.push('after the verified cached closure is placed in the private npm cache and the network is restored, a fresh connect initializes the provider without auth');
} finally {
  await recovered.request('stop').catch(() => {});
  recovered.child.stdin.end();
  await recovered.exited.catch(() => {});
}

const shutdown = JSON.parse(await readFile(path.join(data, 'last-shutdown.json'), 'utf8'));
assert.equal(shutdown.confirmed, true);
assert.equal(shutdown.exitCode, 0);
const runtimeAfter = Object.fromEntries(await Promise.all(runtimeFiles.map(async (file) => [file, await hashFile(file)])));
assert.deepEqual(runtimeAfter, runtimeBefore);
const { stdout } = await new Promise((resolve, reject) => {
  const child = spawn('powershell.exe', ['-NoProfile', '-Command', `Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*${fixture.replaceAll("'", "''")}*' } | Select-Object ProcessId | ConvertTo-Json -Compress`], { windowsHide: true });
  let text = '';
  child.stdout.on('data', (chunk) => { text += chunk; });
  child.on('exit', () => resolve({ stdout: text }));
  child.on('error', reject);
});
const leftovers = stdout.trim() ? JSON.parse(stdout) : [];
assert.equal(Array.isArray(leftovers) ? leftovers.length : 0, 0);
checks.push('both runs shut down confirmed with exit 0, leave no owned process and keep the runtime bytes unchanged');

const result = { ok: true, ...report, checks, activationTested: false,
  limits: ['The registry is a local loopback server that resets connections; no real registry download was performed.',
    'Recovery uses the verified DSH npx closure copied into the private profile cache plus a host restart, not a fresh download in the same process.',
    'No real model call, account binding or daily profile was used.'] };
await mkdir(path.join(desktop, 'runtime/state/dsh-first-use'), { recursive: true });
await writeFile(path.join(desktop, 'runtime/state/dsh-first-use/report.json'), JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify(result));
