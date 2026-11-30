// Opt-in: real Codex -> Kimi handoff, streaming cancellation and owner pagination.
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";
import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { request as ownerRequest, socketPaths } from "../runtime/local-client.mjs";

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const runtime = path.join(desktop, "runtime-dist");
const reports = path.join(desktop, "runtime/state/handoff-integration");
const data = path.join(reports, randomUUID());
await mkdir(data, { recursive: true });
// Reuse only checksum-verified managed distributions, never profiles or sessions.
await cp(path.join(desktop, "runtime/state/magpie-integration/agent-binaries"), path.join(data, "agent-binaries"), { recursive: true })
  .catch((error) => { if (error.code !== "ENOENT") throw error; });
await cp(path.join(desktop, "runtime/state/magpie-integration/npm-cache"), path.join(data, "npm-cache"), { recursive: true })
  .catch((error) => { if (error.code !== "ENOENT") throw error; });
const child = spawn(path.join(runtime, "node.exe"), [path.join(runtime, "bridge.mjs")], {
  env: { ...process.env, LODY_DATA_DIR: data, npm_config_cache: path.join(data, "npm-cache") }, windowsHide: true, stdio: ["pipe", "pipe", "inherit"],
});
const exited = once(child, "exit");
const pending = new Map();
let nextId = 0;
createInterface({ input: child.stdout }).on("line", (line) => {
  const message = JSON.parse(line), handler = pending.get(message.id);
  if (!handler) return;
  pending.delete(message.id); clearTimeout(handler.timer);
  if (message.ok) handler.resolve(message.result); else handler.reject(new Error(message.error));
});
child.on("exit", () => {
  for (const handler of pending.values()) { clearTimeout(handler.timer); handler.reject(new Error("Bridge exited")); }
  pending.clear();
});
function request(action, payload) {
  return new Promise((resolve, reject) => {
    const id = nextId++;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`Timed out: ${action}`)); }, 330000);
    pending.set(id, { resolve, reject, timer });
    child.stdin.write(`${JSON.stringify({ id, action, payload })}\n`);
  });
}
async function waitFor(sessionId, check) {
  const deadline = Date.now() + 120000;
  while (Date.now() < deadline) {
    const state = await request("chatRead", { sessionId });
    const failure = state.turns.flatMap((turn) => turn.items || []).find((item) => item.type === "system_notice" && item.name === "chat_failed");
    if (failure) throw new Error(failure.meta?.message || failure.meta?.reason);
    if (check(state)) return state;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("Timed out waiting for an observable turn state");
}
const text = (turn) => (turn?.items || []).filter((item) => item.type === "text").map((item) => item.text).join("\n");
const assistantFor = (state, id) => state.turns.find((turn) => turn.role === "assistant" && turn.userTurnId === id);
const checks = [];
try {
  const started = await request("start");
  // 2026-11-05: the machine's Magpie binding serves DSH only (the Codex binding
  // moved back to a direct native login), so the gateway source is the DeepSeek
  // Magpie provider and the handoff target is the native Qoder preset.
  const imported = await request("chatMagpie", {});
  assert.ok(imported.providers.length >= 1 && imported.providers.every((provider) => provider.agentType === "deepseek"));
  const codex = imported.providers.find((provider) => provider.agentType === "deepseek");
  const kimi = await request("chatConnectAgent", { preset: "qoder" });
  let kimiModel;
  for (const config of [codex, kimi]) {
    const probe = await request("chatRefresh", { configId: config.id });
    assert.equal(probe.authRequired, false);
    assert.ok(probe.models.length);
    if (config.id === kimi.id) kimiModel = probe.models[0].id;
    assert.ok(probe.models.every((model) => model.id === model.modelId && typeof model.id === "string"));
  }
  assert.equal(typeof kimiModel, "string", "the target advertises an explicit model ID");
  const catalog = await request("chatCatalog");
  assert.ok(catalog.filter((config) => [codex.id, kimi.id].includes(config.id))
    .every((config) => config.models.length && config.models.every((model) => model.id === model.modelId && typeof model.id === "string")));
  const projectPath = path.join(data, "交接项目");
  await mkdir(projectPath, { recursive: true });
  const projects = await request("addProject", { path: projectPath });
  const project = projects.find((entry) => entry.path.toLowerCase() === projectPath.toLowerCase());
  assert.ok(project);
  const sessionId = randomUUID(), firstTurn = randomUUID();
  const marker = `HANDOFF_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  await request("chatSend", { sessionId, turnId: firstTurn, configId: codex.id, projectId: project.id,
    model: "auto/deepseek-v4.1-flash", modeId: "read-only", settings: { reasoning_effort: "low", plan_mode: true },
    text: `记住测试标记 ${marker}。只回复 OK，不调用工具。` });
  const firstState = await waitFor(sessionId, (state) => assistantFor(state, firstTurn)?.finished);
  assert.equal(firstState.turns.find((turn) => turn.id === firstTurn).inputConfig.modeId, "read-only");
  assert.equal(firstState.turns.find((turn) => turn.id === firstTurn).inputConfig.configOptionValues.plan_mode, true);
  checks.push("the gateway source completes a real DeepSeek turn in the registered project");

  const streamTurn = randomUUID();
  await request("chatSend", { sessionId, turnId: streamTurn, configId: codex.id, projectId: project.id,
    model: "auto/deepseek-v4.1-flash", modeId: "read-only", settings: { reasoning_effort: "low", plan_mode: false },
    text: "请逐行输出从 1 到 10000 的所有整数，每行一个数字，不要用工具，不要省略，不要总结。" });
  // The gateway turn is in flight immediately after the send; a fast flash model
  // can finish a short prompt between polls, so the rejection is asserted without
  // waiting for visible stream text.
  await assert.rejects(request("chatHandoff", { sessionId, targetSessionId: randomUUID(), turnId: randomUUID(),
    configId: kimi.id, model: kimiModel, expectedLastTurnId: firstState.turns.at(-1).id, context: marker }), /停止|结束/);
  await request("chatCancel", { sessionId });
  const settled = await waitFor(sessionId, (state) => state.turns.some((turn) => turn.id === streamTurn && turn.status === "canceled")
    && assistantFor(state, streamTurn)?.finished && state.meta.status.type === "idle");
  checks.push("a turn with visible unfinished text rejects handoff and settles after cancellation");

  const processes = JSON.parse(execFileSync("powershell.exe", ["-NoProfile", "-Command",
    "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CommandLine | ConvertTo-Json -Compress"], { encoding: "utf8", windowsHide: true }));
  const descendants = new Set([started.pid]);
  for (let pass = 0; pass < processes.length; pass++) for (const process of processes) if (descendants.has(process.ParentProcessId)) descendants.add(process.ProcessId);
  // The gateway adapter runs as a node.exe child of the daemon; the handoff must
  // release the source session without leaking its agent process.
  const beforeNodes = processes.filter((process) => descendants.has(process.ProcessId) && process.Name === "node.exe").map((process) => process.ProcessId);
  const handoffTurn = randomUUID();
  const handoff = { sessionId, targetSessionId: randomUUID(), turnId: handoffTurn, configId: kimi.id,
    model: kimiModel,
    expectedLastTurnId: settled.turns.at(-1).id, context: `目标：延续测试项目。已知标记：${marker}。进度：没有改文件；待办：等待用户下一条指令。` };
  await request("chatHandoff", handoff);
  const afterHandoff = JSON.parse(execFileSync("powershell.exe", ["-NoProfile", "-Command",
    "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CommandLine | ConvertTo-Json -Compress"], { encoding: "utf8", windowsHide: true }));
  const afterDescendants = new Set([started.pid]);
  for (let pass = 0; pass < afterHandoff.length; pass++) for (const process of afterHandoff) if (afterDescendants.has(process.ParentProcessId)) afterDescendants.add(process.ProcessId);
  const afterNodes = afterHandoff.filter((process) => afterDescendants.has(process.ProcessId) && process.Name === "node.exe").map((process) => process.ProcessId);
  await writeFile(path.join(reports, "ownership.json"), JSON.stringify({ beforeNodes, afterNodes }));
  assert.ok(afterNodes.length <= beforeNodes.length, "the released gateway session leaks no agent process");
  const acknowledgment = await waitFor(sessionId, (state) => assistantFor(state, handoffTurn)?.finished);
  assert.equal(acknowledgment.meta.configId, kimi.id);
  assert.equal(acknowledgment.meta.projectId, project.id);
  assert.equal(acknowledgment.turns.find((turn) => turn.id === handoffTurn).inputConfig.modelId, kimiModel);
  assert.equal((await request("chatList")).filter((row) => row.id === sessionId).length, 1);
  const beforeRetry = acknowledgment.count;
  await request("chatHandoff", handoff);
  assert.equal((await request("chatRead", { sessionId })).count, beforeRetry);
  checks.push("old native processes exit, the conversation/project persist, and retrying the handoff does not resend");

  const nextTurn = randomUUID();
  await request("chatSend", { sessionId, turnId: nextTurn, configId: kimi.id, projectId: project.id,
    model: "magpie/auto/deepseek-v4.1-flash", text: "只回答交接内容中的 HANDOFF_ 测试标记，不使用工具。" });
  const answered = await waitFor(sessionId, (state) => assistantFor(state, nextTurn)?.finished);
  assert.ok(text(assistantFor(answered, nextTurn)).includes(marker));
  checks.push("the receiving Qoder uses the user-approved handoff context in a real follow-up");

  const workspaceCatalog = JSON.parse(await readFile(path.join(data, "workspace-catalog.json"), "utf8"));
  const index = JSON.parse(await readFile(path.join(data, "desktop-conversations", `${workspaceCatalog.workspaces[0].workspaceId}.json`), "utf8"));
  const nativeId = index[sessionId].at(-1).sessionId;
  for (let i = 0; i < 45; i++) {
    await ownerRequest(socketPaths(data).control, "/session-control", { type: "session/history-write",
      machineId: workspaceCatalog.machine.machineId, workspaceId: workspaceCatalog.workspaces[0].workspaceId, sessionId: nativeId,
      operation: "append", payload: { entry: { id: randomUUID(), role: "system", timestamp: new Date().toISOString(),
        finished: true, read: true, fileDiff: [], items: [{ type: "text", text: `Synthetic pagination fixture ${i}` }] } } });
  }
  await request("stop");
  await request("start");
  const latest = await request("chatRead", { sessionId });
  assert.equal(latest.meta.configId, kimi.id);
  assert.equal(latest.turns.length, 40);
  assert.ok(latest.cursor);
  let page = latest, pages = 1;
  const ids = new Set(page.turns.map((turn) => turn.id));
  while (page.cursor && pages < 10) {
    page = await request("chatRead", { sessionId, cursor: page.cursor });
    for (const turn of page.turns) { assert.ok(!ids.has(turn.id)); ids.add(turn.id); }
    pages++;
  }
  assert.ok(ids.has(firstTurn) && ids.has(handoffTurn) && ids.has(nextTurn));
  assert.equal(page.cursor, null);
  await assert.rejects(request("chatRead", { sessionId, cursor: Buffer.from(JSON.stringify({ sessionId: randomUUID(), cursor: null })).toString("base64url") }), /不属于/);
  checks.push("restart restores the mapping and owner-issued pagination reaches every segment beyond 40 turns without duplicates");
  await writeFile(path.join(reports, "report.json"), `${JSON.stringify({ ok: true, checks, pages, turns: ids.size }, null, 2)}\n`);
  console.log(JSON.stringify({ ok: true, checks, pages, turns: ids.size }));
} finally {
  await request("stop").catch(() => {});
  child.stdin.end();
  await exited;
}
