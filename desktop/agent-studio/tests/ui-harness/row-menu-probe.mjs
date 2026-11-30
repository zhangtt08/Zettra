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
let stderr = "";
child.stderr.on("data", (chunk) => { stderr += chunk; });
const portMatch = await new Promise((resolve) => {
  const deadline = Date.now() + 15000;
  const timer = setInterval(() => {
    const m = stderr.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/);
    if (m) { clearInterval(timer); resolve(m[1]); } else if (Date.now() > deadline) { clearInterval(timer); resolve(null); }
  }, 150);
});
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
// Row-menu probe: right-click a session card, dump the menu, click 收藏.
await evaluate("document.documentElement.dataset.theme='dark'; localStorage.setItem('agent-studio-theme','dark'); true");
const rc = await evaluate("(() => { const card = document.querySelector('[data-session]'); if (!card) return null; const r = card.getBoundingClientRect(); return JSON.stringify([Math.round(r.x + r.width / 2), Math.round(r.y + r.height / 2)]); })()");
if (!rc) { console.log("no session card in fixture home"); process.exit(0); }
const [rcx, rcy] = JSON.parse(rc);
await send("Input.dispatchMouseEvent", { type: "mousePressed", x: rcx, y: rcy, button: "right", clickCount: 1 });
await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: rcx, y: rcy, button: "right", clickCount: 1 });
await new Promise(r => setTimeout(r, 400));
const menu = await evaluate("(() => { const m = document.querySelector('.row-menu'); return m ? [...m.querySelectorAll('.row-menu-item')].map(i => i.textContent.trim()) : null; })()");
console.log("MENU ITEMS:", JSON.stringify(menu));
const storeBefore = await evaluate("JSON.stringify({ sessionState: typeof window.AgentStudioSessionState, archives: typeof window.AgentStudioArchives, favorites: localStorage.getItem('zettra-favorite-sessions') })");
console.log("STORE:", storeBefore);
await evaluate("(() => { const item = [...document.querySelectorAll('.row-menu-item')].find(i => i.textContent.includes('收藏')); if (!item) return 'no item'; item.click(); return 'clicked'; })()");
await new Promise(r => setTimeout(r, 400));
const after = await evaluate("(() => ({ favorites: localStorage.getItem('zettra-favorite-sessions'), star: Boolean(document.querySelector('.task-fav')), menuStillOpen: Boolean(document.querySelector('.row-menu')) }))()");
console.log("AFTER CLICK:", JSON.stringify(after));
const probeShot = await send("Page.captureScreenshot", { format: "png" });
await mkdir(outDir, { recursive: true });
await writeFile(path.join(outDir, "row-menu-dark.png"), Buffer.from(probeShot.data, "base64"));
console.log("saved row-menu-dark.png");
process.exit(0);

