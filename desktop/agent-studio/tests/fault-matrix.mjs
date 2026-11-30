// Opt-in fault matrix: real private engine with a synthetic ACP that crashes, hangs,
// rejects authentication, or is orphaned by a hard host kill. No model or daily profile.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), runtime = path.join(desktop, 'runtime-dist');
const fixture = await mkdtemp(path.join(os.tmpdir(), 'studio-fault-')), data = path.join(fixture, 'data'), capture = path.join(fixture, 'prompts.jsonl');
await mkdir(data, { recursive: true });
const checks = [];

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
const captured = async () => (await readFile(capture, 'utf8')).trim().split('\n').filter(Boolean).length;
const settle = async (instance, sessionId, deadline = 45000) => {
  const end = Date.now() + deadline;
  while (Date.now() < end) {
    const page = await instance.request('chatRead', { sessionId });
    const user = users(page).find((turn) => turn.status !== 'processing');
    if (user && !assistantUnfinished(page) && page.meta?.status?.type === 'idle') return page;
    await delay(200);
  }
  throw Error('Fault turn did not settle: ' + sessionId);
};

const bridge = open();
let config;
const send = (text) => ({ sessionId: randomUUID(), turnId: randomUUID(), configId: config.id, model: 'native/synthetic', text });
try {
  await bridge.request('start');
  config = await bridge.request('chatAddAgent', { name: 'Fault ACP', agentType: 'codex', cliType: 'custom', customAcp: { command: path.join(runtime, 'node.exe'), args: [path.join(desktop, 'tests/fixtures/fault-acp.mjs'), capture] } });
  await bridge.request('chatRefresh', { configId: config.id });

  // 1) agent process exit mid-turn
  {
    const input = send('FAULT_CRASH');
    await bridge.request('chatSend', input);
    const page = await settle(bridge, input.sessionId);
    assert.equal(users(page).length, 1);
    assert.equal(users(page)[0].id, input.turnId);
    assert.equal(users(page)[0].status, 'failed');
    assert.equal(assistantUnfinished(page), false);
    const failure = notices(page).filter((item) => item.name === 'chat_failed');
    assert.equal(failure.length, 1);
    assert.equal(failure[0].meta?.reason, 'agent_disconnected');
    assert.equal(await captured(), 1);
    const next = send('plain after crash');
    await bridge.request('chatSend', next);
    const recovered = await settle(bridge, next.sessionId, 20000);
    assert.equal(users(recovered)[0].status, 'handled');
    assert.equal(notices(recovered).length, 0);
    assert.equal(await captured(), 2);
    checks.push('an agent crash settles one failed input with a single agent_disconnected notice and the private engine serves the next turn');
  }

  // 2) provider authentication rejection
  {
    const input = send('FAULT_AUTH');
    await bridge.request('chatSend', input);
    const page = await settle(bridge, input.sessionId);
    assert.equal(users(page).length, 1);
    assert.equal(users(page)[0].status, 'failed');
    const failure = notices(page).filter((item) => item.name === 'chat_failed');
    assert.equal(failure.length, 1);
    assert.equal(failure[0].meta?.reason, 'acp_auth_required');
    assert.equal(await captured(), 3);
    checks.push('a provider authentication rejection surfaces once as acp_auth_required without resending the input');
  }

  // 3) provider hang then explicit stop
  {
    const input = send('FAULT_HANG');
    await bridge.request('chatSend', input);
    await delay(600);
    await bridge.request('chatCancel', { sessionId: input.sessionId });
    const page = await settle(bridge, input.sessionId, 20000);
    assert.equal(users(page).length, 1);
    assert.equal(users(page)[0].status, 'canceled');
    assert.equal(assistantUnfinished(page), false);
    assert.equal(await captured(), 4);
    checks.push('a hung provider is stopped deterministically: one canceled input, no unfinished assistant row, no resend');
  }
} finally {
  await bridge.request('stop').catch(() => {});
  bridge.child.stdin.end();
  await bridge.exited.catch(() => {});
}

// 4) hard host kill during a hung turn, then reopen the same private profile
const killed = open();
let interrupted;
try {
  await killed.request('start');
  const catalogs = await killed.request('chatCatalog');
  const configId = catalogs.find((row) => row.name === 'Fault ACP')?.id || (await killed.request('chatAddAgent', { name: 'Fault ACP', agentType: 'codex', cliType: 'custom', customAcp: { command: path.join(runtime, 'node.exe'), args: [path.join(desktop, 'tests/fixtures/fault-acp.mjs'), capture] } })).id;
  await killed.request('chatRefresh', { configId });
  interrupted = { sessionId: randomUUID(), turnId: randomUUID(), configId, model: 'native/synthetic', text: 'FAULT_HANG host kill' };
  await killed.request('chatSend', interrupted);
  await delay(1200);
  killed.child.kill();
  await killed.exited.catch(() => []);
} finally {
  killed.child.stdin.end().catch?.(() => {});
}

const reopened = open();
try {
  await reopened.request('start');
  const startedAt = Date.now();
  let recovered;
  while (Date.now() - startedAt < 330000) {
    const page = await reopened.request('chatRead', { sessionId: interrupted.sessionId });
    if (notices(page).some((item) => item.name === 'chat_failed' && item.meta?.reason === 'message_delivery_failed')) { recovered = page; break; }
    await delay(1000);
  }
  assert.ok(recovered, 'the interrupted execution must receive one bounded recovery notice');
  const abandoned = users(recovered).filter((turn) => turn.id === interrupted.turnId);
  assert.equal(abandoned.length, 1);
  assert.notEqual(abandoned[0].status, 'handled', 'an interrupted execution must never be projected as delivered');
  assert.equal(await captured(), 5, 'the interrupted input must not be dispatched again');
  const retried = await reopened.request('chatSend', interrupted);
  assert.equal(retried.alreadyAccepted, true);
  assert.equal(await captured(), 5, 'resending the same input must not duplicate execution');
  const fresh = { ...interrupted, turnId: randomUUID(), text: 'fresh input after recovery' };
  let freshOutcome;
  try {
    await reopened.request('chatSend', fresh);
    freshOutcome = 'accepted';
  } catch (error) {
    freshOutcome = /INBOX_EXECUTION_BLOCKED/.test(error.message) ? 'blocked' : 'other';
  }
  assert.notEqual(freshOutcome, 'other', 'the fresh input must be either blocked by admission or accepted with a failed turn');
  assert.equal(await captured(), 5, 'unconfirmed old execution resources must not reach the provider');
  if (freshOutcome === 'accepted') {
    let failed = false;
    const end = Date.now() + 30000;
    while (Date.now() < end) {
      const page = await reopened.request('chatRead', { sessionId: interrupted.sessionId });
      failed = users(page).find((turn) => turn.id === fresh.turnId)?.status === 'failed'
        && notices(page).some((item) => item.name === 'chat_failed' && item.meta?.reason === 'turn_pre_prompt_failed');
      if (failed) break;
      await delay(300);
    }
    assert.equal(failed, true, 'an accepted fresh input must fail visibly at the unconfirmed-release boundary');
  }
  checks.push('a hard host kill preserves the exact input once, records one bounded message_delivery_failed, never replays it, and refuses new execution until old release is confirmed (INBOX_EXECUTION_BLOCKED / turn_pre_prompt_failed)');
} finally {
  await reopened.request('stop').catch(() => {});
  reopened.child.stdin.end();
  await reopened.exited.catch(() => {});
}

const report = { ok: true, syntheticOnly: true, fixture, checks, activationTested: false,
  limits: ['Synthetic ACP only; no real model, gateway or daily profile.',
    'The hard-kill leg waits through the product five-minute missing-history window.',
    'Inbox release confirmation is external to this app (documented inspection command); the matrix asserts the block, not a fabricated release.'] };
await mkdir(path.join(desktop, 'runtime/state/fault-matrix'), { recursive: true });
await writeFile(path.join(desktop, 'runtime/state/fault-matrix/report.json'), JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report));
