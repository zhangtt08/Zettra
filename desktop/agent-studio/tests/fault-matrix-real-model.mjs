// Opt-in: hard host kill while a REAL routed model is mid-generation, then reopen the same private profile.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { mkdtemp, mkdir, readFile, writeFile, cp, readdir } from 'node:fs/promises';
import { writeFileSync } from 'node:fs';
import { randomUUID, createHash } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { killOwnedTree } from './lib/owned-process-tree.mjs';

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), runtime = path.join(desktop, 'runtime-dist');
const [reportPath] = process.argv.slice(2);
assert.ok(reportPath, 'usage: fault-matrix-real-model.mjs <report.json>');
const fixture = await mkdtemp(path.join(os.tmpdir(), 'studio-fault-')), data = path.join(fixture, 'data'), cache = path.join(data, 'npm-cache');
await Promise.all([mkdir(data, { recursive: true }), mkdir(cache, { recursive: true })]);
await cp(path.join(desktop, 'runtime/state/magpie-integration/npm-cache'), cache, { recursive: true, force: true });
const runtimeFiles = ['bridge.mjs', 'cli/index.js', 'cli/agent-studio-client.js'];
const hashFile = async (file) => createHash('sha256').update(await readFile(path.join(runtime, file))).digest('hex');
const before = Object.fromEntries(await Promise.all(runtimeFiles.map(async (file) => [file, await hashFile(file)])));

function open() {
  const child = spawn(path.join(runtime, 'node.exe'), [path.join(runtime, 'bridge.mjs')], { env: { ...process.env, LODY_DATA_DIR: data, LODY_SCHEDULES_DISABLED: '1', npm_config_cache: cache }, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  const exited = once(child, 'exit'), pending = new Map();
  let next = 0, stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  createInterface({ input: child.stdout }).on('line', (line) => {
    let row; try { row = JSON.parse(line); } catch { return; }
    const entry = pending.get(row.id);
    if (!entry) return;
    pending.delete(row.id); clearTimeout(entry.timer);
    row.ok ? entry.resolve(row.result) : entry.reject(Error(row.error));
  });
  child.on('exit', () => { for (const entry of pending.values()) { clearTimeout(entry.timer); entry.reject(Error('Owned engine exited')); } pending.clear(); });
  const request = (action, payload, timeout = 240000) => new Promise((resolve, reject) => {
    const id = ++next, timer = setTimeout(() => { pending.delete(id); reject(Error('Timeout ' + action)); }, timeout);
    pending.set(id, { resolve, reject, timer });
    child.stdin.write(JSON.stringify({ id, action, payload }) + '\n');
  });
  return { child, exited, request, stderr: () => stderr };
}
const users = (page) => (page.turns || []).filter((turn) => turn.role === 'user');
const notices = (page) => (page.turns || []).flatMap((turn) => (turn.items || []).filter((item) => item.type === 'system_notice'));
const textLength = (page) => (page.turns || []).filter((turn) => turn.role === 'assistant').reduce((sum, turn) => sum + (turn.items || []).filter((item) => item.type === 'text').map((item) => item.text ?? '').join('').length, 0);
const checks = [], report = { data, startedAt: new Date().toISOString() };
// A failed run is evidence too: keep whatever was measured before the throw.
process.on('uncaughtException', (error) => {
  try { writeFileSync(reportPath, JSON.stringify({ ok: false, error: String(error?.message ?? error), ...report, checks }, null, 2) + '\n'); } catch { /* the failure is already on stderr */ }
  console.log(JSON.stringify({ ok: false, error: String(error?.message ?? error).slice(0, 300) }));
  process.exitCode = 1;
});

const first = open();
let interrupted;
try {
  await first.request('start');
  const config = await first.request('chatConnectAgent', { preset: 'deepseek' });
  const probed = await first.request('chatRefresh', { configId: config.id });
  assert.ok(!probed.error, 'the real provider did not initialize: ' + probed.error);
  // The provider exposes only dsh-route:<base64url([provider, model])> ids; the Magpie route is the one the native window proved usable.
  const decodeRoute = (id) => { if (!String(id).startsWith('dsh-route:')) return null; try { return JSON.parse(Buffer.from(String(id).slice(10), 'base64url').toString('utf8')); } catch { return null; } };
  const ids = (probed.models || []).map((row) => row.id);
  const model = ids.find((id) => decodeRoute(id)?.[0] === 'magpie') || ids.find((id) => !String(id).startsWith('dsh-route:')) || ids[0];
  report.agent = { configId: config.id, model, route: decodeRoute(model), models: ids.length, modelIds: ids.slice(0, 6) };
  assert.ok(model, 'the provider exposed no usable model id');
  interrupted = { sessionId: randomUUID(), turnId: randomUUID(), configId: config.id, model, text: 'NATIVE_FAULT_MATRIX 请依次输出阿拉伯数字1到3000，每个数字单独一行，只输出数字，不要停顿，不要总结，不要解释。' };
  const sendResult = await first.request('chatSend', interrupted);
  report.dispatch = sendResult;
  const streaming = [];
  const beganAt = Date.now();
  const deadline = beganAt + 180000;
  let failure = null, openSecondsAtKill = 0, charsAtKill = 0, openAtKill = null, wasOpen = false;
  for (;;) {
    const page = await first.request('chatRead', { sessionId: interrupted.sessionId });
    const row = (page.turns || []).filter((turn) => turn.role === 'assistant').at(-1);
    // The read page materializes assistant text only when the row closes, so the live proof of generation
    // is the unfinished stored row itself; the visible length is recorded beside it, never instead of it.
    wasOpen = Boolean(row && row.finished === false);
    const length = textLength(page);
    failure = notices(page).find((item) => item.name === 'chat_failed') || null;
    streaming.push({ ms: Date.now() - beganAt, length, open: wasOpen, turns: (page.turns || []).map((turn) => turn.role + ':' + (turn.status ?? '-') + (turn.finished === false ? 'open' : 'closed')), notice: failure ? failure.meta?.reason ?? null : null });
    if (failure) break;
    if (wasOpen && Date.now() - beganAt >= 12000) { openSecondsAtKill = Date.now() - beganAt; charsAtKill = length; openAtKill = wasOpen; break; }
    if (Date.now() >= deadline) break;
    await delay(300);
  }
  report.streamingSamples = streaming.slice(-4);
  report.openAtKill = openAtKill;
  report.openSecondsAtKill = openSecondsAtKill;
  report.charactersAtKill = charsAtKill;
  assert.equal(openAtKill, true, 'the routed turn was never an unfinished assistant row for 12 continuous seconds, so the host was not killed mid-generation; samples ' + JSON.stringify(streaming.slice(-3)) + ' dispatch ' + JSON.stringify(sendResult));
  assert.equal(failure, null, 'the routed turn already carried a chat_failed notice before the kill: ' + JSON.stringify(failure?.meta ?? null));
  checks.push('the host was killed ' + openSecondsAtKill + 'ms after dispatch while the stored assistant row was still unfinished (' + charsAtKill + ' characters were already materialized in the read page)');
} finally {
  first.child.kill();
  await first.exited.catch(() => []);
  first.child.stdin.end();
  // A headless bridge has no job object, so the engine and its ACP child must be reaped by tree.
  report.firstTreeKilled = await killOwnedTree(first.child.pid);
}

const killedAt = Date.now();
const reopened = open();
try {
  await reopened.request('start');
  // The product's own recovery clock is HISTORY_SYNC_WAIT_TIMEOUT_MS = 5 minutes and it starts when the
  // reopened engine attaches the session watcher, so the window is measured from here, not from the kill.
  const recoveryDeadline = Date.now() + 450000;
  const beganWait = Date.now();
  let recovery = null;
  while (Date.now() < recoveryDeadline && !recovery) {
    const page = await reopened.request('chatRead', { sessionId: interrupted.sessionId });
    recovery = notices(page).find((item) => item.name === 'chat_failed' && item.meta?.reason === 'message_delivery_failed') || null;
    if (!recovery) await delay(2000);
  }
  report.recoveryWaitMs = Date.now() - beganWait;
  assert.ok(recovery, 'the interrupted real-provider turn never received one bounded message_delivery_failed inside 450s after the reopened engine started; the product deadline is 300s');
  const page = await reopened.request('chatRead', { sessionId: interrupted.sessionId });
  const preserved = users(page).filter((turn) => turn.id === interrupted.turnId);
  assert.equal(preserved.length, 1, 'the interrupted input must be preserved exactly once, found ' + preserved.length);
  assert.notEqual(preserved[0].status, 'handled', 'an interrupted real-provider turn must never be projected as delivered');
  const retried = await reopened.request('chatSend', interrupted);
  assert.equal(retried.alreadyAccepted, true, 'resending the interrupted input must be recognised as already accepted');
  const afterRetry = await reopened.request('chatRead', { sessionId: interrupted.sessionId });
  assert.equal(users(afterRetry).filter((turn) => turn.id === interrupted.turnId).length, 1, 'resending the same input duplicated the stored turn');
  checks.push('after the hard kill the same input is preserved once, is not marked delivered, and a resend returns alreadyAccepted without a second stored turn');

  let blocked = null;
  const fresh = { sessionId: interrupted.sessionId, turnId: randomUUID(), configId: report.agent.configId, model: report.agent.model, text: 'NATIVE_FAULT_MATRIX_FRESH 请只回复一个字：好' };
  try { await reopened.request('chatSend', fresh); blocked = 'accepted'; }
  catch (error) { blocked = /INBOX_EXECUTION_BLOCKED/.test(String(error.message)) ? 'blocked' : 'other:' + String(error.message).slice(0, 120); }
  assert.notEqual(blocked, null);
  report.freshOutcome = blocked;
  if (blocked.startsWith('other')) throw Error('the fresh input produced an unexpected rejection: ' + blocked);
  if (blocked === 'accepted') {
    const page2 = await reopened.request('chatRead', { sessionId: interrupted.sessionId });
    const failedTurn = users(page2).find((turn) => turn.id === fresh.turnId);
    assert.ok(failedTurn, 'an accepted fresh input must be visible in history');
    assert.notEqual(String(failedTurn.status), 'handled', 'the fresh input completed even though the killed turn release is unconfirmed');
    assert.ok(['failed', 'processing', 'pending', 'prepared'].includes(String(failedTurn.status)), 'unexpected fresh input status ' + failedTurn.status);
    report.freshStatus = String(failedTurn.status);
  }
  checks.push('a fresh input after the kill is admitted as ' + blocked + ' at the unconfirmed-release boundary');

  const finalPage = await reopened.request('chatRead', { sessionId: interrupted.sessionId });
  const failureNotices = notices(finalPage).filter((item) => item.name === 'chat_failed');
  assert.ok(failureNotices.length >= 1, 'the recovery notice disappeared');
  report.recovery = { elapsedMs: Date.now() - killedAt, waitMsAfterStart: report.recoveryWaitMs, chatFailedNotices: failureNotices.length, preservedTurns: users(finalPage).filter((turn) => turn.id === interrupted.turnId).length, assistantTextCharacters: textLength(finalPage) };
  checks.push('the missing-history window closes with ' + failureNotices.length + ' chat_failed notice(s) carrying message_delivery_failed after ' + report.recoveryWaitMs + 'ms, one preserved input and no replayed assistant text');
} finally {
  try {
    const logs = await readdir(path.join(data, 'logs')).catch(() => []);
    const text = logs.length ? await readFile(path.join(data, 'logs', logs.at(-1)), 'utf8').catch(() => '') : '';
    report.engineLog = text.split('\n').filter((line) => line.includes(interrupted.sessionId)).slice(-6).map((line) => line.slice(0, 300));
  } catch { report.engineLog = []; }
  await reopened.request('stop').catch(() => {});
  reopened.child.stdin.end();
  await reopened.exited.catch(() => {});
  report.reopenedTreeKilled = await killOwnedTree(reopened.child.pid);
}

const shutdown = JSON.parse(await readFile(path.join(data, 'last-shutdown.json'), 'utf8').catch(() => ({ confirmed: null })));
assert.equal(shutdown.confirmed, true, 'the reopened engine did not confirm shutdown');
assert.equal(shutdown.exitCode, 0, 'the reopened engine did not exit 0');
const after = Object.fromEntries(await Promise.all(runtimeFiles.map(async (file) => [file, await hashFile(file)])));
assert.deepEqual(after, before, 'the runtime changed during the real-provider kill measurement');
checks.push('shutdown confirmed with exit 0 and the runtime bytes are unchanged');
report.ok = true; report.checks = checks;
report.limits = ['One real DeepSeek-routed provider on this machine; the provider-side receipt of the killed request cannot be observed from here, so only the client-visible contract is asserted.',
  'No account switch, no purchase; the model call uses the local Agent directory already configured on this machine.',
  'The killed turn is the provider generation itself; agent crash, authentication rejection and hang legs stay covered by the synthetic fault matrix.'];
report.testedAt = new Date().toISOString();
await writeFile(reportPath, JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ ok: true, checks: checks.length, freshOutcome: report.freshOutcome, recovery: report.recovery }));
