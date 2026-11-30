// Continuous trusted-input acceptance inside the isolated smoke WebView2, on the product's own isolated Agent path.
import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { cp } from 'node:fs/promises';
import { once } from 'node:events';
import { mkdir, readFile, writeFile, mkdtemp, readdir, stat, lstat } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
assert.ok(args.includes('--live'), 'Native real-model UI acceptance requires --live before creating any fixture');
const [exe, reportPath, profileIdentifier = 'local.agentstudio.desktop.smoke'] = args.filter(arg => arg !== '--live');
assert.ok(exe && reportPath, 'usage: native-window-interaction.mjs --live <smoke agent-studio.exe> <report.json> [matching fresh smoke identifier]');
const candidate = path.resolve(exe);
assert.match(candidate, /smoke/i, 'only the isolated smoke build may be driven by this harness');
const local = process.env.LOCALAPPDATA;
const dailyData = path.join(local, 'local.agentstudio.desktop', 'engine');
assert.match(profileIdentifier, /^local\.agentstudio\.desktop\.smoke(?:\.[a-z0-9-]{1,64})?$/, 'Only a dedicated smoke identity is accepted');
const smokeProfile = path.resolve(local, profileIdentifier);
assert.equal(path.dirname(smokeProfile), path.resolve(local));
await lstat(smokeProfile).then(() => { throw Error('Refusing to reset an existing smoke profile; build with a fresh identifier and pass it explicitly'); }, error => { if (error.code !== 'ENOENT') throw error; });
const smokeData = path.join(smokeProfile, 'engine');
const buildProof = JSON.parse(await readFile(path.join(path.dirname(candidate), 'agent-studio-smoke.json'), 'utf8'));
assert.ok(buildProof.smokeBuild === true && buildProof.identifier === profileIdentifier, 'Require a matching smoke-only build receipt');
assert.equal(createHash('sha256').update(await readFile(candidate)).digest('hex'), String(buildProof.exeSha256).toLowerCase(), 'Smoke executable differs from its receipt');
const debugPort = buildProof.debugPort ?? 18889;
assert.ok(Number.isInteger(debugPort) && debugPort > 0 && debugPort <= 65535, 'Invalid smoke debug port');
const runtime = path.join(path.dirname(candidate), 'runtime');
assert.ok(path.resolve(runtime) !== path.resolve(path.join(desktop, 'runtime-dist')), 'the smoke runtime directory must belong to the build target');
const acp = path.join(desktop, 'tests', 'fixtures', 'fault-acp.mjs');
const fixtureRoot = await mkdtemp(path.join(os.tmpdir(), 'studio-fault-'));
const capture = path.join(fixtureRoot, 'prompts.jsonl');
const projectRoot = await mkdtemp(path.join(os.tmpdir(), 'studio-native-window-项目-'));
const appExitReport = reportPath + '.app-exit.json';
await writeFile(capture, '');
await writeFile(path.join(projectRoot, 'README.md'), 'NATIVE_WINDOW_SYNTHETIC_PROJECT' + String.fromCharCode(10));
await mkdir(path.dirname(reportPath), { recursive: true });
const verifiedCache = path.join(desktop, 'runtime/state/magpie-integration/npm-cache');
const seeded = path.join(smokeData, 'npm-cache');
// Claim a new fixture atomically; never reset or recycle a previous profile.
await mkdir(smokeProfile);
await mkdir(smokeData);
const seededEntries = await readdir(path.join(seeded, '_cacache')).then((rows) => rows.length, () => 0);
if (seededEntries === 0) await cp(verifiedCache, seeded, { recursive: true, force: true });
const execute = promisify(execFile);

async function treeDigest(root) {
  const rows = [];
  async function visit(prefix) {
    for (const entry of await readdir(path.join(root, prefix), { withFileTypes: true }).catch(() => [])) {
      const relative = prefix ? prefix + '/' + entry.name : entry.name;
      if (entry.isDirectory()) await visit(relative);
      else if (entry.isFile()) { const info = await stat(path.join(root, relative)); rows.push(relative + '|' + info.size + '|' + Number(info.mtimeMs).toFixed(2)); }
    }
  }
  await visit('');
  return { digest: createHash('sha256').update(rows.sort().join(String.fromCharCode(10))).digest('hex'), files: rows.length };
}
const dailyBefore = await treeDigest(dailyData);

const child = spawn(candidate, [], { cwd: path.dirname(candidate), env: { ...process.env, AGENT_STUDIO_SMOKE_PHASE: 'inspect', AGENT_STUDIO_SMOKE_REPORT: appExitReport }, stdio: ['ignore', 'ignore', 'pipe'] });
let appStderr = '';
child.stderr.on('data', (chunk) => { appStderr += chunk; });
const exited = once(child, 'exit');
const checks = [], steps = [], owned = new Set([child.pid]);
async function sampleOwned() {
  const { stdout } = await execute('powershell.exe', ['-NoProfile', '-Command', 'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,WorkingSetSize | ConvertTo-Json -Compress'], { windowsHide: true });
  const rows = JSON.parse(stdout);
  let added;
  do { added = false; for (const row of rows) if (owned.has(row.ParentProcessId) && !owned.has(row.ProcessId)) { owned.add(row.ProcessId); added = true; } } while (added);
  const nodes = rows.filter((row) => owned.has(row.ProcessId) && row.Name === 'node.exe');
  return { processes: rows.filter((row) => owned.has(row.ProcessId)).length, nodeProcesses: nodes.length, nodeWorkingSetMiB: nodes.reduce((sum, row) => sum + Number(row.WorkingSetSize), 0) / 1048576 };
}

const cdpDeadline = Date.now() + 90000;
let page, socket;
try {
for (;;) {
  try {
    const targets = await (await fetch('http://127.0.0.1:' + debugPort + '/json/list')).json();
    page = targets.find((row) => row.type === 'page' && row.url === 'http://tauri.localhost/');
    if (page) break;
  } catch { /* The isolated WebView endpoint is not listening yet. */ }
  if (Date.now() >= cdpDeadline) throw Error('The smoke WebView never exposed its CDP endpoint');
  await delay(250);
}
socket = new WebSocket(page.webSocketDebuggerUrl);
await once(socket, 'open');
} catch (failure) {
  socket?.close();
  if (child.exitCode === null && child.signalCode === null) { child.kill(); await Promise.race([exited, delay(20000)]); }
  throw failure;
}
let sequence = 0;
const calls = new Map(), jsErrors = [];
socket.addEventListener('message', ({ data }) => {
  const message = JSON.parse(data);
  if (message.method === 'Runtime.exceptionThrown') jsErrors.push(message.params.exceptionDetails.text);
  const row = calls.get(message.id);
  if (row) { calls.delete(message.id); clearTimeout(row.timer); message.error ? row.reject(Error(message.error.message)) : row.resolve(message.result); }
});
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const id = ++sequence, timer = setTimeout(() => { calls.delete(id); reject(Error('The native window stopped answering ' + method)); }, 10000);
  calls.set(id, { resolve, reject, timer }); socket.send(JSON.stringify({ id, method, params }));
});
const evaluate = async (expression) => {
  const reply = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (reply.exceptionDetails) throw Error([reply.exceptionDetails.text, reply.exceptionDetails.exception && reply.exceptionDetails.exception.description, expression.slice(0, 90)].filter(Boolean).join(' | ').slice(0, 420));
  return reply.result?.value;
};
const waitFor = async (predicate, message, timeout = 60000) => {
  const stop = Date.now() + timeout;
  for (;;) {
    if (await evaluate(`Boolean(${predicate})`)) return true;
    if (Date.now() >= stop) throw Error('Native window timeout: ' + message);
    await delay(150);
  }
};
const poll = async (read, decide, message, timeout = 60000) => {
  const stop = Date.now() + timeout;
  for (;;) {
    const value = await evaluate(read);
    if (decide(value)) return value;
    if (Date.now() >= stop) throw Error('Native window timeout: ' + message + ' | last=' + JSON.stringify(value));
    await delay(300);
  }
};
async function click(selector, label) {
  const point = await evaluate(`(() => { const node = document.querySelector(${JSON.stringify(selector)}); if (!node) throw new Error('missing control ' + ${JSON.stringify(selector)}); if (node.disabled) throw new Error('disabled control ' + ${JSON.stringify(selector)}); const box = node.getBoundingClientRect(); if (!box.width || !box.height) throw new Error('unpainted control ' + ${JSON.stringify(selector)}); return { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) }; })()`);
  const before = Date.now();
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...point });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...point });
  await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
  steps.push({ action: label || selector, selector, trusted: 'mouse', roundTripMs: Date.now() - before });
}
async function clickCard(index, label) {
  const point = await evaluate(`(() => { const node = document.querySelectorAll('[data-session]')[${index}]; if (!node) throw new Error('no session card at ' + ${index}); const box = node.getBoundingClientRect(); if (!box.width || !box.height) throw new Error('unpainted session card'); const x = Math.round(box.x + box.width / 2), y = Math.round(box.y + box.height / 2); const top = document.elementFromPoint(x, y); if (!top || !(top === node || node.contains(top))) throw new Error('session card is covered by ' + (top ? top.tagName + '.' + (top.className || top.id) : 'nothing')); return { x, y }; })()`);
  const before = Date.now();
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...point });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...point });
  await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
  steps.push({ action: label, trusted: 'mouse', roundTripMs: Date.now() - before });
}
const typeInto = async (selector, text, label) => {
  await click(selector, label || 'focus ' + selector);
  await evaluate(`(() => { const node = document.querySelector(${JSON.stringify(selector)}); if (node.select) node.select(); return true; })()`);
  await send('Input.insertText', { text });
  steps.push({ action: (label || 'type ') + selector, trusted: 'insertText', characters: text.length });
};
const invoke = async (command, request) => JSON.parse(String(await evaluate(`window.__TAURI__.core.invoke(${JSON.stringify(command)}, ${JSON.stringify(request ?? null)}).then((value) => JSON.stringify(value ?? null))`)));
const sendTurn = async (text) => { await typeInto('#prompt', text, 'compose ' + text.slice(0, 18)); await click('#action-button', 'send ' + text.slice(0, 18)); };
const probeVisible = async () => (await invoke('smoke_probe'))[5];
const enginePid = async () => (await invoke('runtime_request', { action: 'status', payload: null })).pid;
const visibleSettle = async (want) => { for (let attempt = 0; attempt < 80 && await probeVisible() !== want; attempt++) await delay(150); return probeVisible(); };
let verifiedWindowOwner = false;

try {
  await send('Runtime.enable'); await send('Page.enable');
  await waitFor('window.__TAURI__ && window.AgentStudioDesktop', 'the desktop page did not initialise');
  const identity = await invoke('smoke_probe');
  assert.equal(identity[6], profileIdentifier, 'CDP window belongs to a different app identity');
  assert.equal(identity[7], child.pid, 'CDP window belongs to a different process');
  verifiedWindowOwner = true;
  await invoke('desktop_action', { action: 'show' });
  assert.equal(await visibleSettle(true), true, 'the native show action left the window invisible');
  await waitFor('document.querySelector("h1") && document.querySelector("h1").getBoundingClientRect().height > 0', 'the shown window never painted a layout box');
  assert.equal(await evaluate('new Promise(resolve => requestAnimationFrame(() => resolve(true)))'), true, 'the native WebView produced no animation frame');
  assert.ok(await evaluate('document.querySelectorAll("button").length > 6'), 'the native workbench painted no interactive controls');
  checks.push('the isolated smoke WebView2 paints, exposes controls and answers trusted input');

  assert.equal((await invoke('runtime_request', { action: 'status', payload: null })).state, 'stopped', 'the smoke profile engine started without a user intent');
  await click('#refresh-sessions', 'first history refresh starts the engine');
  await waitFor('document.documentElement.dataset.runtimeState === "ready"', 'the engine did not reach ready through the native window');
  const engineReady = await sampleOwned();
  assert.ok(engineReady.nodeProcesses >= 1, 'the ready engine produced no owned node process to sample');
  checks.push('the first native intent starts the engine inside the smoke profile (' + engineReady.nodeProcesses + ' node processes, ' + engineReady.nodeWorkingSetMiB.toFixed(1) + ' MiB)');

  // The product refuses a manual ACP agent whose per-Agent history directory is unverified; assert that guard through the native UI.
  await click('#runtime-open', 'open the engine settings page');
  await click('[data-settings-tab="extensions"]', 'open the extensions tab');
  await waitFor('document.querySelector("#engine-extension-form")', 'the manual ACP form did not render');
  await typeInto('#engine-extension-form [name="name"]', 'NATIVE SMOKE SYNTHETIC', 'manual agent name');
  await typeInto('#engine-extension-form [name="command"]', path.join(runtime, 'node.exe'), 'manual agent command');
  await typeInto('#engine-extension-form [name="args"]', JSON.stringify([acp, capture]), 'manual agent arguments');
  await evaluate('document.querySelector("#engine-extension-form").requestSubmit(); true');
  const refusal = await poll("(() => { const row = Array.from(document.querySelectorAll('.settings-agent-row')).find((node) => node.innerText.includes('custom') || node.innerText.includes('NATIVE SMOKE')); const statuses = Array.from(document.querySelectorAll('[role=status]')).map((node) => node.textContent); return { text: row ? row.innerText.replace(/\\s+/g, ' ') : (statuses[0] || 'empty'), options: Array.from(document.querySelectorAll('#agent-picker option')).map((node) => node.textContent) }; })()", (value) => String(value.text).includes('尚未验证独立对话目录'), 'the manual ACP agent was not refused by name', 60000);
  assert.ok(!refusal.options.some((text) => text.includes('NATIVE SMOKE SYNTHETIC')), 'the refused manual agent still entered the native Agent picker');
  checks.push('the native client refuses an unverified manual ACP agent by name and keeps it out of the picker');

  await click('[data-settings-tab="agents"]', 'agents tab');
  await waitFor('document.querySelector(\'[data-preset="deepseek"]\')', 'the DeepSeek Harness row did not render');
  const dshName = await evaluate('document.querySelector(\'[data-preset="deepseek"]\').closest(".settings-agent-row").querySelector("strong").textContent');
  await click('[data-preset="deepseek"]', 'connect the isolated DeepSeek Harness');
  const dshStatus = await poll('document.querySelector(\'[data-preset="deepseek"]\').closest(".settings-agent-row").querySelector("[role=status]").textContent', (text) => /\d+ 个模型/.test(String(text)) || /失败|错误|未接入/.test(String(text)), 'the real DSH connection did not settle', 240000);
  assert.match(String(dshStatus), /\d+ 个模型/, 'the native DSH connection did not expose models: ' + dshStatus);
  checks.push('the native window connects the isolated DSH Agent through its own verified directory (' + dshStatus + ')');

  const picked = await evaluate(`(() => { const picker = document.querySelector('#agent-picker'); const row = Array.from(picker.options).find((option) => option.textContent.includes(${JSON.stringify(dshName)})) || Array.from(picker.options).find((option) => !/Codex/i.test(option.textContent)); if (!row) return null; picker.value = row.value; picker.dispatchEvent(new Event('change', { bubbles: true })); return { value: row.value, text: row.textContent }; })()`);
  assert.ok(picked, 'the connected DSH Agent is missing from the native Agent picker');
  await waitFor('document.querySelector("#model-picker option") !== null', 'the selected Agent exposed no model list');
  const modelChoice = await evaluate(`(() => { const picker = document.querySelector('#model-picker'); const magpie = Array.from(picker.options).find((option) => /Magpie/i.test(option.textContent)); if (magpie) { picker.value = magpie.value; picker.dispatchEvent(new Event('change', { bubbles: true })); return magpie.textContent; } return picker.options[0]?.textContent ?? null; })()`);
  await click('#runtime-open', 'close the settings page');
  checks.push('switching the native Agent picker keeps the model list and selects ' + String(modelChoice || 'the default model'));

  // A real project inside the smoke profile, registered through the native projects form.
  await click('#runtime-open', 'reopen settings for the project');
  await click('[data-settings-tab="projects"]', 'projects tab');
  const field = '#engine-project-form [name="path"]';
  await waitFor('document.querySelector("#engine-project-form")', 'the project form did not render');
  await typeInto(field, projectRoot, 'project path');
  await evaluate('document.querySelector("#engine-project-form").requestSubmit(); true');
  const folder = projectRoot.split(/[\\\\/]/).at(-1).toLowerCase();
  await waitFor(`Array.from(document.querySelectorAll('.engine-projects span')).some((node) => node.textContent.split(/[\\\\/]/).at(-1).toLowerCase() === ${JSON.stringify(folder)})`, 'the native form did not register the synthetic project', 40000);
  await click('#runtime-open', 'close settings before chatting');
  checks.push('the native projects form registers a synthetic Chinese-path project inside the smoke profile');

  await click('#new-chat', 'new conversation');
  await sendTurn('NATIVE_WINDOW_TURN_PING 请只回复四个字：原生验收，不要调用任何工具。');
  await waitFor(`document.querySelector('.message.assistant') !== null`, 'no assistant bubble appeared', 180000);
  const settled = await poll('(() => { const rows = Array.from(document.querySelectorAll(".message.assistant")); const last = rows[rows.length - 1]; return JSON.stringify({ count: rows.length, text: (last && last.querySelector(".markdown") ? last.querySelector(".markdown").innerText : "").replace(/\\s+/g, " "), caret: Boolean(last && last.querySelector(".stream-caret")) }); })()', (raw) => { const value = JSON.parse(raw); return value.count >= 1 && !value.caret && value.text.trim().length > 0; }, 'the assistant reply never finished streaming', 240000).then((raw) => JSON.parse(raw));
  const firstReply = settled.text.slice(0, 120);
  assert.ok(settled.count >= 1 && firstReply.length > 0, 'the assistant bubble stayed empty: ' + JSON.stringify(settled));
  assert.equal(await evaluate(`document.querySelectorAll('.message.user').length`), 1, 'the native window dispatched the same prompt twice');
  checks.push('a trusted send streams to completion in the native transcript: ' + firstReply);

  await sendTurn('NATIVE_WINDOW_TURN_CANCEL 请写一篇很长的中文文章，慢慢输出，不要停。');
  await waitFor(`document.querySelector('#action-button[data-mode="stop"]')`, 'the composer never entered the stop state');
  const streamedBeforeStop = await poll("(() => { const rows = document.querySelectorAll('.message.assistant'); const last = rows[rows.length - 1]; return last ? last.innerText.replace(/\\s+/g, ' ').length : 0; })()", (length) => length > 40, 'no visible streamed text arrived before the stop', 120000);
  await click('#action-button', 'stop the running turn');
  const cancelBranch = await poll("(() => { const text = document.body.innerText; if (text.includes('已停止这一轮')) return 'stopped'; if (text.includes('这一轮已经结束')) return 'already-ended'; if (text.includes('停止失败')) return 'failure'; return 'pending'; })()", (value) => value !== 'pending', 'the stop click produced no observable outcome', 60000);
  await waitFor(`document.querySelector('#action-button[data-mode="send"]')`, 'the composer did not return to send mode after the stop');
  const frozenLength = await evaluate("(() => { const rows = document.querySelectorAll('.message.assistant'); return rows[rows.length - 1].innerText.length; })()");
  await delay(4000);
  const laterLength = await evaluate("(() => { const rows = document.querySelectorAll('.message.assistant'); return rows[rows.length - 1].innerText.length; })()");
  assert.equal(laterLength, frozenLength, 'the assistant bubble kept growing 4s after the native stop (' + frozenLength + ' -> ' + laterLength + ')');
  assert.ok(!(await evaluate("document.body.innerText.includes('停止失败')")), 'the native stop reported a failure for a turn that had already ended');
  assert.equal(await evaluate(`document.querySelectorAll('.message.user').length`), 2, 'the stopped prompt was duplicated in the native transcript');
  checks.push('stopping after ' + streamedBeforeStop + ' characters of visible streaming took the ' + cancelBranch + ' branch: transcript frozen, composer restored, no failure text');

  // The permission card is only produced when the connected Agent asks for a decision; record whether it appeared for this real turn.
  let permissionChoice = null;
  const permissionCard = await evaluate("Boolean(document.querySelector('.permission-card'))");
  if (permissionCard) {
    permissionChoice = await evaluate("(() => { const buttons = Array.from(document.querySelectorAll('.permission-card .permission-actions button')); const allow = buttons.find((node) => /允许|一次|Allow/i.test(node.textContent)) || buttons[0]; const box = allow.getBoundingClientRect(); return { label: allow.textContent.trim(), option: allow.dataset.option, width: box.width, height: box.height }; })()");
    await click('.permission-card .permission-actions button', 'answer the native permission card');
    await waitFor("(() => !document.querySelector('.permission-card'))()", 'the native permission card stayed open after answering');
    checks.push('a native permission card was hit-tested and answered with a trusted click: ' + JSON.stringify(permissionChoice));
  } else {
    checks.push('this real DSH turn completed without a native permission card, so the in-window decision path stays uncovered by this run');
  }

  const cardsBefore = await evaluate('document.querySelectorAll("[data-session]").length');
  assert.ok(cardsBefore >= 1, 'the native session list lost its conversation after the turns');
  await click('#new-chat', 'second conversation');
  await typeInto('#prompt', 'SECOND_CONVERSATION_MARKER 请只回复一个字：二', 'compose second conversation');
  let secondRefusal = null, secondAttempts = 0, secondAdmitted = false;
  const busySnapshot = "(() => JSON.stringify({ cards: document.querySelectorAll('[data-session]').length, note: (document.querySelector('.error-note') || {}).textContent || null, mode: document.querySelector('#action-button').dataset.mode, title: (document.querySelector('#conversation-title') || {}).textContent || null }))()";
  for (let round = 0; round < 5 && !secondAdmitted; round++) {
    await click('#action-button', 'send the second conversation (attempt ' + (round + 1) + ')');
    secondAttempts += 1;
    await delay(2500);
    const value = JSON.parse(await evaluate(busySnapshot));
    if (value.note && value.note.includes('仍在执行')) {
      secondRefusal = value.note.replace(/\s+/g, ' ').slice(0, 160);
      await poll(busySnapshot, (raw) => { const row = JSON.parse(raw); return row.mode === 'send'; }, 'the engine never released the composer after the busy refusal', 240000);
      continue;
    }
    secondAdmitted = value.cards > cardsBefore || String(value.title).includes('SECOND_CONVERSATION_MARKER');
  }
  assert.ok(secondAdmitted, 'the second conversation was never admitted after ' + secondAttempts + ' attempts; last refusal=' + (secondRefusal || 'none'));
  if (secondRefusal) checks.push('a cross-session send was refused once with the product guard and admitted on attempt ' + secondAttempts + ' after the earlier turn released: ' + secondRefusal);
  const firstIndex = await evaluate("(() => { const rows = Array.from(document.querySelectorAll('[data-session]')); return rows.findIndex((node) => node.innerText.includes('NATIVE_WINDOW_TURN_PING')); })()");
  assert.ok(firstIndex >= 0, 'the first conversation card is missing from the native history list');
  await clickCard(firstIndex, 'switch back to the first conversation');
  const firstView = await poll("(() => { const view = document.querySelector('#conversation-view'); return (view ? view.innerText : '').replace(/\\s+/g, ' ') + ' @title=' + (document.querySelector('#conversation-title')?.textContent ?? ''); })()", (text) => String(text).includes('NATIVE_WINDOW_TURN_PING'), 'switching sessions did not re-read the first transcript');
  assert.ok(String(firstView).includes(firstReply.slice(0, 12)), 'the earlier assistant reply did not re-render after switching sessions');
  assert.ok(!String(firstView).includes('SECOND_CONVERSATION_MARKER'), 'the second conversation leaked into the first transcript view');
  const secondIndex = await evaluate("(() => { const rows = Array.from(document.querySelectorAll('[data-session]')); return rows.findIndex((node) => node.innerText.includes('SECOND_CONVERSATION_MARKER')); })()");
  assert.ok(secondIndex >= 0 && secondIndex !== firstIndex, 'the two conversations are not separately addressable in the native history list');
  await clickCard(secondIndex, 'switch to the second conversation');
  const secondView = await poll("(() => { const view = document.querySelector('#conversation-view'); return (view ? view.innerText : '').replace(/\\s+/g, ' ') + ' @title=' + (document.querySelector('#conversation-title')?.textContent ?? ''); })()", (text) => String(text).includes('SECOND_CONVERSATION_MARKER'), 'switching to the second conversation did not re-read its transcript');
  assert.ok(!String(secondView).includes('NATIVE_WINDOW_TURN_PING'), 'the first conversation leaked into the second transcript view');
  checks.push('switching native conversations re-reads each transcript in isolation across ' + cardsBefore + ' pre-existing cards (first view ' + String(firstView).length + ' chars, second ' + String(secondView).length + ' chars)');

  const ownerPid = await enginePid();
  const busyMode = () => evaluate(`document.querySelector('#action-button').dataset.mode`);
  let secondStillRunning = (await busyMode()) === 'stop';
  if (!secondStillRunning) {
    await sendTurn('NATIVE_WINDOW_TURN_BUSY 请只回复一个字：好。');
    await waitFor(`document.querySelector('#action-button[data-mode="stop"]') || document.querySelector('.stream-caret')`, 'the busy turn never started', 120000);
  }
  secondStillRunning = (await busyMode()) === 'stop';
  const responsiveStart = Date.now();
  let clicksDuringRunning = 0;
  for (let index = 0; index < 5; index++) {
    if (await evaluate("document.querySelector('#action-button').dataset.mode === 'stop'")) clicksDuringRunning += 1;
    await click('#theme-toggle', 'responsive click while a turn runs');
    if (await evaluate("document.querySelector('#action-button').dataset.mode === 'stop'")) clicksDuringRunning += 1;
    await click('#theme-toggle', 'restore the theme');
  }
  const responsiveMs = Date.now() - responsiveStart;
  assert.ok(responsiveMs < 8000, 'ten trusted clicks took ' + responsiveMs + 'ms while a turn was running');
  if (await evaluate(`document.querySelector('#action-button[data-mode="stop"]') !== null`)) { await click('#action-button', 'stop the busy turn'); await waitFor(`document.querySelector('#action-button[data-mode="send"]')`, 'the busy turn did not end after cancel'); }
  assert.equal(await enginePid(), ownerPid, 'the running turn replaced the engine owner');
  checks.push('ten trusted clicks round-trip in ' + responsiveMs + 'ms on the same engine owner, ' + clicksDuringRunning + ' of them sampled while the composer was still running');

  await click('#window-close', 'close to the tray');
  assert.equal(await visibleSettle(false), false, 'the native close did not hide the window');
  assert.equal(await enginePid(), ownerPid, 'hiding the native window changed the engine owner');
  await invoke('desktop_action', { action: 'show' });
  assert.equal(await visibleSettle(true), true, 'the tray show action did not restore the native window');
  assert.equal(await enginePid(), ownerPid, 'waking the window replaced the engine owner');
  await click('#refresh-sessions', 'history refresh after waking');
  checks.push('hiding to the tray and showing again keeps the same engine owner and a responsive window');

  await click('#runtime-open', 'reopen settings for the stop');
  await click('[data-settings-tab="general"]', 'general tab before stop');
  await click('[data-engine="stop"]', 'stop the engine from the native window');
  await waitFor('document.documentElement.dataset.runtimeState === "stopped"', 'the engine did not stop from the native window');
  assert.equal(await invoke('smoke_job_processes'), 0, 'native stop left owned processes behind');
  checks.push('the native stop drains the owned Windows job before reporting stopped');

  assert.equal(await evaluate('typeof (window.AgentStudioDesktop && window.AgentStudioDesktop.exit)'), 'function', 'the native page exposes no exit owner');
  await evaluate('window.AgentStudioDesktop.exit(); true');
  const [code] = await Promise.race([exited, delay(90000).then(() => ['timeout'])]);
  assert.equal(code, 0, 'the smoke application did not exit cleanly (' + code + '): ' + appStderr.slice(-400));
  const { stdout } = await execute('powershell.exe', ['-NoProfile', '-Command', 'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId | ConvertTo-Json -Compress'], { windowsHide: true });
  const rows = JSON.parse(stdout);
  let added;
  do { added = false; for (const row of rows) if (owned.has(row.ParentProcessId) && !owned.has(row.ProcessId)) { owned.add(row.ProcessId); added = true; } } while (added);
  assert.deepEqual(rows.filter((row) => owned.has(row.ProcessId)).map((row) => row.ProcessId), [], 'smoke-owned processes survived the exit');
  checks.push('every process owned by the smoke application exits with it');

  const appExit = JSON.parse(await readFile(appExitReport, 'utf8'));
  assert.equal(appExit.ok, false, 'the smoke build reported an injected harness result during an inspect run');
  assert.match(String(appExit.error), /exited before completing/, 'unexpected app-exit receipt: ' + JSON.stringify(appExit));
  checks.push('the inspect phase kept the injected harness inactive and the native exit receipt still fired');
  assert.deepEqual(jsErrors, [], 'the native window raised JavaScript errors: ' + JSON.stringify(jsErrors.slice(0, 3)));

  const dailyAfter = await treeDigest(dailyData);
  assert.equal(dailyAfter.digest, dailyBefore.digest, 'the daily profile metadata changed while the smoke window was driven');
  const smokeCatalog = JSON.parse(await readFile(path.join(smokeData, 'workspace-catalog.json'), 'utf8').catch(() => '{"workspaces":[]}'));
  const dailyCatalog = JSON.parse(await readFile(path.join(dailyData, 'workspace-catalog.json'), 'utf8'));
  const shared = (smokeCatalog.workspaces ?? []).map((row) => row.workspaceId).filter((id) => (dailyCatalog.workspaces ?? []).some((row) => row.workspaceId === id));
  assert.deepEqual(shared, [], 'the smoke profile adopted a daily workspace');
  checks.push('the daily profile metadata stayed unchanged (' + dailyAfter.files + ' files) and the smoke profile owns ' + (smokeCatalog.workspaces ?? []).length + ' workspace(s)');

  const report = {
    ok: true, smokeOnly: true, notForDistribution: true, realAgentTurn: true,
    executable: candidate, exeSha256: createHash('sha256').update(await readFile(candidate)).digest('hex'),
    smokeProfile: smokeData, dailyProfile: dailyData, dailyTreeDigest: dailyAfter.digest, dailyFiles: dailyAfter.files,
    agent: { name: dshName, status: dshStatus, model: modelChoice }, cancel: { branch: cancelBranch, streamedCharactersBeforeStop: streamedBeforeStop, frozenLength, laterLength },
    secondConversation: { attempts: secondAttempts, admitted: secondAdmitted, refusal: secondRefusal, cardsBefore },
    project: projectRoot, permissionCard, permissionChoice, cacheSeed: seededEntries === 0 ? 'copied' : 'reused', smokeProfileReset: false, freshProfile: true, profileIdentifier,
    engineReadySample: engineReady, responsiveClicksMs: responsiveMs, trustedSteps: steps.length, steps, checks,
    limits: ['A few short real turns were sent through the user-owned isolated DSH Agent and its Magpie routing group; no account switch, no purchase, no transcript export.',
      'The harness claims a new smoke profile and preserves all previous roots; the daily profile is only read for metadata hashing.',
      'History switching covers only the sessions this run created; other chats and native histories stay untouched.',
      'Responsiveness is measured as trusted-input round-trip while a turn runs, not as a CPU or memory claim.',
      'The smoke binary carries the smoke-test harness and its own identifier; its embedded runtime is verified byte-identical to the shipped candidate but the Rust shell differs.'],
    testedAt: new Date().toISOString(),
  };
  await writeFile(reportPath, JSON.stringify(report, null, 2) + '\n');
  await mkdir(path.join(desktop, 'runtime/state/native-window-interaction'), { recursive: true });
  await writeFile(path.join(desktop, 'runtime/state/native-window-interaction/report.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({ ok: true, checks: checks.length, permissionCard, cancelBranch, secondAttempts, responsiveClicksMs: responsiveMs, exeSha256: report.exeSha256 }));
} catch (failure) {
  const diagnosis = verifiedWindowOwner ? await evaluate('(() => ({ engineState: document.documentElement.dataset.runtimeState, picker: Array.from(document.querySelectorAll("#agent-picker option")).map((row) => row.textContent).slice(0, 8), models: Array.from(document.querySelectorAll("#model-picker option")).map((row) => row.textContent).slice(0, 6), statuses: Array.from(document.querySelectorAll("[role=status]")).map((row) => row.textContent.replace(/\\s+/g, " ").slice(0, 90)).slice(0, 8), errors: Array.from(document.querySelectorAll(".settings-error, .engine-error, [role=alert]")).map((row) => row.textContent.replace(/\\s+/g, " ").slice(0, 160)).slice(0, 4), page: document.body.innerText.replace(/\\s+/g, " ").slice(0, 700) }))()').catch(() => null) : { skipped: 'Unverified window owner; no page contents read' };
  const shot = verifiedWindowOwner ? await send('Page.captureScreenshot', { format: 'png' }).catch(() => null) : null;
  if (shot) await writeFile(reportPath + '.failure.png', Buffer.from(shot.data, 'base64'));
  await writeFile(reportPath + '.failure.json', JSON.stringify({ ok: false, error: String(failure?.message ?? failure), checks, steps, diagnosis }, null, 2) + '\n');
  console.log(JSON.stringify({ ok: false, error: String(failure?.message ?? failure).slice(0, 300), diagnosis }));
  throw failure;
} finally {
  if (child.exitCode === null && child.signalCode === null) { child.kill(); await Promise.race([exited, delay(20000)]); }
  socket.close();
  for (const row of calls.values()) { clearTimeout(row.timer); row.reject(Error('CDP closed')); }
}
