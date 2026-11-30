// What did the stub bridge actually return for chatRefresh cfg-magpie-dsh?
import http from "node:http";
import { readFile, mkdtemp, rm } from "node:fs/promises";
import { spawn } from "node:child_process";
import { once } from "node:events";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
const { stub, test } = await import("./fixtures.mjs");
const here = path.dirname(fileURLToPath(import.meta.url));
const dist = path.resolve(here, "../../dist");
const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8" };
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  if (url.pathname === "/__stub.js") { res.writeHead(200, { "content-type": types[".js"] }); res.end(stub); return; }
  if (url.pathname === "/__test.js") { res.writeHead(200, { "content-type": types[".js"] }); res.end(test); return; }
  const file = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
  try { let body = await readFile(path.join(dist, file));
    if (file === "index.html") body = String(body).replace("<head>", '<head>\n<script src="/__stub.js"></script>\n<script src="/__test.js"></script>');
    res.writeHead(200, { "content-type": types[path.extname(file)] || "application/octet-stream" }); res.end(body);
  } catch { res.writeHead(404); res.end(); }
});
await new Promise(r => server.listen(0, "127.0.0.1", r));
const port = server.address().port;
const profile = await mkdtemp(path.join(os.tmpdir(), "pz-"));
const child = spawn("C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", ["--headless=new","--disable-gpu","--no-first-run","--no-proxy-server","--user-data-dir="+profile,"--window-size=1280,820","--remote-debugging-port=0",`http://127.0.0.1:${port}/`], { windowsHide: true, stdio: ["ignore","ignore","pipe"] });
let stderr = ""; child.stderr.on("data", c => stderr += c);
const m = await new Promise(resolve => { const t0 = Date.now(); const timer = setInterval(() => { const mm = stderr.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/); if (mm) { clearInterval(timer); resolve(mm[1]); } else if (Date.now()-t0 > 15000) { clearInterval(timer); resolve(null); } }, 150); });
let pageWs = "";
for (let i = 0; i < 40 && !pageWs; i++) { try { const t = await (await fetch(`http://127.0.0.1:${m}/json/list`)).json(); const p = t.find(r => r.type === "page" && r.url.includes("127.0.0.1")); if (p) pageWs = p.webSocketDebuggerUrl; } catch {} if (!pageWs) await new Promise(r => setTimeout(r, 200)); }
const socket = new WebSocket(pageWs); await once(socket, "open");
let seq = 0; const pending = new Map();
socket.addEventListener("message", ({ data }) => { const msg = JSON.parse(data); const h = pending.get(msg.id); if (h) { pending.delete(msg.id); h(msg); } });
const send = (method, params = {}) => new Promise((res) => { const i = ++seq; pending.set(i, res); socket.send(JSON.stringify({ id: i, method, params })); });
const evaluate = async (expression) => { const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }); return r.result?.result?.value; };
for (let i = 0; i < 40; i++) { if (await evaluate("Boolean(document.querySelector('.home-view'))")) break; await new Promise(r => setTimeout(r, 200)); }
const out = await evaluate(`(async () => {
  const calls = [];
  const orig = window.__TAURI__.core.invoke;
  window.__TAURI__.core.invoke = (cmd, args) => { if (args?.action === 'chatRefresh') calls.push(args.payload.configId); return orig(cmd, args); };
  const picker = document.querySelector('#agent-picker');
  picker.value = 'cfg-magpie-dsh'; picker.dispatchEvent(new Event('change', { bubbles: true }));
  await new Promise(r => setTimeout(r, 1500));
  return JSON.stringify({ refreshCalls: calls, stateLen: window.__probeStateLen || 'n/a' });
})()`);
console.log("REFRESH:", out);
socket.close(); child.kill(); await rm(profile, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
server.close();
