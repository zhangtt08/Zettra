// Diagnose typography: dump computed font info for key elements of our app,
// including which font actually renders (via document.fonts.check + canvas measure).
import http from "node:http";
import { readFile, mkdtemp, rm } from "node:fs/promises";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { once } from "node:events";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";

const { stub } = await import("./fixtures.mjs");
const here = path.dirname(fileURLToPath(import.meta.url));
const dist = path.resolve(here, "../../dist");
const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8" };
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
const profile = await mkdtemp(path.join(os.tmpdir(), "agent-studio-fontdiag-"));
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
let seq = 0;
const pending = new Map();
socket.addEventListener("message", ({ data }) => {
  const msg = JSON.parse(data);
  const row = pending.get(msg.id);
  if (row) { pending.delete(msg.id); msg.error ? row.reject(new Error(msg.error.message)) : row.resolve(msg.result); }
});
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const id = ++seq; pending.set(id, { resolve, reject });
  socket.send(JSON.stringify({ id, method, params }));
});
const evaluate = async (expression) => {
  const reply = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (reply.exceptionDetails) throw new Error(reply.exceptionDetails.text);
  return reply.result.value;
};
const deadline2 = Date.now() + 10000;
while (!(await evaluate("Boolean(document.querySelector('.home-view'))"))) {
  if (Date.now() >= deadline2) throw new Error("no home view");
  await new Promise((r) => setTimeout(r, 150));
}
await evaluate("document.documentElement.dataset.theme='dark'; true");
await new Promise((r) => setTimeout(r, 300));

const diag = await evaluate(`(() => {
  const canvas = document.createElement('canvas').getContext('2d');
  const probe = (label, el) => {
    if (!el) return { label, missing: true };
    const cs = getComputedStyle(el);
    // Measure one CJK char width at the computed font to infer effective family
    canvas.font = cs.fontWeight + ' ' + cs.fontSize + ' ' + cs.fontFamily;
    const w = canvas.measureText('探').width;
    // Also measure with explicit Segoe UI and with Microsoft YaHei for reference
    canvas.font = cs.fontWeight + ' ' + cs.fontSize + ' "Segoe UI"';
    const wSegoe = canvas.measureText('探').width;
    canvas.font = cs.fontWeight + ' ' + cs.fontSize + ' "Microsoft YaHei"';
    const wYahei = canvas.measureText('探').width;
    return { label, fontFamily: cs.fontFamily.slice(0, 80), fontSize: cs.fontSize, fontWeight: cs.fontWeight, lineHeight: cs.lineHeight, letterSpacing: cs.letterSpacing, textRenderWidth: Math.round(w * 10) / 10, wSegoe: Math.round(wSegoe * 10) / 10, wYahei: Math.round(wYahei * 10) / 10 };
  };
  return {
    viewport: { w: innerWidth, h: innerHeight, dpr: devicePixelRatio },
    h1: probe('welcome h1', document.querySelector('.welcome h1')),
    brand: probe('brand', document.querySelector('.brand')),
    nav: probe('nav-item', document.querySelector('.nav-item')),
    newchat: probe('new-chat', document.querySelector('.new-chat-button')),
    textarea: probe('composer textarea', document.querySelector('#prompt')),
    picker: probe('permission picker', document.querySelector('.composer-permission')),
    recent: probe('recent-card', document.querySelector('.recent-card')),
    htmlFontSize: getComputedStyle(document.documentElement).fontSize,
    bodyFont: getComputedStyle(document.body).font.slice(0, 90),
  };
})()`);
console.log(JSON.stringify(diag, null, 1));
socket.close();
child.kill();
await rm(profile, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
server.close();
process.exit(0);
