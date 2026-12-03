// Synthetic chat integration: full send/reply/restart/context pipeline through
// the real bridge and engine with a deterministic local ACP fixture, because
// the machine's Codex account quota cannot gate the release. Prompts are
// synthetic; no transcript is exported.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { once } from "node:events";
import { mkdir, mkdtemp, writeFile, rename } from "node:fs/promises";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import path from "node:path";
import assert from "node:assert/strict";
const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const root = process.env.ZETTRA_VERIFICATION_RUNTIME || path.join(desktop, "runtime-dist");
const data = await mkdtemp(path.join(os.tmpdir(), "zettra-synthetic-chat-"));
const native = path.join(data, "native-fixture");
const nativeConfig = path.join(native, ".codex/config.toml");
await mkdir(path.dirname(nativeConfig), { recursive: true });
await writeFile(nativeConfig, "native/synthetic");
const child = spawn(path.join(root, "node.exe"), [path.join(root, "bridge.mjs")], { env: { ...process.env, LODY_DATA_DIR: data, AGENT_STUDIO_NATIVE_HOME: native }, windowsHide: true, stdio: ["pipe", "pipe", "inherit"] });
const exited = once(child, "exit");
const pending = new Map(); let id = 0;
createInterface({ input: child.stdout }).on("line", (line) => {
  let value;
  try { value = JSON.parse(line); } catch { console.error("Non-protocol bridge output"); return; }
  const handler = pending.get(value.id); if (!handler) return;
  pending.delete(value.id); clearTimeout(handler.timer);
  if (value.ok) handler.resolve(value.result); else handler.reject(new Error(value.error));
});
function request(action, payload) { return new Promise((resolve, reject) => { const requestId = id++; const timer = setTimeout(() => { pending.delete(requestId); reject(new Error(`Timed out: ${action}`)); }, 330000); pending.set(requestId, { resolve, reject, timer }); child.stdin.write(`${JSON.stringify({ id: requestId, action, payload })}\n`); }); }
const pause = () => new Promise((resolve) => setTimeout(resolve, 500));
async function answer(sessionId, turnId) {
  const deadline = Date.now() + 240000;
  let last;
  while (Date.now() < deadline) {
    last = await request("chatRead", { sessionId });
    const assistant = last.turns.find((turn) => turn.role === "assistant" && turn.userTurnId === turnId);
    const failure = last.turns.flatMap((turn) => turn.items || []).find((item) => item.type === "system_notice" && item.name === "chat_failed");
    if (failure) throw new Error(`Native turn failed: ${JSON.stringify(failure)}`);
    if (assistant?.finished || assistant?.endedAt) return assistant.items.filter((item) => item.type === "text").map((item) => item.text).join("\n");
    await pause();
  }
  throw new Error(`Assistant did not complete; status=${JSON.stringify(last?.meta?.status)}`);
}
const checks = [];
try {
  await request("start");
  console.log("engine ready");
  // Deterministic synthetic agent that echoes the marker back — validates the
  // same chat pipeline (send, dispatch, history write, restart restore) the
  // real Codex acceptance exercises, without needing model credits.
  const fixture = path.join(data, "fixture");
  await mkdir(fixture, { recursive: true });
  const echoAgent = path.join(fixture, "echo-acp.mjs");
  await writeFile(echoAgent, `import{createInterface}from'node:readline';import{randomUUID}from'node:crypto';import{readFile}from'node:fs/promises';import path from'node:path';
const output=v=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',...v})+'\\n');
createInterface({input:process.stdin}).on('line',line=>{void(async()=>{
const{id,method,params}=JSON.parse(line);if(!method)return;
if(method==='initialize')output({id,result:{protocolVersion:params.protocolVersion,agentCapabilities:{loadSession:false},agentInfo:{name:'synthetic-echo',version:'1'},authMethods:[]}});
else if(method==='session/new'){const model=await readFile(path.join(process.env.CODEX_HOME,'config.toml'),'utf8');if(model==='fixture/signed-out'){output({id,error:{code:-32000,message:'Authentication required'}});return;}output({id,result:{sessionId:randomUUID(),models:{currentModelId:model,availableModels:[{modelId:model,name:'Synthetic echo'}]},modes:{currentModeId:'default',availableModes:[{id:'default',name:'Default'}]}}});}
else if(method==='session/set_model')output({id,result:{}});
else if(method==='session/prompt'){
const text=params.prompt.filter(r=>r.type==='text').map(r=>r.text).join('\\n');
const m=text.match(/STUDIO_[0-9a-f]{12}/);
output({method:'session/update',params:{sessionId:params.sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:m?'MARKER '+m[0]:'NO MARKER'}}}});
output({id,result:{stopReason:'end_turn'}});}
else output({id,result:{}});
})().catch(e=>{console.error(e);process.exit(1);});});
`);
  const config = await request("chatAddAgent", { name: "Synthetic echo", agentType: "codex", cliType: "custom", customAcp: { command: path.join(root, "node.exe"), args: [echoAgent] } });
  const probe = await request("chatRefresh", { configId: config.id });
  assert.deepEqual(probe.models.map((model) => model.id), ["native/synthetic"]);
  await writeFile(nativeConfig + ".logout", "fixture/signed-out");
  await rename(nativeConfig + ".logout", nativeConfig);
  const loggedOut = await request("chatRefresh", { configId: config.id, force: true });
  assert.equal(loggedOut.authRequired, true);
  assert.deepEqual(loggedOut.models, []);
  checks.push("the production bridge preserves the typed ACP authentication result and hides cached models");
  await writeFile(nativeConfig + ".login", "native/new-catalog");
  await rename(nativeConfig + ".login", nativeConfig);
  const refreshed = await request("chatRefresh", { configId: config.id, force: true });
  assert.equal(refreshed.authRequired, false);
  assert.deepEqual(refreshed.models.map((model) => model.id), ["native/new-catalog"]);
  assert.deepEqual((await request("chatCatalog")).find((row) => row.id === config.id).models.map((model) => model.id), ["native/new-catalog"]);
  checks.push("probe follows an atomically replaced native settings file and persists the replacement model");
  const project = path.join(data, "项目"); await mkdir(project, { recursive: true });
  const marker = `STUDIO_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  await writeFile(path.join(project, "project-marker.txt"), marker);
  const projects = await request("addProject", { path: project });
  const registered = projects.find((entry) => entry.path.toLowerCase() === project.toLowerCase());
  assert.ok(registered?.id);
  const sessionId = randomUUID(), turnId = randomUUID();
  const firstInput = { sessionId, turnId, configId: config.id, projectId: registered.id, model: "native/new-catalog", text: "只回答标记 " + marker + "。不要修改文件。" };
  const legacyPrefix = '【产出规范】所有文件产出必须放在 C:\\AgentWorkspace：交付物写入 deliverables\\日期-任务名\\，临时文件放 inbox\\，项目源码放 projects\\项目名\\；动手前先读 C:\\AgentWorkspace\\AGENTS.md 与 README.md 并遵循其规范；不要写桌面、下载或 Documents 根目录。\n\n';
  await request("chatSend", { ...firstInput, text: legacyPrefix + firstInput.text });
  console.log("turn accepted");
  const first = await answer(sessionId, turnId);
  assert.ok(first.includes(marker));
  checks.push("real model-pipeline reply through the selected project conversation");
  await request("stop");
  await request("start");
  assert.ok((await request("chatList")).some((session) => session.id === sessionId));
  const restored = await request("chatRead", { sessionId });
  assert.ok(restored.turns.some((turn) => turn.id === turnId));
  checks.push("authoritative session and history survive an engine restart");
  assert.deepEqual(await request("chatSend", firstInput), { alreadyAccepted: true });
  await assert.rejects(request("chatSend", { ...firstInput, text: "a changed input" }), /不同内容/);
  checks.push("a retry recognizes its exact legacy input without injecting the retired path in new messages");
  const followupId = randomUUID();
  const followupText = "不要再读文件，只根据上一轮对话回答刚才那个标记 " + marker + "。";
  await request("chatSend", { sessionId, turnId: followupId, configId: config.id, projectId: registered.id, model: "native/new-catalog", text: followupText });
  const followup = await answer(sessionId, followupId);
  assert.ok(followup.includes(marker));
  assert.deepEqual((await request("chatRead", { sessionId })).turns.find((turn) => turn.id === followupId).items, [{ type: "text", text: followupText }]);
  checks.push("the same conversation retains context after restart");
  await writeFile(path.join(data, "report.json"), `${JSON.stringify({ ok: true, syntheticOnly: true, realModelCalls: false, limits: ["The fixture exercises the production chat pipeline without using a provider account."], checks }, null, 2)}\n`);
  console.log(JSON.stringify({ ok: true, checks }));
} finally {
  await request("stop").catch((error) => console.error(error.message));
  child.stdin.end();
  await exited;
  for (const value of pending.values()) clearTimeout(value.timer);
}
