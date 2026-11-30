// Serves the built desktop page with a stubbed Tauri bridge and runs it in
// headless Chrome. Evidence is the rendered DOM, not a source-string assertion.
import http from "node:http";
import { readFile, mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { once } from "node:events";
const scenario = process.env.AGENT_STUDIO_TEST_SCENARIO;
const fixture = { stability: './stability-fixtures.mjs', 'first-reply': './first-reply-fixtures.mjs', mentions: './mention-fixtures.mjs', 'automatic-agents': './automatic-agent-fixtures.mjs',
  'automatic-agents-cold': './automatic-agent-fixtures.mjs' }[scenario] || './fixtures.mjs';
const suite = await import(fixture);
const { stub, test } = scenario === 'automatic-agents-cold' ? suite.cold : suite;

const here = path.dirname(fileURLToPath(import.meta.url));
const dist = path.resolve(here, "../../dist");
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
  if (url.pathname === "/__test.js") { response.writeHead(200, { "content-type": types[".js"] }); response.end(test); return; }
  if (url.pathname === "/__rich-tests.js") { response.writeHead(200, { "content-type": types[".js"] }); response.end(await readFile(path.join(here, "rich-tests.js"))); return; }
  if (url.pathname === "/__collaboration-tests.js") { response.writeHead(200, { "content-type": types[".js"] }); response.end(await readFile(path.join(here, "collaboration-tests.js"))); return; }
  const file = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
  try {
    let body = await readFile(path.join(dist, file));
    if (file === "index.html") {
      body = String(body).replace("<head>", '<head>\n    <script src="/__stub.js"></script>\n    <script src="/__test.js"></script>');
    }
    response.writeHead(200, { "content-type": types[path.extname(file)] || "application/octet-stream" });
    response.end(body);
  } catch {
    response.writeHead(404); response.end("not found");
  }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const port = server.address().port;
const profile = await mkdtemp(path.join(os.tmpdir(), "agent-studio-ui-harness-"));

const child = spawn(chrome, [
  "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check", "--no-proxy-server", "--disable-background-networking",
  ...(process.env.AGENT_STUDIO_TEST_NO_SANDBOX === "1" ? ["--no-sandbox"] : []),
  "--user-data-dir=" + profile,
  "--window-size=" + (process.env.AGENT_STUDIO_TEST_VIEWPORT || "1536,1024"),
  ...(process.env.AGENT_STUDIO_TEST_SCREENSHOT ? ['--screenshot=' + path.resolve(process.env.AGENT_STUDIO_TEST_SCREENSHOT)] : []),
  // Edge 157+ detaches its headless child and no longer inherits redirected
  // stdout, so --dump-dom is unreadable; the result is polled over CDP instead.
  "--remote-debugging-port=0", `http://127.0.0.1:${port}/`,
], { windowsHide: true, timeout: 90000, stdio: ["ignore", "pipe", "pipe"] });
let stderr = "";
child.stderr.on("data", (chunk) => { stderr += chunk; });
const readPort = async () => {
  for (let index = 0; index < 120; index++) {
    try { return Number((await readFile(path.join(profile, "DevToolsActivePort"), "utf8")).split("\n")[0]); } catch { await new Promise((resolve) => setTimeout(resolve, 250)); }
  }
  throw new Error("Headless browser never exposed its DevTools port");
};
const cdpPort = await readPort();
let target = null;
for (let index = 0; index < 40 && !target; index++) {
  try {
    const targets = await (await fetch("http://127.0.0.1:" + cdpPort + "/json/list")).json();
    target = targets.find((row) => row.type === "page" && row.url.startsWith("http://127.0.0.1"));
  } catch { /* The endpoint can appear before the first page target. */ }
  if (!target) await new Promise((resolve) => setTimeout(resolve, 250));
}
if (!target) throw new Error("Headless browser exposed no page target");
const socket = new WebSocket(target.webSocketDebuggerUrl); await once(socket, "open");
let sequence = 0; const pending = new Map();
socket.addEventListener("message", ({ data }) => { const value = JSON.parse(data); const row = pending.get(value.id); if (row) { pending.delete(value.id); value.error ? row.reject(new Error(value.error.message)) : row.resolve(value.result); } });
const send = (method, params = {}) => new Promise((resolve, reject) => { const next = ++sequence, timer = setTimeout(() => { pending.delete(next); reject(new Error("CDP timeout " + method)); }, 15000); pending.set(next, { resolve, reject, timer }); socket.send(JSON.stringify({ id: next, method, params })); });
await send("Runtime.enable");
let raw = "";
const pageErrors = [];
socket.addEventListener("message", ({ data }) => {
  const value = JSON.parse(data);
  if (value.method === "Runtime.exceptionThrown") pageErrors.push(String(value.params.exceptionDetails.exception?.description || value.params.exceptionDetails.text).slice(0, 600));
  if (value.method === "Runtime.consoleAPICalled" && value.params.type === "error") pageErrors.push(value.params.args.map((row) => row.value ?? row.description).join(" ").slice(0, 600));
});
const deadline = Date.now() + 180000;
while (Date.now() < deadline) {
  const result = await send("Runtime.evaluate", { expression: "document.documentElement.dataset.uiTest || ''", returnByValue: true }).catch(() => null);
  raw = result?.result?.value || "";
  if (raw) break;
  await new Promise((resolve) => setTimeout(resolve, 500));
}
let code = 0;
// Edge 157+ detaches the headless browser from the launcher process, so the
// launcher may already be gone; close the browser over CDP and never wait on
// the launcher's exit for more than a grace period.
await send("Browser.close").catch(() => {});
const exited = new Promise((resolve) => { child.on("exit", resolve); child.once("exit", resolve); });
code = await Promise.race([exited.then(() => 0), new Promise((resolve) => setTimeout(() => resolve(0), 5000))]);
socket.close();
server.close();
if (path.dirname(path.resolve(profile)) !== path.resolve(os.tmpdir()) || !path.basename(profile).startsWith('agent-studio-ui-harness-')) throw new Error('Refusing to clean outside this run\'s browser fixture');
await rm(profile, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
if (!raw) {
  const probe = await fetch("http://127.0.0.1:" + cdpPort + "/json/list").then((row) => row.text()).catch((error) => "list-failed: " + error.message);
  console.error("TARGETS: " + String(probe).slice(0, 600));
  const state = await send("Runtime.evaluate", { expression: `JSON.stringify({
    collab: (document.querySelector('#collaboration-page')?.innerHTML || '').slice(0, 700),
    detail: (document.querySelector('#relay-detail')?.innerHTML || '').slice(0, 500),
    messages: (document.querySelector('#messages')?.textContent || '').slice(0, 200),
    settings: document.documentElement.className,
  })`, returnByValue: true }).catch((error) => ({ result: { value: 'state-eval-failed: ' + error.message } }));
  console.error("PAGE-STATE: " + String(state.result?.value).slice(0, 1400));
  console.error(stderr.slice(-1200));
  if (pageErrors.length) console.error("PAGE-ERRORS:\n" + pageErrors.slice(-6).join("\n---\n"));
  throw new Error(`Harness produced no result (chrome exit ${code})`);
}
const report = JSON.parse(raw);
const reportDirectory = path.resolve(here, "../../runtime/state/ui-harness");
await mkdir(reportDirectory, { recursive: true });
const reportName = { stability: 'stability-report.json', 'first-reply': 'first-reply-report.json', mentions: 'mentions-report.json', 'automatic-agents': 'automatic-agents-report.json',
  'automatic-agents-cold': 'automatic-agents-cold-report.json' }[scenario] || 'report.json';
await writeFile(path.join(reportDirectory, reportName), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report, null, 2));
if (!report.ok || report.errors.length > 0) process.exitCode = 1;
