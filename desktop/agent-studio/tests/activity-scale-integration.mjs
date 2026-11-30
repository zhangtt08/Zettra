// Real private sessions and RPC; synthetic ACP only, not simultaneous model capacity.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { randomUUID, createHash } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { request as localRequest, socketPaths } from '../runtime/local-client.mjs';

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [reportPath] = process.argv.slice(2);
assert.ok(reportPath && path.isAbsolute(reportPath), 'Supply a new absolute report path');
try { await readFile(reportPath); throw Error('Preserve prior report'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
const runtime = path.join(desktop, 'runtime-dist');
const fixture = await mkdtemp(path.join(os.tmpdir(), 'studio-collaboration-acp-'));
const data = path.join(fixture, 'engine'), native = path.join(fixture, 'native'), capture = path.join(fixture, 'prompts.jsonl');
await mkdir(data); await mkdir(native); await writeFile(capture, '');
const sentinels = ['.codex/sessions/preserved.jsonl', '.dsh/sessions/preserved.jsonl'];
for (const name of sentinels) { const file = path.join(native, name); await mkdir(path.dirname(file), { recursive: true }); await writeFile(file, 'SYNTHETIC_NATIVE_HISTORY'); }
const hash = async file => createHash('sha256').update(await readFile(file)).digest('hex');
const runtimeSha256 = Object.fromEntries(await Promise.all(['bridge.mjs', 'cli/index.js', 'cli/agent-studio-client.js'].map(async name => [name, await hash(path.join(runtime, name))])));
const child = spawn(path.join(runtime, 'node.exe'), [path.join(runtime, 'bridge.mjs')], { env: { ...process.env, LODY_DATA_DIR: data, AGENT_STUDIO_NATIVE_HOME: native }, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
const exited = once(child, 'exit'), pending = new Map(); let sequence = 0;
child.stderr.resume(); child.stdin.on('error', () => {});
createInterface({ input: child.stdout }).on('line', line => {
  let reply; try { reply = JSON.parse(line); } catch { return; }
  const waiter = pending.get(reply.id); if (!waiter) return;
  pending.delete(reply.id); clearTimeout(waiter.timer); reply.ok ? waiter.resolve(reply.result) : waiter.reject(Error(reply.error));
});
child.on('exit', () => { for (const waiter of pending.values()) { clearTimeout(waiter.timer); waiter.reject(Error('Owned scale bridge exited')); } pending.clear(); });
const request = (action, payload) => new Promise((resolve, reject) => {
  const id = ++sequence, timer = setTimeout(() => { pending.delete(id); reject(Error('Scale request deadline: ' + action)); }, 90000);
  pending.set(id, { resolve, reject, timer }); child.stdin.write(JSON.stringify({ id, action, payload }) + '\n');
});
async function until(read) {
  const deadline = Date.now() + 120000;
  while (Date.now() < deadline) { const result = await read(); if (result) return result; await delay(50); }
  throw Error('Scale readiness deadline');
}
let machineId, workspaceId;
const rpc = async (method, params = {}) => {
  const reply = await localRequest(socketPaths(data).control, '/machine-rpc', { method, machineId, workspaceId, params }, 30000);
  assert.equal(reply.ok, true); return reply.result;
};
const readAll = async sessionId => {
  let page = await request('chatRead', { sessionId }); const turns = [...page.turns], cursors = new Set();
  while (page.cursor) { assert.ok(!cursors.has(page.cursor)); cursors.add(page.cursor); page = await request('chatRead', { sessionId, cursor: page.cursor }); turns.unshift(...page.turns); }
  return turns;
};
const sessions = Array.from({ length: 81 }, () => ({ sessionId: randomUUID(), turnId: randomUUID() }));
const checks = []; let ok = false, failure, shutdown, timings;
try {
  assert.equal((await request('start')).state, 'ready');
  const catalog = JSON.parse(await readFile(path.join(data, 'workspace-catalog.json'), 'utf8'));
  machineId = catalog.machine.machineId; workspaceId = catalog.workspaces.find(row => row.state === 'active').workspaceId;
  const config = await request('chatAddAgent', { name: 'Synthetic scale reply', agentType: 'codex', cliType: 'custom', customAcp: { command: path.join(runtime, 'node.exe'), args: [path.join(desktop, 'tests/fixtures/collaboration-acp.mjs'), 'analyst', capture] } });
  for (let i = 0; i < sessions.length; i++) {
    const input = sessions[i]; await request('chatSend', { ...input, configId: config.id, text: 'SCALE_SESSION_' + input.sessionId });
    await until(async () => {
      const page = await request('chatRead', { sessionId: input.sessionId });
      assert.ok(!page.turns.some(turn => turn.id === input.turnId && ['failed', 'canceled', 'delivery_unknown'].includes(turn.status)));
      const answer = page.turns.find(turn => turn.role === 'assistant' && turn.userTurnId === input.turnId);
      if (!answer?.finished || page.meta.status?.type !== 'idle') return;
      return !(await rpc('session/get-active-invocation-context', { sessionId: answer.agent.sessionId })).active;
    });
    if ((i + 1) % 10 === 0) console.log(JSON.stringify({ phase: 'sessions-settled', count: i + 1 }));
  }
  assert.deepEqual((await request('chatList')).map(row => row.id).sort(), sessions.map(row => row.sessionId).sort());
  checks.push('81 actual private conversations each retain one successfully completed synthetic input');
  const gate = path.join(fixture, 'release-scale-input');
  const heldConfig = await request('chatAddAgent', { name: 'Synthetic scale held', agentType: 'codex', cliType: 'custom', customAcp: { command: path.join(runtime, 'node.exe'), args: [path.join(desktop, 'tests/fixtures/collaboration-acp.mjs'), 'analyst', capture, gate] } });
  const heldTurn = randomUUID(), heldMarker = 'SCALE_HELD_' + randomUUID(), rootId = sessions[0].sessionId;
  await request('chatSend', { sessionId: rootId, turnId: heldTurn, configId: heldConfig.id, text: heldMarker });
  await until(async () => { try { return (await readFile(capture, 'utf8')).trim().split('\n').map(JSON.parse).some(row => row.prompt.includes(heldMarker)); } catch (error) { if (error instanceof SyntaxError) return false; throw error; } });
  const heldPage = await request('chatRead', { sessionId: rootId });
  const heldSessionId = heldPage.turns.find(turn => turn.id === heldTurn).agent.sessionId;
  await until(async () => (await rpc('session/list-activity-index')).rows.some(row => row.sessionId === heldSessionId && row.authority === 'live' && row.state === 'running'));
  const nativeIds = [heldSessionId, ...sessions.slice(1).map(row => row.sessionId)], serialStarted = performance.now(), active = [];
  for (const id of nativeIds) if ((await rpc('session/get-active-invocation-context', { sessionId: id })).active) active.push(id);
  const serialMs = performance.now() - serialStarted, bulkStarted = performance.now(), bulk = await rpc('session/list-activity-index'), bulkMs = performance.now() - bulkStarted;
  assert.deepEqual(active, [heldSessionId]);
  assert.deepEqual(bulk.rows.filter(row => row.authority === 'live' && row.state === 'running').map(row => row.sessionId), active);
  assert.ok(!JSON.stringify(bulk).includes(heldMarker));
  assert.ok(!/"(?:text|prompt|content|body|transcript)":/.test(JSON.stringify(bulk)));
  timings = { serialRpcCount: 81, serialMs, bulkRpcCount: 1, bulkMs, activeRows: active.length };
  checks.push('one real bulk RPC identifies the same held invocation as 81 single-session RPCs without exposing conversation content');
  assert.equal((await request('chatCancel', { sessionId: rootId })).success, true);
  await until(async () => {
    const page = await request('chatRead', { sessionId: rootId });
    return page.turns.find(turn => turn.id === heldTurn)?.status === 'canceled' && !(await rpc('session/get-active-invocation-context', { sessionId: heldSessionId })).active;
  });
  assert.ok(!(await rpc('session/list-activity-index')).rows.some(row => row.authority === 'live'));
  checks.push('canceling the held invocation clears live activity without changing the other 80 conversations');
  const captured = await readFile(capture, 'utf8'); await request('stop');
  shutdown = JSON.parse(await readFile(path.join(data, 'last-shutdown.json'), 'utf8')); assert.equal(shutdown.confirmed, true); assert.equal(shutdown.exitCode, 0);
  assert.equal((await request('start')).state, 'ready');
  assert.deepEqual((await request('chatList')).map(row => row.id).sort(), sessions.map(row => row.sessionId).sort());
  for (const input of sessions) assert.equal((await readAll(input.sessionId)).filter(turn => turn.id === input.turnId).length, 1);
  assert.equal((await readAll(rootId)).filter(turn => turn.id === heldTurn && turn.status === 'canceled').length, 1);
  assert.ok(!(await rpc('session/list-activity-index')).rows.some(row => row.authority === 'live'));
  assert.equal(await readFile(capture, 'utf8'), captured);
  checks.push('confirmed restart retains all 81 conversation/input identities and the canceled attempt with no automatic ACP replay');
  for (const name of sentinels) assert.equal(await readFile(path.join(native, name), 'utf8'), 'SYNTHETIC_NATIVE_HISTORY');
  checks.push('synthetic native histories stay unchanged; all fixture data is retained for inspection');

  // Acceptance leg 3: hard-kill the bridge mid-turn, restart, and the index must
  // list the interrupted session as durable authority before any session is opened.
  // The gate file is never created, so the ACP turn stays pending until the kill.
  const hungGate = path.join(fixture, 'scale-kill-gate');
  const hungConfig = await request('chatAddAgent', { name: 'Synthetic scale hang', agentType: 'codex', cliType: 'custom', customAcp: { command: path.join(runtime, 'node.exe'), args: [path.join(desktop, 'tests/fixtures/collaboration-acp.mjs'), 'analyst', capture, hungGate] } });
  const hungTurn = randomUUID(), hungId = sessions[1].sessionId;
  await request('chatSend', { sessionId: hungId, turnId: hungTurn, configId: hungConfig.id, text: 'SCALE_HANG_' + randomUUID() });
  // Wait until the engine has accepted the turn and owns a live execution for it,
  // and record the executing agent session id (the inbox row is keyed by it).
  const hungAgentSession = await until(async () => {
    const row = (await rpc('session/list-activity-index')).rows.find(row => row.authority === 'live' && row.state === 'running');
    if (!row) return;
    const page = await request('chatRead', { sessionId: hungId });
    const turn = page.turns.find(turn => turn.id === hungTurn);
    return turn?.agent?.sessionId ? { agentSessionId: turn.agent.sessionId, rowSessionId: row.sessionId } : undefined;
  });
  child.kill();
  await exited.catch(() => []);
  const reopened = spawn(path.join(runtime, 'node.exe'), [path.join(runtime, 'bridge.mjs')], { env: { ...process.env, LODY_DATA_DIR: data, AGENT_STUDIO_NATIVE_HOME: native }, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  const reopenedExited = once(reopened, 'exit'); let reopenedSequence = 0; const reopenedPending = new Map();
  reopened.stderr.resume(); reopened.stdin.on('error', () => {});
  createInterface({ input: reopened.stdout }).on('line', line => {
    let reply; try { reply = JSON.parse(line); } catch { return; }
    const waiter = reopenedPending.get(reply.id); if (!waiter) return;
    reopenedPending.delete(reply.id); clearTimeout(waiter.timer); reply.ok ? waiter.resolve(reply.result) : waiter.reject(Error(reply.error));
  });
  const reopenedRequest = (action, payload) => new Promise((resolve, reject) => {
    const id = ++reopenedSequence, timer = setTimeout(() => { reopenedPending.delete(id); reject(new Error('Reopened deadline: ' + action)); }, 120000);
    reopenedPending.set(id, { resolve, reject, timer }); reopened.stdin.write(JSON.stringify({ id, action, payload }) + '\n');
  });
  try {
    await reopenedRequest('start');
    // The restart backlog must be enumerable before any session document is opened:
    // query the index first, only then read the interrupted conversation.
    const backlog = await rpc('session/list-activity-index');
    const key = hungAgentSession.agentSessionId || hungId;
    const durableRow = backlog.rows.find(row => row.sessionId === key && row.authority !== 'live');
    assert.ok(durableRow, 'the hard-killed turn must appear in the restarted index as a durable row (key=' + key + '): ' + JSON.stringify(backlog.rows));
    assert.ok(!backlog.rows.some(row => row.authority === 'live'), 'a restarted engine must not claim live authority for a killed turn');
    checks.push('after a hard kill and restart the index lists the interrupted session as durable authority before any session is opened');
    await reopenedRequest('stop');
  } finally { reopened.stdin.end(); await reopenedExited.catch(() => []); }
  ok = true;
} catch (error) { failure = { kind: error.name, message: error.message.slice(0, 1000) }; }
finally {
  try { await request('stop'); shutdown = JSON.parse(await readFile(path.join(data, 'last-shutdown.json'), 'utf8')); }
  catch { /* a hard-killed bridge leaves no shutdown receipt; leg 3 owns that path */ }
  finally { child.stdin.end(); }
}
// Graceful path: a confirmed shutdown receipt exists and the bridge exited 0.
// Hard-kill path (leg 3): no first-bridge receipt is expected; the reopened bridge's
// confirmed stop is the receipt that counts. Both are asserted before reporting.
const reopenedReceipt = JSON.parse(await readFile(path.join(data, 'last-shutdown.json'), 'utf8').catch(() => 'null'));
assert.ok(shutdown?.confirmed === true || reopenedReceipt?.confirmed === true, 'either the first bridge or the reopened bridge must confirm shutdown');
if (shutdown?.confirmed !== true) shutdown = reopenedReceipt;
assert.equal(shutdown.exitCode, 0);
for (const [name, expected] of Object.entries(runtimeSha256)) assert.equal(await hash(path.join(runtime, name)), expected);
await mkdir(path.dirname(reportPath), { recursive: true });
const report = { ok, syntheticOnly: true, realModelCalls: false, fixture, conversations: sessions.length, maximumLiveInvocations: 1, checks, timings, failure, runtimeSha256, shutdown: { confirmed: shutdown.confirmed, exitCode: shutdown.exitCode }, testedAt: new Date().toISOString(), limits: ['81 persisted real private conversations and one live synthetic ACP, not 81 concurrent model providers, low-end hardware or multi-day acceptance.', 'No daily profile, native account credentials, transcript export, original project writes or fixture deletion.'] };
await writeFile(reportPath, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
console.log(JSON.stringify(report)); if (!ok) process.exitCode = 1;
