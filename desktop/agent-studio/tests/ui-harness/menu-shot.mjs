// Screenshot the composer with an open picker menu (dark theme).
import http from "node:http";
import { readFile, mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { once } from "node:events";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";

const { stub } = await import("./fixtures.mjs");
const here = path.dirname(fileURLToPath(import.meta.url));
const dist = path.resolve(here, "../../dist");
const outDir = process.env.AGENT_STUDIO_SHOT_DIR || path.resolve(here, "../../runtime/state/ui-harness");
const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".png": "image/png" };
const server = http.createServer(async (request, response) => {
  const url = new URL(request.url, "http://127.0.0.1");
  if (url.pathname === "/__stub.js") { response.writeHead(200, { "content-type": types[".js"] }); response.end(stub); return; }
  const file = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
  try {
    let body = await readFile(path.join(dist, file));
    if (file === "index.html") body = String(body).replace("<head>", '<head>\n    <script src="/__stub.js"></script>');
    response.writeHead(200, { "content-type": types[path.extname(file)] || "application/octet-stream" });
    response.end(body);
  } catch { response.writeHead(404); response.end(); }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const port = server.address().port;

const chrome = ["C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"].find((c) => existsSync(c));
const profile = await mkdtemp(path.join(os.tmpdir(), "agent-studio-menu-shot-"));
const child = spawn(chrome, [
  "--headless=new", "--disable-gpu", "--no-first-run", "--user-data-dir=" + profile,
  "--window-size=1280,820", "--remote-debugging-port=0", `http://127.0.0.1:${port}/`,
], { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
child.stderr.resume();
let portMatch;
for (let attempt = 0; attempt < 80 && !portMatch; attempt++) {
  try { portMatch = Number((await readFile(path.join(profile, "DevToolsActivePort"), "utf8")).split("\n")[0]); }
  catch { await new Promise((resolve) => setTimeout(resolve, 150)); }
}
if (!portMatch) throw new Error("Browser did not expose its DevTools port");
let pageWs = "";
const dl = Date.now() + 10000;
while (Date.now() < dl) {
  try {
    const targets = await (await fetch(`http://127.0.0.1:${portMatch}/json/list`)).json();
    const page = targets.find((row) => row.type === "page");
    if (page) { pageWs = page.webSocketDebuggerUrl; break; }
  } catch { /* retry */ }
  await new Promise((r) => setTimeout(r, 200));
}
if (!pageWs) throw new Error("Browser did not open the screenshot page");
const socket = new WebSocket(pageWs);
await once(socket, "open");
let seq = 0; const pending = new Map();
socket.addEventListener("message", ({ data }) => {
  const msg = JSON.parse(data);
  const row = pending.get(msg.id);
  if (row) { pending.delete(msg.id); msg.error ? row.reject(new Error(msg.error.message)) : row.resolve(msg.result); }
});
const send = (method, params = {}) => new Promise((resolve, reject) => { const id = ++seq; pending.set(id, { resolve, reject }); socket.send(JSON.stringify({ id, method, params })); });
const evaluate = async (expression) => {
  const reply = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (reply.exceptionDetails) throw new Error(reply.exceptionDetails.text);
  return reply.result.value;
};
const deadline = Date.now() + 10000;
while (!(await evaluate("Boolean(document.querySelector('.home-view'))"))) {
  if (Date.now() >= deadline) throw new Error("no home view");
  await new Promise((r) => setTimeout(r, 150));
}
await evaluate("document.documentElement.dataset.theme='dark'; true");
// Sync Magpie then switch to the DSH config so the model picker carries grouped routes.
await evaluate("(async () => { const invoke = window.__TAURI__.core.invoke; await invoke('runtime_request', { action: 'start', payload: null }); for (let i = 0; i < 60; i++) { const st = await invoke('runtime_request', { action: 'status', payload: null }); if (st.state === 'ready') break; await new Promise(r => setTimeout(r, 300)); } window.dispatchEvent(new CustomEvent('agent-studio:runtime', { detail: { state: 'ready', chatReady: true, version: '0.104.0', pid: 1234 } })); await new Promise(r => setTimeout(r, 1200)); const syncInvoke = window.__TAURI__.core.invoke; await syncInvoke('runtime_request', { action: 'chatMagpie', payload: {} }); window.dispatchEvent(new CustomEvent('agent-studio:providers')); await new Promise(r => setTimeout(r, 900)); window.dispatchEvent(new CustomEvent('agent-studio:runtime', { detail: { state: 'ready', chatReady: true, version: '0.104.0', pid: 1234 } })); await new Promise(r => setTimeout(r, 900)); await invoke('runtime_request', { action: 'chatMagpie', payload: {} }); window.dispatchEvent(new CustomEvent('agent-studio:providers')); await new Promise(r => setTimeout(r, 700)); const picker = document.querySelector('#agent-picker'); picker.value = 'cfg-magpie-dsh'; picker.dispatchEvent(new Event('change', { bubbles: true })); await new Promise(r => setTimeout(r, 900)); return true; })()");
// open the model picker cascade, then walk into the 模型 row so the shot
// shows the grouped model submenu like DSH. Re-assert dark here: the app
// module re-applies its localStorage theme after the initial set above.
await evaluate("document.documentElement.dataset.theme='dark'; localStorage.setItem('agent-studio-theme','dark'); true");
await evaluate("document.querySelector('#model-picker').closest('.picker-select').click(); true");
await new Promise((r) => setTimeout(r, 350));
const cascadeInfo = await evaluate("(() => { const rows = [...document.querySelectorAll('.picker-menu-cascade .picker-menu-row')]; return rows.map(r => r.querySelector('.picker-menu-row-label')?.textContent); })()");
console.log('CASCADE:', JSON.stringify(cascadeInfo));
const effortDebug = await evaluate("(() => { const s = document.querySelector('#effort-select'); return { exists: Boolean(s), options: s ? s.options.length : 0, host: Boolean(document.querySelector('#thinking-controls')), hostHidden: document.querySelector('#thinking-controls')?.hidden }; })()");
console.log('EFFORT:', JSON.stringify(effortDebug));
await evaluate("[...document.querySelectorAll('.picker-menu-cascade .picker-menu-row')][0].click(); true");
await new Promise((r) => setTimeout(r, 350));
const agentInfo = await evaluate("(() => { const a = document.querySelector('#agent-picker'); return [...a.options].map(o => o.value + ':' + o.text); })()"); console.log('AGENTS:', JSON.stringify(agentInfo));const modelInfo = await evaluate("(() => { const s = document.querySelector('#model-picker'); return { groups: [...s.querySelectorAll('optgroup')].map(g => g.label + ':' + g.querySelectorAll('option').length), options: s.options.length }; })()");
  console.log(JSON.stringify({ modelInfo }));
const menuInfo = await evaluate("(() => { const m = document.querySelector('.picker-menu'); return m ? { search: m.querySelector('.picker-menu-search')?.placeholder || null, headers: [...m.querySelectorAll('.picker-menu-header')].map(h => h.textContent), items: m.querySelectorAll('.picker-menu-item').length } : null; })()");
console.log('MENU:', JSON.stringify(menuInfo));
const shot = await send("Page.captureScreenshot", { format: "png" });
await mkdir(outDir, { recursive: true });
const out = path.join(outDir, "menu-dark.png");
await writeFile(out, Buffer.from(shot.data, "base64"));
// clipped close-ups: the cascade panel itself, then the effort submenu
const clipShot = async (name) => {
  const rect = await evaluate("(() => { const r = document.querySelector('.picker-menu').getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; })()");
  const clipped = await send("Page.captureScreenshot", { format: "png", clip: { ...rect, scale: 2 } });
  await writeFile(path.join(outDir, name), Buffer.from(clipped.data, "base64"));
  console.log(name, JSON.stringify(rect));
};
await evaluate("document.body.click(); true");
await new Promise((r) => setTimeout(r, 200));
await evaluate("document.querySelector('#model-picker').closest('.picker-select').click(); true");
await new Promise((r) => setTimeout(r, 250));
await clipShot("cascade-panel.png");
// second shot: the 推理等级 submenu through the cascade
await evaluate("[...document.querySelectorAll('.picker-menu-cascade .picker-menu-row')][1].click(); true");
await new Promise((r) => setTimeout(r, 250));
await clipShot("effort-panel.png");
const effortMenuInfo = await evaluate("(() => { const m = document.querySelector('.picker-menu'); return m ? { items: [...m.querySelectorAll('.picker-menu-item')].map(i => i.textContent), chip: document.querySelector('.model-pill .picker-effort')?.textContent } : null; })()");
console.log('EFFORT-MENU:', JSON.stringify(effortMenuInfo));
const shot2 = await send("Page.captureScreenshot", { format: "png" });
const out2 = path.join(outDir, "menu-effort-dark.png");
await writeFile(out2, Buffer.from(shot2.data, "base64"));
console.log(JSON.stringify({ ok: true, modelInfo, out, out2 }));
await send("Browser.close").catch(() => {});
socket.close(); child.kill();
await rm(profile, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
server.close();
process.exit(0);
