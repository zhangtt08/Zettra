// Native Magpie provider-manager acceptance: isolated WebView2 smoke build +
// isolated portable Magpie gateway; providers CRUD through the owner API.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { copyFile, mkdtemp, mkdir, writeFile, readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
const desktop = path.dirname(fileURLToPath(import.meta.url));
const [exe, magpieExe, parent] = process.argv.slice(2);
assert.ok([exe, magpieExe, parent].every((v) => v && path.isAbsolute(v)), "Usage: node zettra-magpie-native.mjs <smoke-exe> <magpie-exe> <fixture-parent>");
const hash = async (file) => createHash("sha256").update(await readFile(file)).digest("hex");
const fixtures = await mkdtemp(path.join(parent, "zettra-native-magpie-"));
const portable = path.join(fixtures, "magpie"), home = path.join(fixtures, "home");
const binary = path.join(portable, "magpie-windows-amd64.exe");
await mkdir(portable, { recursive: true }); await mkdir(path.join(home, "AppData", "Roaming"), { recursive: true });
await copyFile(magpieExe, binary); await writeFile(path.join(portable, ".portable"), "", { flag: "wx" });
const executableSha256 = await hash(exe), magpieSha256 = await hash(binary);
assert.equal(magpieSha256, "e24c47c6fa5520aa085cb9756cb18c2c53bb0fabdf8623cab16b8cd221b70950");
const reserve = [];
for (let index = 0; index < 2; index++) { const server = createServer(() => {}); await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve)); reserve.push(server); }
const [gatewayPort, magpiePort] = reserve.map((server) => server.address().port);
await Promise.all(reserve.map((server) => new Promise((resolve) => server.close(resolve))));
const mock = await (async () => { const server = createServer((req, res) => { res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify({ object: "list", data: [{ id: "zettra-provider-fixture", object: "model", created: 0, owned_by: "synthetic" }] })); }); await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve)); return server; })();
const providerUrl = "http://127.0.0.1:" + mock.address().port + "/v1";
const gateway = "http://127.0.0.1:" + gatewayPort;
const env = { ...process.env, HOME: home, USERPROFILE: home, APPDATA: path.join(home, "AppData/Roaming"), LOCALAPPDATA: path.join(home, "AppData/Local"), XDG_CONFIG_HOME: path.join(home, ".config"), XDG_DATA_HOME: path.join(home, ".local/share"), MAGPIE_ADDR: "127.0.0.1:" + gatewayPort };
function open(program, args, environment) { const child = spawn(program, args, { env: environment, cwd: path.dirname(program), windowsHide: true, stdio: ["pipe", "ignore", "ignore"] }); child.stdin.on("error", () => {}); return { child, exited: once(child, "exit") }; }
const until = async (call, label, limit = 45000) => { for (const end = Date.now() + limit; Date.now() < end; await delay(250)) { try { const value = await call(); if (value) return value; } catch {} } throw Error("Timeout " + label); };
const getJson = async (url) => { const res = await fetch(url, { signal: AbortSignal.timeout(2000) }); return res.ok ? res.json() : undefined; };
const page = async (port, match) => until(async () => { const list = await getJson("http://127.0.0.1:" + port + "/json/list"); return list?.find((row) => row.type === "page" && match(row.url)); }, "owned WebView target " + port);
const openCdp = async (target) => { assert.match(target.webSocketDebuggerUrl, /^ws:\/\/127\.0\.0\.1:/); const socket = new WebSocket(target.webSocketDebuggerUrl); await once(socket, "open"); let sequence = 0; const pending = new Map(); socket.addEventListener("message", ({ data }) => { const value = JSON.parse(data); const row = pending.get(value.id); if (row) { pending.delete(value.id); clearTimeout(row.timer); value.error ? row.reject(new Error(value.error.message)) : row.resolve(value.result); } }); const send = (method, params = {}) => new Promise((resolve, reject) => { const next = ++sequence, timer = setTimeout(() => { pending.delete(next); reject(new Error("CDP timeout " + method)); }, 8000); pending.set(next, { resolve, reject, timer }); socket.send(JSON.stringify({ id: next, method, params })); }); const evaluate = async (expression) => { const result = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }); if (result.exceptionDetails) throw Error(result.exceptionDetails.text); return result.result.value; }; return { socket, send, evaluate }; };
let magpie = null, zettra = null, appView = null, magpieView = null;
const checks = [];
try {
  magpie = open(binary, ["tray"], { ...env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-port=" + magpiePort + " --remote-debugging-address=127.0.0.1" });
  const hello = await until(() => getJson(gateway + "/api/hello"), "isolated Magpie gateway");
  assert.equal(hello.name, "magpie"); assert.equal(hello.version, "0.1.1297");
  assert.equal((await fetch(gateway + "/api/providers")).status, 404);
  // Use the smoke build's dedicated profile identifier and baked CDP port.
  const zcdp = Number(process.env.ZETTRA_SMOKE_CDP_PORT ?? 18889);
  assert.ok(Number.isInteger(zcdp) && zcdp >= 1024 && zcdp <= 65535);
  assert.equal(await getJson("http://127.0.0.1:" + zcdp + "/json/list").catch(() => null), null, "Zettra smoke CDP port is occupied");
  zettra = open(exe, ["--verification-stdio"], {
    ...process.env, AGENT_STUDIO_SMOKE_PHASE: "inspect",
    AGENT_STUDIO_SMOKE_REPORT: path.join(fixtures, "zettra-exit.json"),
  });
  appView = await openCdp(await page(zcdp, (url) => url.startsWith("http://tauri.localhost/")));
  await until(() => appView.evaluate("Boolean(window.__TAURI__?.core)"), "Zettra IPC");
  const invoke = (url) => appView.evaluate("window.__TAURI__.core.invoke('desktop_action',{action:'openMagpieProviders',payload:{gateway:" + JSON.stringify(url) + "}}).then(()=>({ok:true}),e=>({ok:false,error:String(e)}))");
  assert.match((await invoke("https://example.invalid")).error, /本机/);
  assert.match((await invoke(providerUrl.replace(/\/v1$/, ""))).error, /版本/);
  checks.push("native Zettra IPC rejects a remote address and an unrelated local listener");
  const action = await invoke(gateway); assert.equal(action.ok, true, JSON.stringify(action));
  const owned = await page(magpiePort, (url) => new URL(url).searchParams.get("view") === "providers");
  magpieView = await openCdp(owned);
  assert.equal(magpie.child.exitCode, null); assert.equal((await getJson(gateway + "/api/hello")).name, "magpie");
  checks.push("actual Windows Magpie GUI opened on Providers in the original owner and the local inference port stayed healthy");
  const providerId = "zettra-native-fixture";
  const result = await magpieView.evaluate("(async()=>{const id=" + JSON.stringify(providerId) + ",chat=" + JSON.stringify(providerUrl) + ",post=(action,data)=>fetch('/api/provider/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)}),provider=async()=>{const r=await fetch('/api/providers');if(!r.ok)throw Error('list '+r.status);return (await r.json()).providers.find(p=>p.id===id)},saved=await post('save',{id,name:'Synthetic Original',chat,key:'synthetic-test-only',new:true}),created=await provider(),edit=await post('save',{id,from:id,name:'Synthetic Updated',chat}),updated=await provider(),deleted=await post('delete',{id}),absent=!(await provider());return {save:saved.status,edit:edit.status,deleted:deleted.status,created:created?.name,updated:updated?.name,absent}})()");
  assert.deepEqual(result, { save: 200, edit: 200, deleted: 200, created: "Synthetic Original", updated: "Synthetic Updated", absent: true });
  checks.push("the isolated owner API adds, edits and deletes a provider using a local synthetic endpoint and no real credentials");
  const report = { ok: true, checks, fixtures, executableSha256, magpieSha256, magpieVersion: hello.version };
  await writeFile(path.join(fixtures, "verification.json"), JSON.stringify(report, null, 2)); console.log(JSON.stringify(report));
} catch (error) { process.exitCode = 1; console.error("MAGPIE-FAIL: " + String(error.message || error).slice(0, 300)); } finally {
  try { if (magpieView) { await magpieView.evaluate("window.close(); true").catch(() => {}); } } catch {}
  try { if (appView) { await appView.evaluate("window.close(); true").catch(() => {}); } } catch {}
  try { zettra.child.stdin.end("agent-studio:exit\n"); if (await Promise.race([zettra.exited.then(() => false), delay(10000, true)])) { zettra.child.kill(); await zettra.exited; } } catch {}
  try { if (magpie?.child.exitCode === null) { magpie.child.kill(); await magpie.exited; } } catch {}
}
