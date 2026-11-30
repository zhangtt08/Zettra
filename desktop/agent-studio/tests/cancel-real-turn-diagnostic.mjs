// Measures whether an explicit stop works on a genuinely streaming real-model turn; records the history shape it relies on.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { mkdtemp, mkdir, readFile, writeFile, cp } from 'node:fs/promises';
import { randomUUID, createHash } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), runtime = path.join(desktop, 'runtime-dist');
const [reportPath] = process.argv.slice(2);
assert.ok(reportPath, 'usage: cancel-real-turn-diagnostic.mjs <report.json>');
const fixture = await mkdtemp(path.join(os.tmpdir(), 'studio-cancel-real-')), data = path.join(fixture, 'data'), cache = path.join(data, 'npm-cache');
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
    let message; try { message = JSON.parse(line); } catch { return; }
    const row = pending.get(message.id);
    if (!row) return;
    pending.delete(message.id); clearTimeout(row.timer);
    if (message.ok) row.resolve(message.result); else row.reject(Error(message.error));
  });
  child.on('exit', () => { for (const row of pending.values()) { clearTimeout(row.timer); row.reject(Error('Bridge exited: ' + stderr.slice(-400))); } });
  const request = (action, payload, timeout = 300000) => new Promise((resolve, reject) => {
    const id = ++next, timer = setTimeout(() => { pending.delete(id); reject(Error('Timed out: ' + action)); }, timeout);
    pending.set(id, { resolve, reject, timer });
    child.stdin.write(JSON.stringify({ id, action, payload }) + '\n');
  });
  return { child, exited, request, stderr: () => stderr };
}
const textLength = (turn) => (turn.items || []).filter((item) => item.type === 'text').map((item) => item.text ?? '').join('').length;
const shape = (page) => ({
  order: (page.turns || []).map((turn) => turn.role + ':' + (turn.status ?? '-') + (turn.finished === false ? '/open' : '/closed')),
  user: (page.turns || []).filter((turn) => turn.role === 'user').map((turn) => ({ id: turn.id, status: turn.status, finished: turn.finished })),
  openAssistant: (page.turns || []).some((turn) => turn.role === 'assistant' && !turn.finished),
  assistantChars: (page.turns || []).filter((turn) => turn.role === 'assistant').reduce((sum, turn) => sum + textLength(turn), 0),
  sessionStatus: page.meta?.status?.type ?? null,
});

const bridge = open();
const checks = [], report = { data };
try {
  await bridge.request('start');
  const config = await bridge.request('chatConnectAgent', { preset: 'deepseek' });
  const probed = await bridge.request('chatRefresh', { configId: config.id });
  assert.ok(!probed.error, 'the real DSH provider did not initialize: ' + probed.error);
  const models = (probed.models || []).map((row) => row.id);
  const model = models.find((id) => id.startsWith('dsh-route:')) || models[0];
  assert.ok(model, 'no model is available for the real stop measurement');
  report.agent = { configId: config.id, model, models: models.length };

  const input = { sessionId: randomUUID(), turnId: randomUUID(), configId: config.id, model, text: '请依次输出阿拉伯数字1到400，每行一个数字，不要输出任何其他文字、不要总结、不要停顿。' };
  await bridge.request('chatSend', input);

  // Wait until the engine really shows a growing assistant turn, not merely a row without a finished flag.
  const streamingAt = Date.now() + 90000;
  let sample = null, previous = -1;
  for (;;) {
    sample = shape(await bridge.request('chatRead', { sessionId: input.sessionId }));
    if (sample.openAssistant && sample.assistantChars > 60 && sample.assistantChars > previous) break;
    previous = sample.assistantChars;
    if (Date.now() >= streamingAt) throw Error('the real turn never produced a growing assistant row: ' + JSON.stringify(sample));
    await delay(250);
  }
  report.streaming = sample;

  let cancelError = null;
  try { await bridge.request('chatCancel', { sessionId: input.sessionId }); } catch (failure) { cancelError = String(failure.message ?? failure); }
  report.cancelError = cancelError;

  const trail = [];
  const grew = [];
  for (let index = 0; index < 32; index++) {
    await delay(250);
    const row = shape(await bridge.request('chatRead', { sessionId: input.sessionId }));
    trail.push({ atMs: (index + 1) * 250, open: row.openAssistant, chars: row.assistantChars, status: row.sessionStatus, user: row.user });
    grew.push(row.assistantChars);
  }
  report.afterCancel = trail;
  const firstChars = trail[0].chars, lastChars = trail.at(-1).chars;
  const canceledUser = trail.at(-1).user.some((turn) => turn.status === 'canceled');
  report.settle = { firstChars, lastChars, grewByChars: lastChars - firstChars, canceledUser, openAtEnd: trail.at(-1).open };

  assert.equal(cancelError, null, 'the explicit stop was refused while the engine held an open assistant turn: ' + cancelError);
  assert.ok(trail.at(-1).chars - trail[0].chars <= 2, 'the assistant kept growing after the stop by ' + (trail.at(-1).chars - trail[0].chars) + ' characters');
  assert.equal(trail.at(-1).open, false, 'the assistant turn stayed open long after the stop');
  assert.equal(canceledUser, true, 'the stopped input never reached the canceled status: ' + JSON.stringify(trail.at(-1).user));
  checks.push('a genuinely streaming real-model turn is stopped by the explicit cancel and freezes within the sampled window');

  const next = { sessionId: randomUUID(), turnId: randomUUID(), configId: config.id, model, text: '只回复两个字：好的' };
  await bridge.request('chatSend', next);
  const end = Date.now() + 120000;
  let settled = null;
  for (;;) {
    const page = shape(await bridge.request('chatRead', { sessionId: next.sessionId }));
    if (!page.openAssistant && page.sessionStatus === 'idle') { settled = page; break; }
    if (Date.now() >= end) throw Error('the turn after the stop never settled: ' + JSON.stringify(page));
    await delay(400);
  }
  checks.push('the same session serves a following turn after the stop, with the engine back to idle');
  await bridge.request('stop').catch(() => {});
  bridge.child.stdin.end();
  await bridge.exited.catch(() => []);
  const shutdown = JSON.parse(await readFile(path.join(data, 'last-shutdown.json'), 'utf8').catch(() => ({ confirmed: null })));
  assert.equal(shutdown.confirmed, true);
  assert.equal(shutdown.exitCode, 0);
  const after = Object.fromEntries(await Promise.all(runtimeFiles.map(async (file) => [file, await hashFile(file)])));
  assert.deepEqual(after, before, 'the runtime changed during the real stop measurement');
  checks.push('shutdown confirmed with exit 0 and the runtime bytes are unchanged');
  report.ok = true; report.checks = checks;
  report.limits = ['One real DeepSeek/Magpie routed turn on this machine; the stop is measured through the bridge, not the WebView.',
    'History page shape is recorded to show the ordering the cancel predicate relies on.',
    'No credentials, transcripts or daily profile data are exported.'];
  await writeFile(reportPath, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({ ok: true, cancelError, settle: report.settle, agent: report.agent }));
} catch (failure) {
  report.ok = false; report.error = String(failure?.message ?? failure); report.checks = checks;
  await writeFile(reportPath, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({ ok: false, error: report.error, streaming: report.streaming, cancelError: report.cancelError, settle: report.settle }));
  throw failure;
} finally {
  await bridge.request('stop').catch(() => {});
  bridge.child.stdin.end();
  await bridge.exited.catch(() => []);
}
