// Screenshot a conversation with real markdown content (user bubble + assistant
// markdown: h3, code chip, code block, list) to compare against DSH reference.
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
const chrome = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml" };
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  if (url.pathname === "/__stub.js") { res.writeHead(200, { "content-type": types[".js"] }); res.end(stub); return; }
  const file = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
  try { let body = await readFile(path.join(dist, file));
    if (file === "index.html") body = String(body).replace("<head>", '<head>\n<script src="/__stub.js"></script>');
    res.writeHead(200, { "content-type": types[path.extname(file)] || "application/octet-stream" }); res.end(body);
  } catch { res.writeHead(404); res.end(); }
});
await new Promise(r => server.listen(0, "127.0.0.1", r));
const port = server.address().port;
const profile = await mkdtemp(path.join(os.tmpdir(), "conv-rich-"));
const child = spawn(chrome, ["--headless=new","--disable-gpu","--no-first-run","--no-proxy-server","--user-data-dir="+profile,"--window-size=1280,820","--remote-debugging-port=0",`http://127.0.0.1:${port}/`], { windowsHide: true, stdio: ["ignore","ignore","pipe"] });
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
await evaluate(`(() => {
  const msgs = document.querySelector('#messages');
  document.querySelector('#conversation-view').hidden = false;
  document.querySelector('#home-view').hidden = true;
  msgs.innerHTML = \`
  <div class="message user"><div class="markdown"><p>明天出片后我会按这个口径一遍再交付。</p></div><span class="message-time">11月5日 20:36<button class="copy-reply">复制</button></span></div>
  <div class="message assistant"><div class="markdown">
    <p>还有什么是<span class="mk-inline">资料库的信息</span>，直接说结论即可，不用占篇幅。</p>
    <p>规则已写进文档，并加了一个<b>配音前自动自查的脚本</b>，以后不靠记忆。</p>
    <h3>新增 2.2「不报出处」</h3>
    <p>原则一句话：观众要看的是<strong>发生了什么</strong>，出处留在 <code>refs.json</code>。</p>
    <pre class="md-code-block"><code>const marker = "SHARED_demo1234";
console.log("deliver:", marker);</code></pre>
    <p>拿今天稿子的真实句子对照：</p>
    <ul><li>今天这么写的（哪）</li><li>以后这么写（直接结论）</li></ul>
  </div></div>\`;
  return document.querySelectorAll('#messages .message').length;
})()`);
await mkdir(outDir, { recursive: true });
for (const theme of ["light", "dark"]) {
  await evaluate(`document.documentElement.dataset.theme='${theme}'; document.body.offsetWidth; true`);
  await new Promise(r => setTimeout(r, 600));
  const shot = await send("Page.captureScreenshot", { format: "png" });
  const shotData = shot?.result?.data; if (!shotData) { console.log("SHOT:", JSON.stringify(shot).slice(0,200)); process.exit(2); }
  await writeFile(path.join(outDir, `conv-rich-${theme}.png`), Buffer.from(shotData, "base64"));
  console.log(`saved conv-rich-${theme}.png`);
}
socket.close(); child.kill(); await rm(profile, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
server.close();
