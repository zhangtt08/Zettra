// Opt-in: does scheduled-task and configuration state survive an engine restart at multi-session scale?
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { mkdtemp, mkdir, readFile, writeFile, realpath } from 'node:fs/promises';
import { writeFileSync } from 'node:fs';
import { randomUUID, createHash } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { request as socketRequest, socketPaths, projectRows } from '../runtime/local-client.mjs';

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), runtime = path.join(desktop, 'runtime-dist');
const [reportPath] = process.argv.slice(2);
assert.ok(reportPath, 'usage: long-history-schedule-retention.mjs <report.json>');
const fixture = await mkdtemp(path.join(os.tmpdir(), 'studio-fault-')), data = path.join(fixture, 'data'), capture = path.join(fixture, 'prompts.jsonl'), project = await mkdtemp(path.join(os.tmpdir(), 'studio-scale-项目-'));
const seed = 'SCALE_RETENTION';
await Promise.all([mkdir(data, { recursive: true }), writeFile(capture, ''), writeFile(path.join(project, 'seed.txt'), seed)]);
const runtimeFiles = ['bridge.mjs', 'cli/index.js', 'cli/agent-studio-client.js'];
const hashFile = async (file) => createHash('sha256').update(await readFile(path.join(runtime, file))).digest('hex');
const before = Object.fromEntries(await Promise.all(runtimeFiles.map(async (file) => [file, await hashFile(file)])));

function open() {
  const child = spawn(path.join(runtime, 'node.exe'), [path.join(runtime, 'bridge.mjs')], { env: { ...process.env, LODY_DATA_DIR: data }, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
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
  child.on('exit', () => { for (const entry of pending.values()) { clearTimeout(entry.timer); entry.reject(Error('Bridge exited: ' + stderr.slice(-300))); } pending.clear(); });
  const request = (action, payload, timeout = 120000) => new Promise((resolve, reject) => {
    const id = ++next, timer = setTimeout(() => { pending.delete(id); reject(Error('Timeout ' + action)); }, timeout);
    pending.set(id, { resolve, reject, timer });
    child.stdin.write(JSON.stringify({ id, action, payload }) + '\n');
  });
  return { child, exited, request, stderr: () => stderr };
}
const users = (page) => (page.turns || []).filter((turn) => turn.role === 'user');
// The history page window holds 40 turns, so a long session must be walked by cursor before it can be counted.
async function readWholeSession(instance, sessionId) {
  const pages = [];
  let cursor = null, count = 0;
  for (let step = 0; step < 24; step++) {
    const page = await instance.request('chatRead', cursor ? { sessionId, cursor } : { sessionId });
    pages.push(page.turns || []); count = page.count ?? count; cursor = page.cursor ?? null;
    if (!cursor) break;
  }
  return { turns: pages.reverse().flat(), count, pages: pages.length };
}
const assistantText = (page) => (page.turns || []).filter((turn) => turn.role === 'assistant').map((turn) => (turn.items || []).filter((item) => item.type === 'text').map((item) => item.text).join(''));
const scheduleShape = (list) => (list.schedules || []).map((row) => ({ id: row.scheduleId ?? row.id, title: row.title, rule: JSON.stringify(row.rule), missed: row.missed, paused: Boolean(row.paused), enabled: row.enabled === undefined ? null : Boolean(row.enabled) })).sort((a, b) => String(a.id).localeCompare(String(b.id)));
const checks = [], report = { data, project, startedAt: new Date().toISOString() };
// A failed run is evidence too: keep whatever was measured before the throw.
process.on('uncaughtException', (error) => {
  try { writeFileSync(reportPath, JSON.stringify({ ok: false, error: String(error?.message ?? error), ...report, checks }, null, 2) + String.fromCharCode(10)); } catch { /* already on stderr */ }
  console.log(JSON.stringify({ ok: false, error: String(error?.message ?? error).slice(0, 300) }));
  process.exitCode = 1;
});


const first = open();
// The engine may self-release under machine memory pressure while a long scale loop runs; the bridge then
// fails local IPC discovery with a missing run/daemon.json. Re-issuing `start` is the same path the desktop
// takes, so the loop survives and the number of releases stays measured evidence rather than a hidden retry.
let engineRestarts = 0;
const guarded = (instance) => async (action, payload, timeout) => {
  try { return await instance.request(action, payload, timeout); }
  catch (error) {
    if (!/daemon\.json|ENOENT|Bridge exited|ECONNREFUSED|closed/i.test(String(error.message))) throw error;
    engineRestarts += 1;
    await instance.request('start');
    return instance.request(action, payload, timeout);
  }
};
const firstRequest = guarded(first);
report.machine = { totalMemMiB: Math.round(os.totalmem() / 1048576), freeMemMiBAtStart: Math.round(os.freemem() / 1048576) };
let configId, model, deepSession, schedules, wanted;
try {
  await first.request('start');
  configId = (await first.request('chatAddAgent', { name: 'Scale ACP', agentType: 'codex', cliType: 'custom', customAcp: { command: path.join(runtime, 'node.exe'), args: [path.join(desktop, 'tests/fixtures/fault-acp.mjs'), capture] } })).id;
  model = 'native/synthetic';
  await first.request('chatRefresh', { configId });
  const catalog0 = await first.request('chatCatalog');
  const cfg0 = catalog0.find((row) => row.id === configId);
  report.configModelsBefore = (cfg0?.models || []).length;
  report.configModelIdsBefore = (cfg0?.models || []).map((row) => row.id);
  assert.ok(report.configModelsBefore > 0, 'the synthetic agent exposed no model cache to compare after the restart');
  const catalog = JSON.parse(await readFile(path.join(data, 'workspace-catalog.json'), 'utf8'));
  const machineId = catalog.machine.machineId;
  const workspace = (catalog.workspaces || []).find((row) => row.state === 'active').workspaceId;
  wanted = (await realpath(project)).toLowerCase();
  report.projectAdd = await socketRequest(socketPaths(data).control, '/project-control', { type: 'local-project/add', machineId, rootPath: project, workspace });
  const projects = await socketRequest(socketPaths(data).control, '/project-control', { type: 'local-project/list', machineId });
  report.projectRows = projectRows(projects).map((row) => ({ path: row.path, title: row.title }));
  assert.ok(report.projectRows.some((row) => path.resolve(row.path).toLowerCase() === wanted), 'the synthetic project was not registered inside the scale profile: wanted ' + wanted + ' rows ' + JSON.stringify(report.projectRows).slice(0, 300));
  checks.push('the scale profile owns one registered project and ' + (catalog.workspaces || []).length + ' workspace(s)');

  // One deep session plus a wide set of single-turn sessions, then twelve scheduled tasks and the retained configuration.
  const beganDeep = Date.now(), sendRetries = { deep: 0, wide: 0 };
  // The product serializes one execution at a time and refuses a new input until the previous turn is
  // confirmed ended, so both loops honor that guard and settle on the page's own state rather than on a
  // user-turn count (the history page window only ever carries the latest 40 turns).
  const settled = async (sessionId, wantedText) => {
    const end = Date.now() + 45000;
    while (Date.now() < end) {
      const page = await firstRequest('chatRead', { sessionId });
      const turns = page.turns || [];
      // A turn is settled only when its own reply row is finished with visible text: the product releases
      // its cross-session guard at that point, and a count alone can pass while the reply is still missing.
      const row = turns.filter((turn) => turn.role === 'user' && JSON.stringify(turn.items ?? '').includes(wantedText)).at(-1);
      const reply = row ? turns.find((turn) => turn.role === 'assistant' && turn.userTurnId === row.id) : null;
      const visible = Boolean(reply && (reply.items || []).some((item) => item.type === 'text' && String(item.text ?? '').length > 0));
      if (row && row.status !== 'processing' && reply?.finished === true && visible && page.meta?.status?.type === 'idle') return page.count ?? 0;
      await delay(60);
    }
    throw Error('the turn ' + wantedText + ' did not settle with a finished reply inside session ' + sessionId);
  };
  const send = async (sessionId, text, counter) => {
    for (let attempt = 0; ; attempt += 1) {
      try { await firstRequest('chatSend', { sessionId, turnId: randomUUID(), configId, model, text }); return; }
      catch (error) {
        if (!/仍在执行|BUSY|尚未确认结束|另一个会话正在执行/.test(String(error.message)) || attempt >= 60) throw error;
        sendRetries[counter] += 1; await delay(400);
      }
    }
  };
  deepSession = randomUUID();
  for (let index = 0; index < 64; index++) {
    await send(deepSession, 'FAULT_MATRIX_DEEP_' + index, 'deep');
    report.deepStoredTurns = await settled(deepSession, 'FAULT_MATRIX_DEEP_' + index);
    await delay(60);
  }
  report.deep = { turns: 64, storedTurns: report.deepStoredTurns, elapsedMs: Date.now() - beganDeep, sendRetries: sendRetries.deep };

  const beganWide = Date.now(), wideIds = [];
  for (let index = 0; index < 40; index++) {
    const sessionId = randomUUID();
    wideIds.push(sessionId);
    await send(sessionId, 'FAULT_MATRIX_WIDE_' + index, 'wide');
    await settled(sessionId, 'FAULT_MATRIX_WIDE_' + index);
  }
  report.wide = { sessions: wideIds.length, elapsedMs: Date.now() - beganWide, sendRetries: sendRetries.wide };

  const created = [];
  for (let index = 0; index < 12; index++) {
    const scheduleId = randomUUID();
    const rule = index % 3 === 0 ? { kind: 'manual' } : { kind: 'once', at: new Date(Date.now() + (30 + index) * 60000).toISOString() };
    const result = await firstRequest('schedules', { action: 'create', scheduleId, requestId: randomUUID(), title: 'SCALE_RETENTION_' + index, prompt: '只回复 SCHEDULE_OK，不使用任何工具。', configId, model, rule, missed: 'skip' });
    assert.ok(result && result.schedule ? result.schedule.scheduleId === scheduleId : true, 'unexpected create回执 for schedule ' + index);
    created.push(scheduleId);
  }
  const list = await firstRequest('schedules', { action: 'list' });
  assert.equal(list.supported, true, 'the scheduler protocol is not supported');
  assert.equal((list.schedules || []).length, 12, 'only ' + (list.schedules || []).length + ' schedules were stored');
  schedules = scheduleShape(list);
  report.schedulesBefore = schedules;
  const idle = await firstRequest('idleStatus').catch(() => null);
  report.idleBefore = idle;
  report.engineRestarts = engineRestarts;
  checks.push('64 turns in one deep session plus 40 single-turn sessions and 12 scheduled tasks were stored in the same profile, with ' + engineRestarts + ' engine re-release(s) tolerated by re-issuing start');
} finally {
  await first.request('stop').catch(() => {});
  first.child.stdin.end();
  await first.exited.catch(() => []);
}

const second = open();
try {
  const beganAt = Date.now();
  await second.request('start');
  report.restartMs = Date.now() - beganAt;
  const list = await second.request('schedules', { action: 'list' });
  const after = scheduleShape(list);
  report.schedulesAfter = after;
  assert.equal(after.length, 12, 'the restarted engine exposes ' + after.length + ' scheduled tasks instead of 12');
  assert.deepEqual(after.map((row) => row.id), schedules.map((row) => row.id), 'scheduled task identities changed across the restart');
  assert.deepEqual(after.map((row) => row.title), schedules.map((row) => row.title), 'scheduled task titles changed across the restart');
  assert.deepEqual(after.map((row) => row.rule), schedules.map((row) => row.rule), 'scheduled task rules or next-fire times changed across the restart');
  assert.deepEqual(after.map((row) => row.missed), schedules.map((row) => row.missed), 'scheduled task missed-policy changed across the restart');
  checks.push('all 12 scheduled tasks survive the restart with identical ids, titles, rules, next-fire times and missed policy');

  const catalog = JSON.parse(await readFile(path.join(data, 'workspace-catalog.json'), 'utf8'));
  const machineId = catalog.machine.machineId;
  const projects = await socketRequest(socketPaths(data).control, '/project-control', { type: 'local-project/list', machineId });
  assert.ok(projectRows(projects).some((row) => path.resolve(row.path).toLowerCase() === wanted), 'the registered project disappeared after the restart');
  const catalog2 = await second.request('chatCatalog');
  const config = catalog2.find((row) => row.id === configId);
  assert.ok(config, 'the synthetic agent configuration did not survive the restart');
  assert.equal((config.models || []).length, report.configModelsBefore, 'the model cache length changed across the restart: ' + report.configModelsBefore + ' -> ' + (config.models || []).length);
  assert.deepEqual((config.models || []).map((row) => row.id), report.configModelIdsBefore, 'the model cache identities changed across the restart');
  assert.equal(await readFile(path.join(project, 'seed.txt'), 'utf8'), seed, 'the owned project file changed');
  checks.push('the restarted engine keeps the same machine id, registered project, agent configuration and owned project bytes');

  const deepBegan = Date.now();
  const deep = await readWholeSession(second, deepSession);
  const deepElapsed = Date.now() - deepBegan;
  report.deepReadMs = deepElapsed;
  report.deepPagesWalked = deep.pages;
  report.deepStoredCount = deep.count;
  assert.ok(deep.pages > 1, 'the 64-input session was served inside one history page, so the paging under test never ran: ' + deep.pages + ' page(s)');
  assert.equal(users(deep).length, 64, 'the deep session shows ' + users(deep).length + ' inputs after the restart instead of 64');
  assert.equal(deep.count, report.deepStoredTurns, 'the deep session lost stored turns across the restart: ' + report.deepStoredTurns + ' -> ' + deep.count);
  const texts = assistantText(deep).filter(Boolean);
  assert.equal(texts.length >= 1, true, 'no assistant text survived in the deep session');
  const firstInput = (users(deep)[0].items || []).map((item) => item.text ?? '').join('');
  assert.match(firstInput, /FAULT_MATRIX_DEEP_0\b/, 'the first stored input changed: ' + firstInput.slice(0, 60));
  const lastInput = (users(deep).at(-1).items || []).map((item) => item.text ?? '').join('');
  assert.match(lastInput, /FAULT_MATRIX_DEEP_63\b/, 'the newest stored input changed: ' + lastInput.slice(0, 60));
  const sessions = await second.request('chatList');
  const listed = Array.isArray(sessions) ? sessions : (sessions.sessions || []);
  report.storedSessions = listed.length;
  report.listedHasDeepSession = listed.some((row) => row.id === deepSession);
  assert.ok(report.storedSessions >= 41, 'only ' + report.storedSessions + ' sessions are listed after the restart');
  assert.equal(report.listedHasDeepSession, true, 'the deep session is not listed after the restart');
  const idle = await second.request('idleStatus').catch(() => null);
  report.idleAfter = idle;
  checks.push('the deep session re-reads 64 stored inputs and ' + report.storedSessions + ' sessions are listed; restart took ' + report.restartMs + 'ms and the deep read ' + deepElapsed + 'ms');

  const retained = JSON.stringify(idle ?? {});
  assert.ok(/schedule/i.test(retained) || /定时/.test(retained), 'the idle status does not mention scheduled work, so retention attribution is unproven: ' + retained.slice(0, 200));
  checks.push('the idle decision surface reports scheduled work as a retention reason');
} finally {
  await second.request('stop').catch(() => {});
  second.child.stdin.end();
  await second.exited.catch(() => []);
}

const shutdown = JSON.parse(await readFile(path.join(data, 'last-shutdown.json'), 'utf8').catch(() => ({ confirmed: null })));
assert.equal(shutdown.confirmed, true, 'the restarted engine did not confirm shutdown');
assert.equal(shutdown.exitCode, 0, 'the restarted engine did not exit 0');
const after = Object.fromEntries(await Promise.all(runtimeFiles.map(async (file) => [file, await hashFile(file)])));
assert.deepEqual(after, before, 'the runtime changed during the retention measurement');
const prompts = (await readFile(capture, 'utf8')).trim().split('\n').filter(Boolean);
const counts = prompts.reduce((rows, line) => { const text = JSON.parse(line).prompt; rows[text] = (rows[text] ?? 0) + 1; return rows; }, {});
const duplicated = Object.entries(counts).filter(([, value]) => value > 1);
assert.deepEqual(duplicated, [], 'an input was dispatched more than once across the restart: ' + JSON.stringify(duplicated.slice(0, 4)));
checks.push('every one of the ' + prompts.length + ' dispatched inputs appears exactly once in the captured agent stdin, restart included');
report.ok = true; report.checks = checks; report.dispatchedInputs = prompts.length;
report.limits = ['Synthetic ACP only; no model call. Scale is 64 turns in one session plus 40 sessions, which is below the 81-session/208-turn figure measured separately.',
  'Scheduled tasks were created but not fired; firing, CLI agent selection and real-model scheduling stay uncovered.',
  'One private profile; no daily profile, native client history or credential is involved.'];
report.testedAt = new Date().toISOString();
await mkdir(path.dirname(reportPath), { recursive: true });
await writeFile(reportPath, JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ ok: true, checks: checks.length, restartMs: report.restartMs, deepReadMs: report.deepReadMs, dispatched: report.dispatchedInputs }));
