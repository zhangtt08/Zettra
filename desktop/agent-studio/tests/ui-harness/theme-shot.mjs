// Dual-theme home screenshots of the built page (dist) via headless Chrome CDP.
// Loads the real app with the stubbed bridge, forces each theme through the DOM
// (localStorage does not survive the fresh profile reload reliably), waits for the
// home view, and captures full-window PNGs for pixel comparison against the
// HARNESS reference.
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
const outDir = path.resolve(here, "../../runtime/state/ui-harness");
const chromeCandidates = [
  process.env.CHROME_PATH,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
].filter(Boolean);
const chrome = chromeCandidates.find((candidate) => existsSync(candidate));
if (!chrome) throw new Error("Chrome not found; set CHROME_PATH");

const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml" };
const server = http.createServer(async (request, response) => {
  const url = new URL(request.url, "http://127.0.0.1");
  if (url.pathname === "/__stub.js") { response.writeHead(200, { "content-type": types[".js"] }); response.end(stub); return; }
  const file = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
  try {
    let body = await readFile(path.join(dist, file));
    if (file === "index.html") body = String(body).replace("<head>", '<head>\n    <script src="/__stub.js"></script>');
    response.writeHead(200, { "content-type": types[path.extname(file)] || "application/octet-stream" });
    response.end(body);
  } catch { response.writeHead(404); response.end("not found"); }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const port = server.address().port;

async function shoot(theme) {
  const profile = await mkdtemp(path.join(os.tmpdir(), "agent-studio-theme-shot-"));
  const child = spawn(chrome, [
    "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check", "--no-proxy-server",
    "--disable-background-networking", "--user-data-dir=" + profile,
    "--window-size=1512,932", "--remote-debugging-port=0",
    `http://127.0.0.1:${port}/`,
  ], { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
  let wsUrl = "";
  let stderr = "";
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    try {
      const targets = await (await fetch(`http://127.0.0.1:${new URL(child.spawnargs.find((arg) => arg.startsWith("--remote-debugging-port=")) ? "" : "").search || ""}`)).json();
    } catch { /* placeholder */ }
    try {
      const version = await (await fetch("http://127.0.0.1:9222/json/version")).json();
      wsUrl = version.webSocketDebuggerUrl;
    } catch { /* not up yet */ }
    if (wsUrl) break;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  // Discover the actual debugging port from stderr ("DevTools listening on ws://...")
  const m = stderr.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/);
  const browserWs = m ? `http://127.0.0.1:${m[1]}` : null;
  let pageWs = "";
  if (browserWs) {
    const dl = Date.now() + 10000;
    while (Date.now() < dl) {
      try {
        const targets = await (await fetch(browserWs + "/json/list")).json();
        const page = targets.find((row) => row.type === "page" && row.url.startsWith("http://127.0.0.1"));
        if (page) { pageWs = page.webSocketDebuggerUrl; break; }
      } catch { /* retry */ }
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }
  if (!pageWs) { child.kill(); throw new Error("theme shot: no debuggable page (stderr: " + stderr.slice(-400) + ")"); }
  const socket = new WebSocket(pageWs);
  await once(socket, "open");
  let sequence = 0;
  const pending = new Map();
  socket.addEventListener("message", ({ data }) => {
    const message = JSON.parse(data);
    const row = pending.get(message.id);
    if (row) { pending.delete(message.id); if (message.error) row.reject(new Error(message.error.message)); else row.resolve(message.result); }
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++sequence;
    pending.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async (expression) => {
    const reply = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (reply.exceptionDetails) throw new Error(reply.exceptionDetails.text);
    return reply.result.value;
  };
  const dl2 = Date.now() + 10000;
  while (!(await evaluate("Boolean(document.querySelector('.home-view, .conversation-view'))"))) {
    if (Date.now() >= dl2) throw new Error("theme shot: page never rendered a view");
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  await evaluate(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}; document.body.offsetWidth; true`);
  await new Promise((resolve) => setTimeout(resolve, 450));
  const screenshot = await send("Page.captureScreenshot", { format: "png" });
  const target = path.join(outDir, `dsw-${theme}.png`);
  await writeFile(target, Buffer.from(screenshot.data, "base64"));
  socket.close();
  child.kill();
  await rm(profile, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  return target;
}

await mkdir(outDir, { recursive: true });
const light = await shoot("light");
const dark = await shoot("dark");
server.close();
console.log(JSON.stringify({ ok: true, light, dark }));
