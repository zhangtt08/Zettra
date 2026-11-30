// Single-purpose: screenshot the home view of the built page at 1280x820 in
// both themes, with no test flow running (unlike run.mjs).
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
const outDir = path.resolve(process.env.AGENT_STUDIO_SHOT_DIR || here, "../../runtime/state/ui-harness");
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

const chromeCandidates = [
  process.env.CHROME_PATH,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
].filter(Boolean);
const chrome = chromeCandidates.find((candidate) => existsSync(candidate));
if (!chrome) throw new Error("Chrome not found; set CHROME_PATH");

async function shoot(theme, out) {
  const profile = await mkdtemp(path.join(os.tmpdir(), "agent-studio-home-shot-"));
  const child = spawn(chrome, [
    "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check", "--no-proxy-server",
    "--disable-background-networking", "--user-data-dir=" + profile,
    "--window-size=1280,820", "--remote-debugging-port=0",
    `http://127.0.0.1:${port}/`,
  ], { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
  let stderr = "";
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  const m = await new Promise((resolve) => {
    const deadline = Date.now() + 15000;
    const timer = setInterval(() => {
      const match = stderr.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/);
      if (match) { clearInterval(timer); resolve(match[1]); }
      else if (Date.now() > deadline) { clearInterval(timer); resolve(null); }
    }, 150);
  });
  if (!m) { child.kill(); throw new Error("no devtools port"); }
  let pageWs = "";
  const dl = Date.now() + 10000;
  while (Date.now() < dl) {
    try {
      const targets = await (await fetch(`http://127.0.0.1:${m}/json/list`)).json();
      const page = targets.find((row) => row.type === "page" && row.url.startsWith("http://127.0.0.1"));
      if (page) { pageWs = page.webSocketDebuggerUrl; break; }
    } catch { /* retry */ }
    await new Promise((resolve) => setTimeout(resolve, 200));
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
    const id = ++seq;
    pending.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async (expression) => {
    const reply = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (reply.exceptionDetails) throw new Error(reply.exceptionDetails.text);
    return reply.result.value;
  };
  const dl2 = Date.now() + 10000;
  while (!(await evaluate("Boolean(document.querySelector('.home-view'))"))) {
    if (Date.now() >= dl2) throw new Error("home view never rendered");
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  await evaluate(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}; document.body.offsetWidth; true`);
  await new Promise((resolve) => setTimeout(resolve, 700));
  const applied = await evaluate(`document.documentElement.dataset.theme + '/' + getComputedStyle(document.body).backgroundColor`);
  if (!applied.includes(theme + '/')) throw new Error('theme did not apply: ' + applied);
  const shot = await send("Page.captureScreenshot", { format: "png" });
  await writeFile(out, Buffer.from(shot.data, "base64"));
  socket.close();
  child.kill();
  await rm(profile, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  return out;
}

await mkdir(outDir, { recursive: true });
const results = {};
for (const theme of ["light", "dark"]) {
  results[theme] = await shoot(theme, path.join(outDir, `home-${theme}.png`));
}
server.close();
console.log(JSON.stringify({ ok: true, ...results }));
process.exit(0);
