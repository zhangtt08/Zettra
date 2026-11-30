// Deterministic leg for the partial-closure repair: seed a half-installed npx closure by hand, so the
// pre-startup inspection must classify it broken and purge it, then install for real in the same host process.
// Racing a real interruption cannot be a gate (the manifest only exists at the end of npm's install), which is
// why this leg writes the exact state the repair is supposed to detect.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { mkdtemp, mkdir, readFile, writeFile, readdir, stat } from 'node:fs/promises';
import { writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { killOwnedTree } from './lib/owned-process-tree.mjs';

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), runtime = path.join(desktop, 'runtime-dist');
const [reportPath] = process.argv.slice(2);
assert.ok(reportPath, 'usage: dsh-seeded-partial-closure.mjs <report.json>');
const upstream = 'https://registry.npmjs.org/';
const hashDir = '38a0c23f971f9741', pkg = '@deepseek-ai/dsh', version = '0.2.1-rc.2';
const fixture = await mkdtemp(path.join(os.tmpdir(), 'studio-fault-dsh-')), data = path.join(fixture, 'data'), cache = path.join(data, 'npm-cache');
await Promise.all([mkdir(data, { recursive: true }), mkdir(cache, { recursive: true })]);
const runtimeFiles = ['bridge.mjs', 'cli/index.js', 'cli/agent-studio-client.js'];
const hashFile = async (file) => createHash('sha256').update(await readFile(path.join(runtime, file))).digest('hex');
const before = Object.fromEntries(await Promise.all(runtimeFiles.map(async (file) => [file, await hashFile(file)])));

let proxied = 0;
const proxyErrors = [], upstreamCache = new Map();
const recordProxyError = (where, error) => { if (proxyErrors.length < 8) proxyErrors.push(where + ': ' + String(error?.message ?? error).slice(0, 160)); };
const server = http.createServer((request, response) => {
  const target = new URL(request.url.replace(/^\//, ''), upstream).toString();
  const cached = upstreamCache.get(target);
  if (cached) { response.writeHead(200, { 'content-type': cached.type, 'content-length': cached.body.length }); response.end(cached.body); return; }
  proxied += 1;
  fetch(target, { headers: { accept: 'application/json', 'user-agent': 'npm' }, method: request.method, signal: AbortSignal.timeout(120000) })
    .then(async (upstreamResponse) => {
      const type = upstreamResponse.headers.get('content-type') || 'application/octet-stream';
      if (upstreamResponse.status === 200 && type.includes('json') && upstreamCache.size < 400) {
        const body = Buffer.from(await upstreamResponse.arrayBuffer());
        upstreamCache.set(target, { type, body });
        response.writeHead(200, { 'content-type': type, 'content-length': body.length });
        response.end(body);
        return;
      }
      response.writeHead(upstreamResponse.status || 502, { 'content-type': type });
      if (!upstreamResponse.body) { response.end(); return; }
      const stream = Readable.fromWeb(upstreamResponse.body);
      stream.on('error', (error) => recordProxyError('stream', error));
      response.on('error', (error) => recordProxyError('response', error));
      stream.pipe(response);
    })
    .catch((error) => { recordProxyError('upstream', error); response.writeHead(502, { 'content-type': 'application/json' }); response.end('{}'); });
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const localRegistry = 'http://127.0.0.1:' + server.address().port + '/';

function open() {
  const child = spawn(path.join(runtime, 'node.exe'), [path.join(runtime, 'bridge.mjs')], { env: { ...process.env, LODY_DATA_DIR: data, LODY_SCHEDULES_DISABLED: '1', npm_config_cache: cache, npm_config_registry: localRegistry, npm_config_fetch_retries: '3', npm_config_fetch_timeout: '60000' }, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  const exited = once(child, 'exit'), pending = new Map();
  let next = 0, stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  createInterface({ input: child.stdout }).on('line', (line) => {
    let message; try { message = JSON.parse(line); } catch { return; }
    const row = pending.get(message.id);
    if (!row) return;
    pending.delete(message.id); clearTimeout(row.timer);
    if (message.ok) row.resolve(message.result); else row.reject(Error(message.error));
  });
  child.on('exit', () => { for (const row of pending.values()) { clearTimeout(row.timer); row.reject(Error('Bridge exited: ' + stderr.slice(-400))); } pending.clear(); });
  const request = (action, payload, timeout = 420000) => new Promise((resolve, reject) => {
    const id = ++next, timer = setTimeout(() => { pending.delete(id); reject(Error('Timed out: ' + action)); }, timeout);
    pending.set(id, { resolve, reject, timer });
    child.stdin.write(JSON.stringify({ id, action, payload }) + '\n');
  });
  return { child, exited, request, stderr: () => stderr };
}

const closureSnapshot = async () => {
  let dirs = [];
  try { dirs = await readdir(path.join(cache, '_npx')); } catch { return []; }
  const rows = [];
  for (const dir of dirs.slice(0, 4)) {
    const declared = JSON.parse(await readFile(path.join(cache, '_npx', dir, 'package.json'), 'utf8').catch(() => 'null'))?.dependencies;
    const names = Object.keys(declared ?? {});
    let present = 0;
    for (const name of names) {
      try { await stat(path.join(cache, '_npx', dir, 'node_modules', ...name.split('/'), 'package.json')); present += 1; } catch { /* declared but not landed */ }
    }
    rows.push({ dir, declared: names.length, present, missing: names.length - present });
  }
  return rows;
};
const engineLogLines = async (pattern) => {
  const dir = path.join(data, 'logs');
  let names = []; try { names = await readdir(dir); } catch { return []; }
  const sized = [];
  for (const name of names) { try { sized.push({ name, size: (await stat(path.join(dir, name))).size }); } catch { /* unreadable */ } }
  const biggest = sized.sort((a, b) => b.size - a.size)[0];
  if (!biggest) return [];
  const text = await readFile(path.join(dir, biggest.name), 'utf8').catch(() => '');
  return text.split('\n').filter((line) => pattern.test(line)).slice(-4).map((line) => line.slice(0, 240));
};

const checks = [], report = { data, cache, localRegistry, hashDir, startedAt: new Date().toISOString() };
const unexpectedFailures = [];
const writeFailure = (error) => {
  const row = { message: String(error?.message ?? error).slice(0, 300), stack: String(error?.stack ?? error).slice(0, 900), at: new Date().toISOString() };
  unexpectedFailures.push(row);
  report.unexpectedFailures = unexpectedFailures;
  try { writeFileSync(reportPath, JSON.stringify({ ok: false, error: row.message, ...report, checks, proxyErrors }, null, 2) + String.fromCharCode(10)); } catch { /* already on stderr */ }
  console.log(JSON.stringify({ ok: false, error: row.message.slice(0, 300), stack: row.stack.split('\n').slice(0, 4).join(' | ') }));
  process.exitCode = 1;
};
process.on('uncaughtException', writeFailure);
process.on('unhandledRejection', writeFailure);

// The half state npm would have left behind: a top-level package that looks complete and a manifest that
// declares more than landed. The two seeded names below can never be fetched, so only the purge path works.
const seedRoot = path.join(cache, '_npx', hashDir);
await mkdir(path.join(seedRoot, 'node_modules', ...pkg.split('/'), 'dist'), { recursive: true });
await writeFile(path.join(seedRoot, 'package.json'), JSON.stringify({
  name: 'npx-seed',
  _npx: { packages: [pkg + '@' + version] },
  dependencies: { [pkg]: version, 'seeded-absent-dep-a': '1.0.0', 'seeded-absent-dep-b': '1.0.0' },
}, null, 2) + String.fromCharCode(10));
await writeFile(path.join(seedRoot, 'node_modules', ...pkg.split('/'), 'package.json'), JSON.stringify({ name: pkg, version, bin: { [pkg]: 'dist/index.js' } }, null, 2) + String.fromCharCode(10));
await writeFile(path.join(seedRoot, 'node_modules', ...pkg.split('/'), 'dist', 'index.js'), '');
report.seededAt = new Date().toISOString();
report.closureSeeded = await closureSnapshot();
assert.deepEqual(report.closureSeeded, [{ dir: hashDir, declared: 3, present: 1, missing: 2 }], 'the seeded half closure is not the state this leg is meant to detect: ' + JSON.stringify(report.closureSeeded));
checks.push('a private npx closure was seeded with 3 declared direct dependencies of which only the pinned package itself landed (missing 2)');

const bridge = open();
const hostPid = bridge.child.pid;
let shutdown = { confirmed: null, exitCode: null };
try {
  await bridge.request('start');
  const config = await bridge.request('chatConnectAgent', { preset: 'deepseek' });
  const refreshed = await bridge.request('chatRefresh', { configId: config.id }, 420000);
  report.probe = { ms: refreshed.ms ?? null, error: refreshed.error || null, authRequired: Boolean(refreshed.authRequired), models: (refreshed.models || []).length, proxyRequests: proxied };
  report.sameHostProcess = bridge.child.pid === hostPid && bridge.child.exitCode === null;
  assert.ok(!refreshed.error, 'the probe did not recover after the seeded half closure was cleaned: ' + String(refreshed.error).slice(0, 200));
  assert.ok((refreshed.models || []).length > 0, 'the recovered provider exposed no model');
  assert.ok(report.sameHostProcess, 'the repair was not observed inside a single host process');
  report.closureRepairLog = await engineLogLines(/has a broken npx install; purged|incomplete npx closure|purged \d+ npx cache/i);
  assert.ok((report.closureRepairLog || []).length > 0, 'the engine never logged a broken-install purge for the seeded closure, so the repair did not run');
  assert.ok(report.closureRepairLog.some((line) => /broken npx install/.test(line)), 'the purge was not the pre-startup classification: ' + JSON.stringify(report.closureRepairLog));
  const repairAt = String(report.closureRepairLog[0]).slice(0, 24);
  assert.ok(Date.parse(repairAt) >= Date.parse(report.seededAt) && Date.parse(repairAt) <= Date.parse(new Date().toISOString()),
    'the repair line is not time-ordered after the seed: ' + repairAt);
  checks.push('the same host process classified that closure broken and purged it before startup, then exposed ' + (refreshed.models || []).length + ' models: ' + String(report.closureRepairLog[0]).replace(/^.*?\[WARN\]/, '[WARN]').slice(0, 170));
  report.closureAfterRepair = await closureSnapshot();
  assert.ok((report.closureAfterRepair || []).every((row) => row.missing === 0), 'the closure still reads incomplete after the repair: ' + JSON.stringify(report.closureAfterRepair));
  assert.ok(!(report.closureAfterRepair || []).some((row) => row.declared === 3), 'the seeded manifest survived the purge: ' + JSON.stringify(report.closureAfterRepair));
  const pinned = JSON.parse(await readFile(path.join(seedRoot, 'node_modules', ...pkg.split('/'), 'package.json'), 'utf8'));
  assert.equal(pinned.version, version, 'the closure is not the pinned version after the repair: ' + pinned.version);
  checks.push('after the repair the closure reads complete (' + JSON.stringify(report.closureAfterRepair) + ') with @deepseek-ai/dsh ' + pinned.version + ' and ' + proxied + ' proxied registry requests');

  const catalog = await bridge.request('chatCatalog');
  const cached = (Array.isArray(catalog) ? catalog : []).find((row) => row.id === config.id);
  report.probeIds = (refreshed.models || []).map((row) => row.id);
  report.catalogIds = (cached?.models || []).map((row) => row.id);
  assert.ok(cached, 'the desktop catalog exposes no row for the probed config ' + config.id + ': ' + JSON.stringify((Array.isArray(catalog) ? catalog : []).map((row) => row && row.id)));
  assert.deepEqual(report.catalogIds, report.probeIds, 'the desktop catalog lost model identities after the repair');
  checks.push('the desktop catalog keeps every model id recovered in the same process');

  await bridge.request('stop').catch(() => {});
  bridge.child.stdin.end();
  await bridge.exited.catch(() => []);
  shutdown = JSON.parse(await readFile(path.join(data, 'last-shutdown.json'), 'utf8').catch(() => ({ confirmed: null })));
  assert.equal(shutdown.confirmed, true, 'the shutdown was not confirmed');
  assert.equal(shutdown.exitCode, 0, 'the shutdown did not exit 0');
} finally {
  if (bridge.child.exitCode === null) { bridge.child.kill(); await Promise.race([bridge.exited, delay(15000)]); }
  report.treeKilled = [...await killOwnedTree(hostPid)];
  report.proxyErrors = proxyErrors;
  server.close();
}
const after = Object.fromEntries(await Promise.all(runtimeFiles.map(async (file) => [file, await hashFile(file)])));
assert.deepEqual(after, before, 'the runtime changed during the seeded-closure repair measurement');
checks.push('the single host process shut down confirmed with exit ' + (shutdown.exitCode ?? 'unknown') + ' and the runtime bytes are unchanged');
report.ok = unexpectedFailures.length === 0;
report.checks = checks;
if (unexpectedFailures.length > 0) checks.push('the measurement also recorded ' + unexpectedFailures.length + ' unexpected rejection(s): ' + unexpectedFailures.map((row) => row.message).join(' / ').slice(0, 200));
report.limits = ['The half closure is written by this measurement, not by racing a real interruption: npm only writes the install-root manifest at the end of a successful install, so a broken socket cannot be a deterministic gate.',
  'One private profile under %TEMP% with its own npm cache; nothing outside it is written and no credential is involved.',
  'The endpoint is a local proxy in front of the public registry on this machine network path.'];
report.testedAt = new Date().toISOString();
await writeFile(reportPath, JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ ok: report.ok, checks: checks.length, models: report.probe.models, unexpectedFailures: unexpectedFailures.length, repair: report.closureRepairLog }));
process.exit(report.ok ? 0 : 1);
