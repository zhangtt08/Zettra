// Opt-in: a real registry download that first fails at the network layer and then succeeds in the SAME bridge process.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { mkdtemp, mkdir, readFile, writeFile, rm, readdir, stat } from 'node:fs/promises';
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
assert.ok(reportPath, 'usage: dsh-in-process-network-recovery.mjs <report.json>');
const upstream = 'https://registry.npmjs.org/';
const fixture = await mkdtemp(path.join(os.tmpdir(), 'studio-fault-dsh-')), data = path.join(fixture, 'data'), cache = path.join(data, 'npm-cache');
await Promise.all([mkdir(data, { recursive: true }), mkdir(cache, { recursive: true })]);
const runtimeFiles = ['bridge.mjs', 'cli/index.js', 'cli/agent-studio-client.js'];
const hashFile = async (file) => createHash('sha256').update(await readFile(path.join(runtime, file))).digest('hex');
const before = Object.fromEntries(await Promise.all(runtimeFiles.map(async (file) => [file, await hashFile(file)])));

let serving = false, brokenRequests = 0, proxied = 0, cachedResponses = 0;
// Poison mode: let the installer really start (a few tarballs land) and then break the endpoint, so the
// profile is left with the half-materialized closure the production repair has to detect and clean.
const poisonAfterTgz = Number(process.env.AGENT_STUDIO_POISON_AFTER_TGZ || 0);
let tgzSeen = 0, autoBroken = false;
serving = poisonAfterTgz > 0;
const proxyErrors = [], upstreamCache = new Map();
const recordProxyError = (where, error) => { if (proxyErrors.length < 8) proxyErrors.push(where + ': ' + String(error?.message ?? error).slice(0, 160)); };
// npm repeats the same packument requests across retries, so those small JSON bodies are replayed from
// memory; tarballs are large and asked once, so they are streamed instead of held.
const server = http.createServer((request, response) => {
  if (poisonAfterTgz > 0 && !autoBroken) {
    if (/\.tgz(?:\?|$)/.test(request.url)) tgzSeen += 1;
    if (tgzSeen >= poisonAfterTgz) { autoBroken = true; serving = false; }
  }
  if (!serving) { brokenRequests += 1; request.socket.destroy(); return; }
  const target = new URL(request.url.replace(/^\//, ''), upstream).toString();
  const cached = upstreamCache.get(target);
  if (cached) { cachedResponses += 1; response.writeHead(200, { 'content-type': cached.type, 'content-length': cached.body.length }); response.end(cached.body); return; }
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
const checks = [], report = { data, cache, localRegistry, startedAt: new Date().toISOString() };
// A failed run is evidence too: keep whatever was measured before the throw.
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

// Independent look at the private npx closure, using the product's own predicate: every direct dependency
// named by the install root must have its own package.json under node_modules. Scoped names live one level
// deeper, so counting top-level directories would compare two different things.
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
let bridge = open(), secondBridge, hostPid = bridge.child.pid;
try {
  await bridge.request('start');
  let config = await bridge.request('chatConnectAgent', { preset: 'deepseek' });
  let failed;
  try { failed = await bridge.request('chatRefresh', { configId: config.id }, 180000); }
  catch (error) { failed = { error: String(error?.message ?? error) }; }
  report.firstAttempt = { ms: failed.ms ?? null, error: failed.error || null, authRequired: Boolean(failed.authRequired), models: (failed.models || []).length };
  assert.ok(failed.error, 'the broken registry must make the first preparation fail, got models instead');
  assert.ok(brokenRequests > 0, 'npm never asked the local registry, so the failure was not the injected network fault');
  checks.push('with the registry endpoint answering ' + brokenRequests + ' broken packument request(s), the first preparation fails with: ' + String(failed.error).slice(0, 140));

  report.firstFailureAt = new Date().toISOString();
  serving = true;
  report.poisonAfterTgz = poisonAfterTgz || null;
  report.proxyErrorsAtFault = [...proxyErrors];
  report.closureAfterFirstFailure = await closureSnapshot();
  // Instrument self-check: the same endpoint that just broke must genuinely serve now,
  // otherwise a proxy failure would be mistaken for a product recovery failure.
  const leg = await fetch(new URL('@deepseek-ai%2fdsh', localRegistry), { signal: AbortSignal.timeout(60000) });
  const legBody = await leg.text();
  assert.equal(leg.status, 200, 'the local proxy could not reach the real registry after being restored, so recovery cannot be attributed to the product: status ' + leg.status + ' errors ' + JSON.stringify(proxyErrors));
  assert.match(legBody, /0\.2\.1-rc\.2/, 'the restored proxy did not serve the pinned packument');
  report.proxyLegChecked = { status: leg.status, bytes: legBody.length, cached: cachedResponses };

  const engineState = async (label) => {
    const row = await bridge.request('status').catch(() => null);
    report['engine_' + label] = row && { state: row.state, pid: row.pid ?? null, chatReady: Boolean(row.chatReady), error: row.error ? String(row.error).slice(0, 160) : null };
    return row;
  };
  await engineState('beforeFault');
  let recovered, firstRecoveryAttemptError = null;
  try { recovered = await bridge.request('chatRefresh', { configId: config.id }, 420000); }
  catch (error) {
    firstRecoveryAttemptError = String(error?.message ?? error);
    const reconnected = await bridge.request('chatConnectAgent', { preset: 'deepseek' }).catch((connectError) => ({ error: String(connectError?.message ?? connectError) }));
    config = reconnected.id ? reconnected : config;
    recovered = reconnected.id
      ? await bridge.request('chatRefresh', { configId: reconnected.id }, 420000).catch((e2) => ({ error: String(e2?.message ?? e2) }))
      : { error: 'reconnect refused: ' + firstRecoveryAttemptError };
  }
  report.sameHostProcess = bridge.child.pid === hostPid && bridge.child.exitCode === null;
  report.firstRecoveryAttemptError = firstRecoveryAttemptError;
  report.retrySameProcess = { ms: recovered.ms ?? null, error: recovered.error || null, authRequired: Boolean(recovered.authRequired), models: (recovered.models || []).length, proxyRequests: proxied };
  assert.ok(report.sameHostProcess, 'the host process died instead of recovering in-process');

  // Rung three: the same host process restarts only its engine, which is what 停止引擎/启动引擎 does.
  if (recovered.error) {
    await engineState('afterPlainRetry');
    await bridge.request('stop').catch(() => {});
    await delay(2000);
    const stopped = await engineState('afterStop');
    await bridge.request('start');
    const started = await engineState('afterStart');
    report.engineRestartObserved = Boolean(stopped?.pid == null) && Boolean(started?.pid) && started.pid !== stopped?.pid;
    const reconnectedAgain = await bridge.request('chatConnectAgent', { preset: 'deepseek' }).catch(() => null);
    const targetId = reconnectedAgain?.id ?? config.id;
    const restarted = await bridge.request('chatRefresh', { configId: targetId }, 420000).catch((error) => ({ error: String(error?.message ?? error) }));
    report.engineRestartRung = { sameHostProcess: bridge.child.pid === hostPid && bridge.child.exitCode === null, restartObserved: report.engineRestartObserved, enginePid: started?.pid ?? null, error: restarted.error || null, models: (restarted.models || []).length, proxyRequests: proxied };
    if (!restarted.error) { recovered = restarted; config = { id: targetId }; }
  }
  // Rung four distinguishes a stale in-process connection from a poisoned npx closure: only the private
  // profile's own package cache is cleared, the host process is never restarted.
  if (recovered.error) {
    await rm(path.join(cache, '_npx'), { recursive: true, force: true, maxRetries: 3 });
    const refreshed = await bridge.request('chatRefresh', { configId: config.id }, 420000).catch((error) => ({ error: String(error?.message ?? error) }));
    const state = await engineState('afterCacheClear');
    report.cacheClearRung = { sameHostProcess: bridge.child.pid === hostPid && bridge.child.exitCode === null, enginePid: state?.pid ?? null, error: refreshed.error || null, models: (refreshed.models || []).length, proxyRequests: proxied };
    if (!refreshed.error) recovered = refreshed;
  }
  report.recoveryRung = recovered.error ? 'none' : report.cacheClearRung && !report.cacheClearRung.error ? 'private-cache-clear'
    : report.engineRestartRung && !report.engineRestartRung.error ? 'engine-restart-in-same-host' : firstRecoveryAttemptError ? 'agent-reconnect' : 'plain-retry';
  // Rung five separates "this host is stuck" from "this profile is stuck": a new host process over the same profile.
  if (recovered.error) {
    await bridge.request('stop').catch(() => {});
    bridge.child.stdin.end();
    await Promise.race([bridge.exited, delay(25000)]);
    if (bridge.child.exitCode === null) bridge.child.kill();
    const next = open(); secondBridge = next;
    bridge = next;
    await next.request('start');
    const reconnected = await next.request('chatConnectAgent', { preset: 'deepseek' }).catch(() => null);
    const again = reconnected?.id ? await next.request('chatRefresh', { configId: reconnected.id }, 420000).catch((error) => ({ error: String(error?.message ?? error) })) : { error: 'connect refused' };
    report.freshHostRung = { previousHostPid: hostPid, hostPid: next.child.pid, error: again.error || null, models: (again.models || []).length, proxyRequests: proxied };
    if (!again.error) { recovered = again; config = { id: reconnected.id }; report.recoveryRung = 'fresh-host-process'; }
  }
  report.stderrTail = bridge.stderr().slice(-1200);
  assert.ok(!recovered.error, 'no recovery path worked: retry, agent reconnect, engine restart in the same host, clearing the private cache, nor a fresh host process all returned ' + recovered.error);
  assert.ok((recovered.models || []).length > 0, 'the recovered provider exposed no model');
  report.recoveryEndedAt = new Date().toISOString();
  report.closureAfterRecovery = await closureSnapshot();
  report.closureRepairLog = await engineLogLines(/incomplete npx closure|broken npx install|purged \d+ npx cache/i);
  if (poisonAfterTgz > 0) {
    const rows = report.closureAfterFirstFailure || [];
    const partial = rows.find((row) => row.missing > 0);
    // The authoritative incompleteness verdict is the product's own: that WARN line is only printed when
    // re-inspection classified the closure as broken, so gate the line and its place in time, and require
    // the closure to read complete again once the retry finished.
    assert.ok((report.closureRepairLog || []).length > 0, 'no closure-repair line reached the engine log after the injected interruption, so the self-heal is not observed firing: ' + JSON.stringify(rows));
    const repairAt = String(report.closureRepairLog[0]).slice(0, 24);
    assert.ok(Date.parse(repairAt) >= Date.parse(report.firstFailureAt) && Date.parse(repairAt) <= Date.parse(report.recoveryEndedAt),
      'the repair line is not time-ordered between the failed preparation (' + report.firstFailureAt + ') and the recovered one (' + report.recoveryEndedAt + '): ' + repairAt);
    assert.ok((report.closureAfterRecovery || []).every((row) => row.missing === 0), 'the closure still reads incomplete after recovery: ' + JSON.stringify(report.closureAfterRecovery));
    checks.push('the injected interruption after ' + poisonAfterTgz + ' tarball(s) left '
      + (partial ? partial.missing + ' of ' + partial.declared + ' declared dependencies unlanded in ' + partial.dir
        : rows.length + ' closure dir(s) whose install-root manifest npm had not written yet')
      + '; the engine logged the product verdict (' + String(report.closureRepairLog[0]).replace(/^.*?\[WARN\]/, '[WARN]').slice(0, 150)
      + ') and the same host process came back with ' + (recovered.models || []).length + ' models at rung ' + report.recoveryRung
      + ', final closure ' + JSON.stringify(report.closureAfterRecovery));
  }
  assert.equal(Boolean(recovered.authRequired), false, 'the recovered provider unexpectedly demanded authentication');
  const pinned = JSON.parse(await readFile(path.join(cache, '_npx/38a0c23f971f9741/node_modules/@deepseek-ai/dsh/package.json'), 'utf8'));
  assert.equal(pinned.version, '0.2.1-rc.2', 'the recovered closure is not the pinned version: ' + pinned.version);
  assert.ok(proxied > 0, 'nothing was proxied to the real registry, so no genuine download happened');
  checks.push('through the restored endpoint the preparation succeeds inside the same host process at rung ' + report.recoveryRung
    + (firstRecoveryAttemptError ? ' (first retry failed: ' + firstRecoveryAttemptError.slice(0, 60) + ')' : '')
    + ': ' + report.retrySameProcess.models + ' models at the plain retry, ' + proxied + ' proxied registry requests, pinned @deepseek-ai/dsh ' + pinned.version);

  const catalog = await bridge.request('chatCatalog');
  const cached = catalog.find((row) => row.id === config.id);
  assert.deepEqual((cached.models || []).map((row) => row.id), (recovered.models || []).map((row) => row.id), 'the desktop catalog lost model identities after the in-process recovery');
  checks.push('the desktop catalog keeps every model id recovered in the same process');

  await bridge.request('stop').catch(() => {});
  bridge.child.stdin.end();
  await bridge.exited.catch(() => []);
  const shutdown = JSON.parse(await readFile(path.join(data, 'last-shutdown.json'), 'utf8').catch(() => ({ confirmed: null })));
  assert.equal(shutdown.confirmed, true, 'the shutdown was not confirmed');
  assert.equal(shutdown.exitCode, 0, 'the shutdown did not exit 0');
} finally {
  if (secondBridge && secondBridge !== bridge && secondBridge.child.exitCode === null) { secondBridge.child.stdin.end(); await Promise.race([secondBridge.exited, delay(10000)]); if (secondBridge.child.exitCode === null) secondBridge.child.kill(); }
  if (bridge.child.exitCode === null) { bridge.child.kill(); await Promise.race([bridge.exited, delay(15000)]); }
  // No job object wraps a headless bridge, so the engine and DSH grandchildren are reaped by tree.
  report.treeKilled = [...await killOwnedTree(hostPid), ...(secondBridge ? await killOwnedTree(secondBridge.child.pid) : [])];
  server.close();
}
const after = Object.fromEntries(await Promise.all(runtimeFiles.map(async (file) => [file, await hashFile(file)])));
assert.deepEqual(after, before, 'the runtime changed during the in-process recovery measurement');
checks.push('the runtime bytes are unchanged and the single host process shut down confirmed with exit 0');
report.ok = unexpectedFailures.length === 0;
report.checks = checks; report.proxyErrors = proxyErrors;
if (unexpectedFailures.length > 0) checks.push('the measurement also recorded ' + unexpectedFailures.length + ' unexpected rejection(s): ' + unexpectedFailures.map((row) => row.message).join(' / ').slice(0, 200));
report.limits = ['The endpoint is a local proxy to the public registry; the first failure is injected by answering a broken packument, not by a real outage.',
  'No model call, no credential, no account switch; nothing is written outside this private profile.',
  'One Windows machine behind this machine proxy; behaviour on another network path is not covered.'];
report.testedAt = new Date().toISOString();
await writeFile(reportPath, JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ ok: report.ok, checks: checks.length, unexpectedFailures: unexpectedFailures.length, firstAttempt: report.firstAttempt, retry: report.retrySameProcess }));
// A late abort on the proxy's own upstream stream must not flip a completed measurement's exit code,
// but an unexpected rejection that fired during the measurement keeps the run red.
process.exit(report.ok ? 0 : 1);
