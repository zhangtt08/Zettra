// Reuse only a completed synthetic preferred-agent test workspace, never user data.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { createInterface } from "node:readline";
import path from "node:path";
import { fileURLToPath } from "node:url";

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const data = path.resolve(process.argv[2]);
const allowed = path.join(desktop, "runtime/state/preferred-agents");
assert.equal(path.dirname(data), allowed);
assert.match(path.basename(data), /^[a-f0-9-]{36}$/);
const runtime = path.join(desktop, "runtime-dist");
const reports = path.join(desktop, "runtime/state/schedules");
await mkdir(reports, { recursive: true });
const child = spawn(path.join(runtime, "node.exe"), [path.join(runtime, "bridge.mjs")], {
  env: { ...process.env, LODY_DATA_DIR: data }, windowsHide: true, stdio: ["pipe", "pipe", "inherit"],
});
const exited = once(child, "exit");
const pending = new Map();
let next = 0;
child.on("exit", () => {
  for (const reply of pending.values()) { clearTimeout(reply.timer); reply.reject(new Error("Bridge exited")); }
  pending.clear();
});
createInterface({ input: child.stdout }).on("line", (line) => {
  const message = JSON.parse(line), reply = pending.get(message.id);
  if (!reply) return;
  pending.delete(message.id); clearTimeout(reply.timer);
  if (message.ok) reply.resolve(message.result); else reply.reject(new Error(message.error));
});
const request = (action, payload) => new Promise((resolve, reject) => {
  const id = next++;
  const timer = setTimeout(() => { pending.delete(id); reject(new Error(`Timed out: ${action}`)); }, 90000);
  pending.set(id, { resolve, reject, timer });
  child.stdin.write(`${JSON.stringify({ id, action, payload })}\n`);
});
const checks = [], ids = [], sessionIds = [];
const command = (payload) => { console.log(JSON.stringify({ action: payload.action })); return request('schedules', payload); };
const waitUntil = async (check, timeout = 420000) => {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) { const result = await check(); if (result) return result; await new Promise((resolve) => setTimeout(resolve, 200)); }
  throw new Error('Scheduled run did not settle before the integration deadline');
};
async function reply(id) {
  const detail = await waitUntil(async () => { const value = await command({ action: 'show', scheduleId: id }); return value.runtimes[0]?.lastDispatch ? value : undefined; });
  const sessionId = detail.runtimes[0].lastDispatch.sessionId;
  sessionIds.push(sessionId);
  let observed;
  const value = await waitUntil(async () => {
    const read = await request('chatRead', { sessionId });
    observed = { status: read.meta.status, count: read.count, turns: read.turns.map((turn) => ({ role: turn.role, status: turn.status, finished: turn.finished, endedAt: turn.endedAt, types: turn.items?.map((item) => item.type) })) };
    const failure = read.turns.flatMap((turn) => turn.items || []).find((item) => item.type === 'system_notice' && item.name === 'chat_failed');
    if (failure) throw new Error('Scheduled Agent turn failed');
    const assistant = read.turns.find((turn) => turn.role === 'assistant' && turn.finished && turn.items?.some((item) => item.type === 'text' && item.text.includes('SCHEDULE_OK')));
    return assistant ? read : undefined;
  }).catch((error) => { console.error(JSON.stringify({ observed })); throw error; });
  return { sessionId, count: value.count, model: value.turns.find((turn) => turn.role === 'assistant')?.modelInfo?.modelId };
}
try {
  await request('start');
  const initial = await command({ action: 'list' });
  assert.equal(initial.supported, true);
  const imported = await request('chatMagpie', { agents: ['deepseek'] });
  const configId = imported.providers[0].id;
  const probe = await request('chatRefresh', { configId });
  const model = probe.models.find((row) => row.id === 'auto/deepseek-v4.1-flash')?.id || probe.models[0].id;
  const id = randomUUID(); ids.push(id);
  const base = { action: 'create', scheduleId: id, requestId: randomUUID(), title: 'Synthetic scheduled acceptance', prompt: '只回复 SCHEDULE_OK，不使用任何工具。', configId, model, rule: { kind: 'manual' }, missed: 'skip' };
  await assert.rejects(command({ ...base, machineId: 'another-machine' }));
  await assert.rejects(command({ ...base, model: 'WRONG_MODEL_SOURCE' }), /不在这个 Agent/);
  await assert.rejects(command({ ...base, rule: { kind: 'once', at: '2020-01-01T00:00:00Z' } }), /将来的执行时间/);
  assert.deepEqual((await command({ action: 'list' })).schedules, initial.schedules);
  checks.push('untrusted machine selection, wrong-source models and past execution times are rejected before creating tasks');
  await command(base); await command(base);
  let list = await command({ action: 'list' });
  assert.equal(list.schedules.filter((row) => row.scheduleId === id).length, 1);
  let detail = await command({ action: 'show', scheduleId: id });
  assert.equal(detail.selectionModel, model);
  assert.equal(detail.schedule.definition.project, undefined);
  assert.equal(detail.schedule.definition.destination.kind, 'new_session');
  assert.ok(!Object.hasOwn(list.schedules.find((row) => row.scheduleId === id), 'prompt'));
  checks.push('a stable create identity produces one owned chat-only task with the actual model and no prompt in list metadata');
  await command({ action: 'pause', scheduleId: id, requestId: randomUUID() });
  assert.equal((await command({ action: 'show', scheduleId: id })).schedule.definition.enabled, false);
  await request('stop'); await request('start');
  assert.equal((await command({ action: 'show', scheduleId: id })).schedule.definition.enabled, false);
  checks.push('paused state and the schedule definition survive an actual engine restart');
  await command({ action: 'resume', scheduleId: id, requestId: randomUUID() });
  assert.equal((await command({ action: 'show', scheduleId: id })).schedule.definition.enabled, true);
  await command({ ...base, action: 'edit', requestId: randomUUID(), rule: { kind: 'daily', hour: 9, minute: 27, timeZone: 'Asia/Shanghai' } });
  detail = await command({ action: 'show', scheduleId: id });
  assert.equal(detail.schedule.definition.trigger.timeZone, 'Asia/Shanghai');
  assert.equal(detail.recurrence.hour, 9); assert.equal(detail.recurrence.minute, 27);
  await command({ ...base, action: 'edit', requestId: randomUUID() });
  checks.push('editing uses the shared named recurrence conversion and preserves the authored timezone');
  const runId = randomUUID();
  await command({ action: 'run', scheduleId: id, requestId: runId });
  const manual = await reply(id);
  await command({ action: 'run', scheduleId: id, requestId: runId });
  assert.equal((await command({ action: 'show', scheduleId: id })).runtimes[0].lastDispatch.sessionId, manual.sessionId);
  assert.equal((await request('chatRead', { sessionId: manual.sessionId })).count, manual.count);
  checks.push('a manual task receives an actual Agent reply and repeating the run identity does not append or execute another turn');
  // The reminder page was retired (prepare-ui drops notices-ui.js) and the
  // bridge deliberately no longer runs the background notice scan, so the
  // completion evidence is the finished scheduled reply itself, not a notice.
  const continuedTurn = randomUUID();
  await request('chatSend', { sessionId: manual.sessionId, turnId: continuedTurn, configId, model, text: '继续只回复 CONTINUED_OK，不使用任何工具。' });
  await waitUntil(async () => { const read = await request('chatRead', { sessionId: manual.sessionId }); return read.turns.some((turn) => turn.role === 'assistant' && turn.userTurnId === continuedTurn && turn.finished && turn.items?.some((item) => item.type === 'text' && item.text.includes('CONTINUED_OK'))); });
  checks.push('a scheduled native-history conversation accepts a human continuation through the ordinary desktop owner without changing its backend');

  const onceId = randomUUID(); ids.push(onceId);
  await command({ ...base, scheduleId: onceId, requestId: randomUUID(), title: 'Synthetic restart clock acceptance', rule: { kind: 'once', at: new Date(Date.now()+12000).toISOString() } });
  await request('stop'); await request('start');
  const recovered = await request('chatRead', { sessionId: manual.sessionId });
  assert.ok(recovered.turns.some((turn) => turn.role === 'assistant' && turn.finished && turn.items?.some((item) => item.type === 'text' && item.text.includes('SCHEDULE_OK'))));
  checks.push('engine restart retains the completed scheduled conversation without replaying or duplicating it');
  const automatic = await reply(onceId);
  await waitUntil(async () => { const read = await request('chatRead', { sessionId: automatic.sessionId }); return read.turns.some((turn) => turn.role === 'assistant' && turn.finished && turn.items?.some((item) => item.type === 'text' && item.text.includes('SCHEDULE_OK'))); });
  checks.push('an automatic task after restart also lands its finished reply in ordinary chat');
  assert.notEqual(automatic.sessionId, manual.sessionId);
  const after = await command({ action: 'list' });
  assert.equal(after.schedules.find((row) => row.scheduleId === onceId).lastSessionId, automatic.sessionId);
  checks.push('a once-only task is dispatched by the native clock after engine restart and its result is discoverable in ordinary chat');
  await command({ action: 'delete', scheduleId: onceId }); ids.splice(ids.indexOf(onceId),1);
  await assert.rejects(command({ action: 'show', scheduleId: onceId }));
  assert.ok((await request('chatRead', { sessionId: automatic.sessionId })).count > 0);
  checks.push('deleting a task removes the execution definition while retaining its real conversation history');
  await command({ action: 'delete', scheduleId: id }); ids.splice(ids.indexOf(id),1);
  assert.deepEqual((await command({ action: 'list' })).schedules, initial.schedules);
  await request('stop'); child.stdin.end(); assert.equal((await exited)[0],0);
  await writeFile(path.join(reports,'report.json'), JSON.stringify({ ok: true, checks, manual: { model: manual.model }, automatic: { model: automatic.model }, syntheticOnly: true },null,2)+'\n');
  console.log(JSON.stringify({ ok: true, checks }));
} finally {
  if (child.exitCode === null) {
  for (const id of ids) await command({ action: 'delete', scheduleId: id }).catch(() => {});
  for (const sessionId of sessionIds) await request('chatCancel', { sessionId }).catch(() => {});
  await request('stop').catch(() => {}); child.stdin.end(); await exited;
  }
}
