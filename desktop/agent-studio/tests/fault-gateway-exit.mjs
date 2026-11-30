// Opt-in fault: the gateway dies after a provider turn has already been dispatched.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), runtime = path.join(desktop, 'runtime-dist');
const fixture = await mkdtemp(path.join(os.tmpdir(), 'studio-gateway-')), data = path.join(fixture, 'data'), capture = path.join(fixture, 'prompts.jsonl');
await mkdir(data, { recursive: true });
const checks = [];

let requests = 0, releaseRequest;
const received = new Promise((resolve) => { releaseRequest = resolve; });
const hold = (request, response) => { requests += 1; releaseRequest(); void response; };
const server = http.createServer(hold);
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;

function open() {
  const child = spawn(path.join(runtime, 'node.exe'), [path.join(runtime, 'bridge.mjs')], { env: { ...process.env, LODY_DATA_DIR: data, LODY_SCHEDULES_DISABLED: '1' }, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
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
  const request = (action, payload) => new Promise((resolve, reject) => {
    const id = ++next, timer = setTimeout(() => { pending.delete(id); reject(Error('Timeout ' + action)); }, 60000);
    pending.set(id, { resolve, reject, timer });
    child.stdin.write(JSON.stringify({ id, action, payload }) + '\n');
  });
  return { child, exited, request };
}

const users = (page) => (page.turns || []).filter((turn) => turn.role === 'user');
const notices = (page) => (page.turns || []).flatMap((turn) => (turn.items || []).filter((item) => item.type === 'system_notice'));
const assistantUnfinished = (page) => (page.turns || []).some((turn) => turn.role === 'assistant' && !turn.finished);
const settle = async (instance, sessionId, deadline = 45000) => {
  const end = Date.now() + deadline;
  while (Date.now() < end) {
    const page = await instance.request('chatRead', { sessionId });
    const user = users(page).find((turn) => turn.status !== 'processing');
    if (user && !assistantUnfinished(page) && page.meta?.status?.type === 'idle') return page;
    await delay(150);
  }
  throw Error('Gateway fault turn did not settle');
};
const captured = async () => (await readFile(capture, 'utf8')).trim().split('\n').filter(Boolean).length;

const bridge = open();
let config;
try {
  await bridge.request('start');
  config = await bridge.request('chatAddAgent', { name: 'Gateway ACP', agentType: 'codex', cliType: 'custom', env: { GATEWAY_URL: 'http://127.0.0.1:' + port + '/v1' }, customAcp: { command: path.join(runtime, 'node.exe'), args: [path.join(desktop, 'tests/fixtures/gateway-acp.mjs'), capture] } });
  await bridge.request('chatRefresh', { configId: config.id });

  // 1) Kill the gateway after the provider call is already in flight.
  const input = { sessionId: randomUUID(), turnId: randomUUID(), configId: config.id, model: 'native/synthetic', text: 'gateway mid-call' };
  await bridge.request('chatSend', input);
  await Promise.race([received, delay(20000).then(() => { throw Error('Gateway never received the in-flight request'); })]);
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  const page = await settle(bridge, input.sessionId);
  assert.equal(users(page).length, 1);
  assert.equal(users(page)[0].status, 'failed');
  assert.equal(assistantUnfinished(page), false);
  const failure = notices(page).filter((item) => item.name === 'chat_failed');
  assert.equal(failure.length, 1, 'one failure notice for one interrupted provider call');
  assert.ok((failure[0].meta?.reason || '').length > 0, 'the failure carries a reason');
  assert.equal(requests, 1);
  assert.equal(await captured(), 1);
  checks.push('a gateway exit after dispatch fails the turn once with one notice, one input and no automatic provider retry');

  // 2) Recover the gateway and send a fresh turn.
  const restored = http.createServer((request, response) => {
    requests += 1;
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({ data: [{ id: 'synthetic/model', name: 'Synthetic' }] }));
  });
  for (let attempt = 0; ; attempt += 1) {
    try { await new Promise((resolve, reject) => { restored.once('error', reject); restored.listen(port, '127.0.0.1', () => { restored.removeListener('error', reject); resolve(); }); }); break; }
    catch (error) { if (attempt >= 20) throw error; await delay(250); }
  }
  try {
    const next = { sessionId: randomUUID(), turnId: randomUUID(), configId: config.id, model: 'native/synthetic', text: 'gateway back' };
    await bridge.request('chatSend', next);
    const recovered = await settle(bridge, next.sessionId, 30000);
    assert.equal(users(recovered)[0].status, 'handled');
    assert.equal(notices(recovered).length, 0);
    assert.equal(requests, 2);
    assert.equal(await captured(), 2);
    checks.push('after the gateway returns a fresh turn succeeds without resending the failed input');
  } finally {
    restored.closeAllConnections();
    await new Promise((resolve) => restored.close(resolve));
  }
} finally {
  await bridge.request('stop').catch(() => {});
  bridge.child.stdin.end();
  await bridge.exited.catch(() => {});
}

const report = { ok: true, syntheticOnly: true, fixture, checks, activationTested: false,
  limits: ['Synthetic ACP and loopback gateway only; no real provider, model or daily profile.', 'One in-flight call and one recovery turn; not a gateway fleet or retry-policy benchmark.'] };
await mkdir(path.join(desktop, 'runtime/state/fault-gateway'), { recursive: true });
await writeFile(path.join(desktop, 'runtime/state/fault-gateway/report.json'), JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report));
