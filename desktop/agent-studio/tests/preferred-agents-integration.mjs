// Opt-in: real local programs, synthetic prompts, no transcript or credential export.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";
import { cp, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { QODER_ARTIFACT } from "../runtime/agent-presets.mjs";

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const runtime = path.join(desktop, "runtime-dist");
const reports = path.join(desktop, "runtime/state/preferred-agents");
const data = path.join(reports, randomUUID());
await mkdir(data, { recursive: true });
await cp(path.join(desktop, "runtime/state/magpie-integration/agent-binaries/codex"), path.join(data, "agent-binaries/codex"), { recursive: true })
  .catch((error) => { if (error.code !== "ENOENT") throw error; });
// The owner chooses its own npm cache; reuse distributions, never login profiles.
await cp(path.join(desktop, "runtime/state/magpie-integration/npm-cache"), path.join(data, "npm-cache"), { recursive: true })
  .catch((error) => { if (error.code !== "ENOENT") throw error; });
if (process.env.AGENT_STUDIO_TEST_QODER_BINARY) {
  const cache = path.join(data, "agent-binaries/agent-studio-qoder", QODER_ARTIFACT.version);
  await mkdir(cache, { recursive: true });
  await cp(process.env.AGENT_STUDIO_TEST_QODER_BINARY, path.join(cache, "qoderclicn.exe"));
}
const child = spawn(path.join(runtime, "node.exe"), [path.join(runtime, "bridge.mjs")], {
  env: { ...process.env, LODY_DATA_DIR: data, npm_config_cache: path.join(desktop, "runtime/state/magpie-integration/npm-cache") },
  windowsHide: true, stdio: ["pipe", "pipe", "inherit"],
});
const exited = once(child, "exit");
const pending = new Map(); let nextId = 0;
createInterface({ input: child.stdout }).on("line", (line) => {
  const message = JSON.parse(line), handler = pending.get(message.id);
  if (!handler) return;
  pending.delete(message.id); clearTimeout(handler.timer);
  if (message.ok) handler.resolve(message.result); else handler.reject(new Error(message.error));
});
child.on("exit", () => { for (const handler of pending.values()) { clearTimeout(handler.timer); handler.reject(new Error("Bridge exited")); } pending.clear(); });
function request(action, payload) {
  return new Promise((resolve, reject) => {
    const id = nextId++, timer = setTimeout(() => { pending.delete(id); reject(new Error(`Timed out: ${action}`)); }, 330000);
    pending.set(id, { resolve, reject, timer });
    child.stdin.write(`${JSON.stringify({ id, action, payload })}\n`);
  });
}
async function answer(sessionId, turnId) {
  const deadline = Date.now() + 120000;
  while (Date.now() < deadline) {
    const page = await request("chatRead", { sessionId });
    const failure = page.turns.flatMap((turn) => turn.items || []).find((item) => item.type === "system_notice" && item.name === "chat_failed");
    if (failure) throw new Error(failure.meta?.message || failure.meta?.reason);
    const assistant = page.turns.find((turn) => turn.userTurnId === turnId && turn.role === "assistant");
    if (assistant?.finished || assistant?.endedAt) return { page, text: assistant.items.filter((item) => item.type === "text").map((item) => item.text).join("\n") };
    if (assistant?.items.some((item) => item.permissionRequest)) throw new Error("The synthetic no-tool prompt requested permission; no operation was approved");
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error("No terminal reply within 120 seconds");
}
const checks = [], agents = [], providers = new Map();
let crossAgent = { verified: false, reason: "No authenticated native receiving Agent" };
try {
  await request("start");
  const initial = await request("chatCatalog");
  assert.ok(initial.length && initial.every((config) => config.agentType === "codex"));
  const presets = await request("chatAgentPresets");
  assert.deepEqual(presets.map((preset) => preset.id), ["zcode", "deepseek", "codex", "qoder"]);
  for (const preset of presets) {
    console.log(JSON.stringify({ connecting: preset.id }));
    const connected = await request("chatConnectAgent", { preset: preset.id });
    providers.set(preset.id, connected);
    assert.equal((await request("chatConnectAgent", { preset: preset.id })).id, connected.id);
  }
  assert.equal((await request("chatCatalog")).length, 4);
  await assert.rejects(request("chatConnectAgent", { preset: "pi" }), /无效/);
  await assert.rejects(request("chatAddAgent", { name: "invalid", cliType: "custom", agentType: "test", customAcp: { command: "node", args: [7] } }));
  checks.push("a fresh engine seeds only Codex; exactly four requested presets connect idempotently and invalid commands are rejected");
  const projectPath = path.join(data, "project");
  await mkdir(projectPath, { recursive: true });
  const project = (await request("addProject", { path: projectPath })).find((project) => project.path.toLowerCase() === projectPath.toLowerCase());
  assert.ok(project);
  for (const preset of presets) {
    const config = providers.get(preset.id);
    let sessionId;
    try {
      console.log(JSON.stringify({ probing: preset.id }));
      const probe = await request("chatRefresh", { configId: config.id });
      const result = { agent: preset.id, available: !probe.error && !probe.authRequired && probe.models.length > 0,
        authRequired: probe.authRequired, models: probe.models.map((model) => ({ id: model.id, name: model.name })),
        modes: probe.modes, options: probe.controls?.options, error: probe.error };
      if (result.available) assert.ok(probe.models.every((model) => typeof model.id === "string" && model.id === model.modelId));
      if (["zcode", "qoder"].includes(preset.id) && result.available) {
        const current = probe.controls.options.find((option) => option.category === "model")?.currentValue;
        result.selectedModel = probe.models.find((model) => model.id === current)?.id || probe.models[0].id;
        sessionId = randomUUID(); const turnId = randomUUID();
        await request("chatSend", { sessionId, turnId, configId: config.id, projectId: project.id, model: result.selectedModel,
          text: "只回答 OK 两个字母，不使用任何工具，不修改文件。" });
        const reply = await answer(sessionId, turnId);
        assert.ok(reply.text.includes("OK"));
        result.replyVerified = true;
      }
      agents.push(result);
    } catch (error) {
      if (sessionId) await request("chatCancel", { sessionId }).catch(() => {});
      agents.push({ agent: preset.id, available: false, error: String(error) });
    }
    console.log(JSON.stringify({ agent: preset.id, available: agents.at(-1).available, models: agents.at(-1).models?.length, replyVerified: agents.at(-1).replyVerified, error: agents.at(-1).error }));
    await request("stop"); await request("start");
  }
  checks.push("native model and control catalogues come from the selected programs, with authentication or runtime errors retained");
  // The desktop imports only what Magpie actually has configured (2026-11-05:
  // the machine's Codex binding was switched back to a direct native login, so
  // the gateway serves the DSH binding only). The engine's default agent list
  // already filters unconfigured bindings at the bridge boundary.
  const gateway = await request("chatMagpie", {});
  assert.ok(gateway.providers.length >= 1 && gateway.providers.every((provider) => provider.agentType === "deepseek"));
  const sender = gateway.providers.find((provider) => provider.agentType === "deepseek");
  const receiver = agents.find((agent) => ["zcode", "qoder"].includes(agent.agent) && agent.replyVerified);
  if (receiver) {
    const sessionId = randomUUID(), turnId = randomUUID(), marker = `PREFERRED_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
    await request("chatSend", { sessionId, turnId, configId: sender.id, projectId: project.id, model: "auto/deepseek-v4.1-flash",
      modeId: "read-only", settings: { reasoning_effort: "low", plan_mode: true }, text: `记住 ${marker}，只回复 OK，不用工具。` });
    const source = await answer(sessionId, turnId);
    // The engine needs a beat to settle the finished gateway turn before the
    // handoff busy-check; without it the acceptance races the idle transition.
    await new Promise((resolve) => setTimeout(resolve, 4000));
    const settled = await request("chatRead", { sessionId });
    const handoffTurn = randomUUID(), target = providers.get(receiver.agent);
    console.error("HANDOFF-DEBUG target=" + JSON.stringify({ id: target.id, agent: receiver.agent, selectedModel: receiver.selectedModel, providers: [...providers.keys()] }));
    await request("chatHandoff", { sessionId, targetSessionId: randomUUID(), turnId: handoffTurn, configId: target.id,
      model: receiver.selectedModel, expectedLastTurnId: settled.turns.at(-1).id, context: `用户确认交接：测试标记 ${marker}。没有修改文件；等待下一条指令。` });
    await answer(sessionId, handoffTurn);
    const followup = randomUUID();
    await request("chatSend", { sessionId, turnId: followup, configId: target.id, projectId: project.id, model: receiver.selectedModel,
      text: "只回答交接中 PREFERRED_ 开头的测试标记，不使用工具。" });
    const reply = await answer(sessionId, followup);
    assert.ok(reply.text.includes(marker));
    assert.equal(reply.page.meta.configId, target.id);
    assert.equal(reply.page.meta.projectId, project.id);
    crossAgent = { verified: true, target: receiver.agent, retainedConversation: true, retainedProject: true, contextUsed: true };
    checks.push("a real Magpie gateway conversation hands off through the same owner to a custom native Agent and retains its reviewed context");
  }
  const generic = { name: "ACP extension fixture", cliType: "custom", agentType: "custom-acp", customAcp: { command: process.execPath, args: ["a path with spaces", "--acp"] }, env: {} };
  const added = await request("chatAddAgent", generic);
  assert.equal((await request("chatAddAgent", generic)).id, added.id);
  checks.push("an explicitly saved generic ACP extension stays structured and is not executed at registration");
  const report = { ok: true, checks, agents, gateway: { models: gateway.models, backends: gateway.providers.map((provider) => provider.agentType) }, crossAgent };
  await writeFile(path.join(reports, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify({ ok: report.ok, checks, crossAgent }));
} finally {
  await request("stop").catch(() => {});
  child.stdin.end(); await exited;
}
