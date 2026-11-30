// Trusted browser mouse events in an isolated smoke WebView, not HTMLElement.click().
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

let pages = [];
const deadline = performance.now() + 10000;
do {
  try { const targets = await (await fetch('http://127.0.0.1:18889/json/list')).json(); pages = targets.filter((row) => row.type === 'page' && row.url === 'http://tauri.localhost/'); } catch { /* Wait for this isolated browser's endpoint. */ }
  if (pages.length) break; await delay(100);
} while (performance.now() < deadline);
assert.equal(pages.length, 1);
const socket = new WebSocket(pages[0].webSocketDebuggerUrl);
await once(socket, 'open');
let sequence = 0;
const pending = new Map(), errors = [], results = [];
socket.addEventListener('message', ({ data }) => {
  const message = JSON.parse(data);
  if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.text);
  const row = pending.get(message.id);
  if (row) { pending.delete(message.id); clearTimeout(row.timer); if (message.error) row.reject(new Error(message.error.message)); else row.resolve(message.result); }
});
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const id = ++sequence;
  const timer = setTimeout(() => { pending.delete(id); reject(new Error('Browser stopped responding to ' + method)); }, 5000);
  pending.set(id, { resolve, reject, timer }); socket.send(JSON.stringify({ id, method, params }));
});
const evaluate = async (expression) => {
  const reply = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (reply.exceptionDetails) throw new Error(reply.exceptionDetails.text);
  return reply.result.value;
};
async function click(selector) {
  const point = await evaluate(`(() => { const node = document.querySelector(${JSON.stringify(selector)}); if (!node || node.disabled || !node.getClientRects().length) throw new Error('Control unavailable'); const box = node.getBoundingClientRect(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; })()`);
  const before = performance.now();
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...point });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...point });
  await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
  results.push({ selector, responseMs: Math.round(performance.now() - before) });
}
const output = fileURLToPath(new URL('../runtime/state/interaction-cdp/', import.meta.url));
await mkdir(output, { recursive: true });
try {
  await send('Runtime.enable'); await send('Page.enable'); await send('Performance.enable');
  const readyDeadline = performance.now() + 10000;
  while (!(await evaluate('Boolean(window.__TAURI__ && window.AgentStudioDesktop)'))) {
    if (performance.now() >= readyDeadline) throw new Error('The desktop page did not initialize');
    await delay(100);
  }
  assert.equal(await evaluate('window.AgentStudioRuntime.ready'), false);
  assert.equal(await evaluate('Boolean(document.querySelector(".engine-callout"))'), false);
  await send('Emulation.setFocusEmulationEnabled', { enabled:true });
  // Edge 157 can drop the very first CDP-injected keystrokes while the native
  // window activation settles. Re-arm and retry until a trusted key lands.
  let trusted = false;
  for (let attempt = 0; attempt < 30 && !trusted; attempt++) {
    await evaluate('window.__studioTestKeyboard=false; document.addEventListener("keydown", event => { window.__studioTestKeyboard=event.isTrusted; }, {once:true}); document.querySelector(".picker-select:has(> #agent-picker) > button").focus(); true');
    await send('Input.dispatchKeyEvent', { type:'keyDown', key:'ArrowDown', code:'ArrowDown', windowsVirtualKeyCode:40 });
    await send('Input.dispatchKeyEvent', { type:'keyUp', key:'ArrowDown', code:'ArrowDown', windowsVirtualKeyCode:40 });
    await delay(150);
    trusted = (await evaluate('window.__studioTestKeyboard')) === true;
    if (!trusted) await send('Input.dispatchKeyEvent', { type:'keyUp', key:'ArrowDown', code:'ArrowDown', windowsVirtualKeyCode:40 });
  }
  assert.equal(trusted, true, 'the native WebView must receive a trusted keyboard event');
  results.push({ selector:'#agent-picker:ArrowDown', trustedKeyboard:true });
  await evaluate(`new Promise((resolve, reject) => {
    const check = () => { if (window.AgentStudioRuntime?.ready && !document.querySelector('#agent-picker').disabled) { observer.disconnect(); clearTimeout(timer); resolve(true); } };
    const observer = new MutationObserver(check); observer.observe(document.documentElement, { subtree:true, attributes:true, childList:true });
    const timer = setTimeout(() => { observer.disconnect(); reject(new Error('Engine and Agent selector did not become ready')); }, 4000); check();
  })`);
  const maximized = await evaluate('window.__TAURI__.window.getCurrentWindow().isMaximized()');
  await click('#window-maximize');
  assert.equal(await evaluate('window.__TAURI__.window.getCurrentWindow().isMaximized()'), !maximized);
  await click('#window-maximize');
  assert.equal(await evaluate('window.__TAURI__.window.getCurrentWindow().isMaximized()'), maximized);
  for (let round = 0; round < 10; round++) {
    // The sidebar theme toggle was retired with the settings card redesign; the
    for (const selector of ['#runtime-open','[data-settings-tab="projects"]','[data-settings-tab="agents"]','[data-settings-tab="general"]','#pref-theme [value="dark"]','#pref-theme [value="light"]','[data-engine="close"]','#sidebar-toggle','#sidebar-toggle','#new-chat']) await click(selector);
  }
  await click('#prompt'); await send('Input.insertText', { text:'INTERACTION_TYPING_FIXTURE' });
  assert.equal(await evaluate('document.querySelector("#prompt").value'), 'INTERACTION_TYPING_FIXTURE');
  await click('#new-chat');
  await click('#runtime-open');
  await click('[data-settings-tab="agents"]');
  await click('[data-preset="zcode"]');
  const connectDeadline = performance.now() + 90000;
  let nativeZcodeStatus;
  do {
    nativeZcodeStatus = await evaluate(`document.querySelector('[data-preset="zcode"]').closest('.settings-agent-row').querySelector('[role="status"]').textContent`);
    if (!nativeZcodeStatus.startsWith('正在')) break;
    await delay(100);
  } while (performance.now() < connectDeadline);
  assert.ok(/\d+ 个模型/.test(nativeZcodeStatus), 'The real ZCode connection did not become ready: ' + nativeZcodeStatus);
  await evaluate('window.AgentStudioRuntime.open("extensions")');
  const directoryDeadline = performance.now() + 10000;
  while (!(await evaluate('document.querySelectorAll("[data-directory-agent]").length > 10'))) {
    if (performance.now() > directoryDeadline) throw new Error('The native Agent directory did not load');
    await delay(100);
  }
  const directoryEntries = await evaluate('document.querySelectorAll("[data-directory-agent]").length');
  await click('#agent-directory-search'); await send('Input.insertText', { text: 'Gemini' });
  assert.ok(await evaluate(`document.querySelector('#agent-directory-list').textContent.toLowerCase().includes('gemini')`));
  await click('[data-engine="close"]');
  const frame = await send('Page.getFrameTree');
  for (const file of ['app.js', 'runtime-ui.js', 'desktop.js', 'commands-ui.js']) {
    const resource = await send('Page.getResourceContent', { frameId:frame.frameTree.frame.id, url:'http://tauri.localhost/' + file });
    const actual = Buffer.from(resource.content, resource.base64Encoded ? 'base64' : 'utf8');
    const expected = await readFile(new URL('../ui/' + file, import.meta.url));
    assert.equal(createHash('sha256').update(actual).digest('hex'), createHash('sha256').update(expected).digest('hex'));
  }
  const stats = await send('Performance.getMetrics');
  const metrics = Object.fromEntries(stats.metrics.filter((row) => ['JSHeapUsedSize','Nodes','TaskDuration','ScriptDuration','LayoutCount'].includes(row.name)).map((row) => [row.name, row.value]));
  const screenshot = await send('Page.captureScreenshot', { format: 'png' });
  await writeFile(path.join(output, 'window.png'), Buffer.from(screenshot.data, 'base64'));
  assert.deepEqual(errors, []);
  const report = { ok: true, firstUseEntry:'keyboard-agent-picker', engineAndAgentsReady:true, typedDraft:true, nativeZcodeStatus, directoryEntries, physicalClickVerified:false, bundledUiMatchesSource:true, results, errors, metrics };
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report));
} finally {
  if (process.argv.includes('--exit') && socket.readyState === WebSocket.OPEN) { try { await evaluate('window.AgentStudioDesktop.exit(); true'); } catch { /* The launcher separately verifies process termination. */ } }
  socket.close(); for (const row of pending.values()) { clearTimeout(row.timer); row.reject(new Error('CDP closed')); }
}
