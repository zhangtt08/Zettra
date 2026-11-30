// Diagnostic: first-time DSH preparation failure and cache recovery, private profile only.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { mkdtemp, mkdir, readFile, cp } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), runtime = path.join(desktop, 'runtime-dist');
const fixture = await mkdtemp(path.join(os.tmpdir(), 'studio-fault-dsh-')), data = path.join(fixture, 'data'), cache = path.join(data, 'npm-cache');
await Promise.all([mkdir(data, { recursive: true }), mkdir(cache, { recursive: true })]);

const server = http.createServer((request, response) => { void response; setTimeout(() => request.socket.destroy(), 200); });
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

const bridge = open({ npm_config_registry: 'http://127.0.0.1:' + port + '/', npm_config_fetch_retries: '0', npm_config_fetch_timeout: '5000' });
const report = { fixture, registry: 'http://127.0.0.1:' + port + '/' };
try {
  await bridge.request('start');
  const config = await bridge.request('chatConnectAgent', { preset: 'deepseek' });
  report.configId = config.id;
  let started = Date.now();
  try {
    const probe = await bridge.request('chatRefresh', { configId: config.id }, 180000);
    report.firstRefresh = { ms: Date.now() - started, models: probe.models?.length || 0, error: probe.error || null, authRequired: Boolean(probe.authRequired) };
  } catch (error) {
    report.firstRefresh = { ms: Date.now() - started, threw: error.message };
  }
  started = Date.now();
  try {
    const page = await bridge.request('chatRead', { sessionId: randomUUID() }, 30000);
    report.readAfterFailure = { meta: page.meta?.status };
  } catch (error) {
    report.readAfterFailure = { threw: error.message };
  }
  await cp(path.join(desktop, 'runtime/state/magpie-integration/npm-cache'), cache, { recursive: true, force: true });
  started = Date.now();
  try {
    const probe = await bridge.request('chatRefresh', { configId: config.id }, 180000);
    report.offlineRetry = { ms: Date.now() - started, models: probe.models?.length || 0, error: probe.error || null, authRequired: Boolean(probe.authRequired) };
  } catch (error) {
    report.offlineRetry = { ms: Date.now() - started, threw: error.message };
  }
  await bridge.request('stop').catch(() => {});
  bridge.child.stdin.end();
  await bridge.exited.catch(() => {});
  try { report.shutdown = JSON.parse(await readFile(path.join(data, 'last-shutdown.json'), 'utf8')); } catch { report.shutdown = null; }
  try {
    const log = await readFile(path.join(data, 'logs', '2026-10-31.log'), 'utf8');
    const lines = log.split(String.fromCharCode(10)).filter((line) => line.includes('[acp-startup] stderr'));
    report.firstStderr = lines.slice(0, 6).map((line) => line.slice(0, 400));
  } catch (error) { report.firstStderr = ['unreadable: ' + error.message]; }
  await cp(path.join(desktop, 'runtime/state/magpie-integration/npm-cache'), cache, { recursive: true, force: true });
  const recovered = open({});
  try {
    await recovered.request('start');
    const again = await recovered.request('chatConnectAgent', { preset: 'deepseek' });
    started = Date.now();
    const probe = await recovered.request('chatRefresh', { configId: again.id }, 180000);
    report.recoveredRefresh = { ms: Date.now() - started, models: probe.models?.length || 0, error: probe.error || null, authRequired: Boolean(probe.authRequired) };
  } catch (error) {
    report.recoveredRefresh = { ms: Date.now() - started, threw: error.message };
  } finally {
    await recovered.request('stop').catch(() => {});
    recovered.child.stdin.end();
    await recovered.exited.catch(() => {});
  }
  console.log(JSON.stringify(report, null, 1));
  console.log('logs', path.join(data, 'logs'));
} finally {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}
