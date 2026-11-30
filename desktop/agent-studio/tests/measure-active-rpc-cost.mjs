// Measure the cost shape the activity index is meant to remove: one Machine RPC round trip against the shipped
// runtime, timed N times in sequence (the busy-check loop today) and once (what the index will cost).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { request as machineRequest, socketPaths } from '../runtime/local-client.mjs';
import { fileURLToPath } from 'node:url';

const desktop = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const runtime = path.join(desktop, 'runtime-dist');
const [reportPath, sessionCountArg] = process.argv.slice(2);
assert.ok(reportPath, 'usage: measure-active-rpc-cost.mjs <report.json> [sessions=81]');
const sessions = Number(sessionCountArg || 81);
const fixture = await mkdtemp(path.join(os.tmpdir(), 'studio-fault-rpccost-'));
const data = path.join(fixture, 'data');
await mkdir(data, { recursive: true });
const files = ['bridge.mjs', 'cli/index.js', 'cli/agent-studio-client.js'];
const hashFile = async (file) => createHash('sha256').update(await readFile(path.join(runtime, file))).digest('hex');
const before = Object.fromEntries(await Promise.all(files.map(async (file) => [file, await hashFile(file)])));

const child = spawn(path.join(runtime, 'node.exe'), [path.join(runtime, 'bridge.mjs')], {
  env: { ...process.env, LODY_DATA_DIR: data, LODY_SCHEDULES_DISABLED: '1' }, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
});
const pending = new Map();
let next = 0;
let stderr = '';
child.stderr.on('data', (chunk) => { stderr += chunk; });
createInterface({ input: child.stdout }).on('line', (line) => {
  let message; try { message = JSON.parse(line); } catch { return; }
  const row = pending.get(message.id);
  if (!row) return;
  pending.delete(message.id); clearTimeout(row.timer);
  message.ok ? row.resolve(message.result) : row.reject(Error(message.error));
});
const request = (action, payload, timeout = 60000) => new Promise((resolve, reject) => {
  const id = ++next, timer = setTimeout(() => { pending.delete(id); reject(Error('Timed out: ' + action)); }, timeout);
  pending.set(id, { resolve, reject, timer });
  child.stdin.write(JSON.stringify({ id, action, payload }) + '\n');
});

const report = { data, sessions, startedAt: new Date().toISOString(), timings: {} };
try {
  assert.equal((await request('start')).state, 'ready', 'the shipped runtime did not report ready');
  const catalog = JSON.parse(await readFile(path.join(data, 'workspace-catalog.json'), 'utf8'));
  const workspace = catalog.workspaces.find((row) => row.state === 'active') ?? catalog.workspaces[0];
  assert.ok(workspace && catalog.machine, 'no workspace/machine in the private catalog');
  const machineId = catalog.machine.machineId, workspaceId = workspace.workspaceId;
  // One non-existent session id per probe: the handler answers from the same in-memory map the busy check reads,
  // so the cost measured here is the envelope + dispatch + round trip, which is what multiplies per session.
  const probe = (index) => machineRequest(socketPaths(data).control, '/machine-rpc', { method: 'session/get-active-invocation-context', machineId, workspaceId, params: { sessionId: 'probe-' + index } }, 30000);
  for (let warm = 0; warm < 3; warm += 1) await probe(warm);
  const each = [];
  for (let index = 0; index < sessions; index += 1) { const t0 = performance.now(); await probe(index); each.push(Number((performance.now() - t0).toFixed(2))); }
  const serial = Number(each.reduce((a, b) => a + b, 0).toFixed(1));
  const tBatch = performance.now();
  const concurrent = await Promise.all(Array.from({ length: sessions }, (_, index) => probe(index)));
  const concurrentMs = Number((performance.now() - tBatch).toFixed(1));
  report.timings = {
    perCallMs: { mean: Number((serial / sessions).toFixed(2)), min: Math.min(...each), max: Math.max(...each), p95: each.slice().sort((a, b) => a - b)[Math.floor(sessions * 0.95) - 1] },
    serialTotalMs: serial,
    concurrentTotalMs: concurrentMs,
    oneCallMs: each[0],
  };
  report.answers = { probesAnswered: concurrent.length, sample: concurrent[0] };
  assert.ok(sessions >= 1 && Number.isFinite(serial) && serial > 0, 'the serial timing came out non-positive');
  assert.ok(report.timings.perCallMs.mean > 0, 'mean per-call latency was not positive');

  await request('stop');
  const receipt = JSON.parse(await readFile(path.join(data, 'last-shutdown.json'), 'utf8'));
  assert.equal(receipt.confirmed, true, 'the runtime did not confirm its shutdown');
  const exited = once(child, 'exit');
  child.stdin.end();
  await Promise.race([exited, delay(20000)]);
  const after = Object.fromEntries(await Promise.all(files.map(async (file) => [file, await hashFile(file)])));
  assert.deepEqual(after, before, 'the shipped runtime bytes changed during the measurement');
  report.ok = true;
  report.shutdown = receipt;
  report.runtimeUnchanged = true;
} catch (error) {
  report.ok = false; report.error = String(error?.message ?? error).slice(0, 300);
  try { child.kill(); } catch { /* already gone */ }
}
await writeFile(reportPath, JSON.stringify(report, null, 2) + '\n');
await rm(fixture, { recursive: true, force: true }).catch(() => { /* the outer reclaim handles it */ });
console.log(JSON.stringify({ ok: report.ok, timings: report.timings, error: report.error ?? null }));
process.exit(report.ok ? 0 : 1);
