// Opt-in real gateway acceptance. Only synthetic prompts; reports omit transcripts.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const runtime = path.join(desktop, "runtime-dist");
const data = path.join(desktop, "runtime/state/magpie-integration");
await mkdir(data, { recursive: true });
const child = spawn(path.join(runtime, "node.exe"), [path.join(runtime, "bridge.mjs")], {
  env: { ...process.env, LODY_DATA_DIR: data }, windowsHide: true, stdio: ["pipe", "pipe", "inherit"],
});
const exited = once(child, "exit");
const pending = new Map();
let nextId = 0;
createInterface({ input: child.stdout }).on("line", (line) => {
  const message = JSON.parse(line);
  const handler = pending.get(message.id);
  if (!handler) return;
  pending.delete(message.id);
  clearTimeout(handler.timer);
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
const pause = () => new Promise((resolve) => setTimeout(resolve, 250));
async function answer(sessionId, turnId) {
  const deadline = Date.now() + 90000;
  let sawStreaming = false;
  while (Date.now() < deadline) {
    const read = await request("chatRead", { sessionId });
    const failure = read.turns.flatMap((turn) => turn.items || []).find((item) => item.type === "system_notice" && item.name === "chat_failed");
    if (failure) throw new Error(failure.meta?.message || failure.meta?.reason || "Agent failed");
    const assistant = read.turns.find((turn) => turn.role === "assistant" && turn.userTurnId === turnId);
    if (assistant && !assistant.finished && assistant.items.some((item) => item.type === "text" && item.text)) sawStreaming = true;
    if (assistant?.finished) {
      assert.ok(assistant.items.some((item) => item.type === "text" && item.text.includes("OK")), "synthetic reply must contain OK");
      return { model: assistant.modelInfo?.modelId, sawStreaming };
    }
    await pause();
  }
  await request("chatCancel", { sessionId }).catch(() => {});
  throw new Error("Agent did not produce a terminal reply within 90 seconds");
}

const results = [];
const agents = process.argv.slice(2);

let imported;
try {
  await request("start");
  imported = await request("chatMagpie", { gateway: "http://127.0.0.1:3425", ...(agents.length ? { agents } : {}) });
  if (agents.length) assert.equal(imported.providers.length, agents.length);
  for (const provider of imported.providers) {
    let sessionId;
    let probe;
    const settings = provider.agentType === "codex" ? { reasoning_effort: "low" } : undefined;
    try {
      console.log(JSON.stringify({ probing: provider.agentType }));
      probe = await request("chatRefresh", { configId: provider.id });
      if (probe.error || probe.authRequired || !probe.models.length) throw new Error(probe.error || "Agent is not authenticated or exposes no models");
      assert.ok(probe.models.every((model) => model.id === model.modelId && typeof model.id === "string"), "the desktop model ID contract must match ACP");
      // Use the gateway's general chat route, or its first actually advertised model.
      const model = probe.models.find((entry) => entry.id === "auto/deepseek-v4.1-flash") || probe.models[0];
      sessionId = randomUUID();
      const turnId = randomUUID();
      await request("chatSend", { sessionId, turnId, configId: provider.id, model: model.id,
        ...(settings ? { settings } : {}),
        text: "只回答 OK 两个字母，不使用任何工具。" });
      const reply = await answer(sessionId, turnId);
      results.push({ agent: provider.agentType, available: true, models: probe.models.length, requestedModel: model.id, settings,
        modes: probe.modes, options: probe.controls?.options, ...reply });
    } catch (error) {
      results.push({ agent: provider.agentType, available: false, reason: String(error), settings,
        ...(probe ? { models: probe.models.length, modes: probe.modes, options: probe.controls?.options } : {}) });
    }
    const result = results.at(-1);
    console.log(JSON.stringify({ agent: result.agent, available: result.available, models: result.models,
      sawStreaming: result.sawStreaming, reason: result.reason }));
    // Bound native adapter ownership between targets, including failed probes.
    await request("stop");
    await request("start");
  }
} finally {
  try {
  let previous = { results: [] };
  try { previous = JSON.parse(await readFile(path.join(data, "report.json"), "utf8")); } catch (error) { if (error.code !== "ENOENT") throw error; }
  const combined = new Map(previous.results.map((result) => [result.agent, result]));
  for (const result of results) combined.set(result.agent, result);
  await writeFile(path.join(data, "report.json"), `${JSON.stringify({ gatewayModels: imported?.models ?? previous.gatewayModels, results: [...combined.values()] }, null, 2)}\n`);
  } finally {
  await request("stop").catch(() => {});
  child.stdin.end();
  await exited;
  }
}
