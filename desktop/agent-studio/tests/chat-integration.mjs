// Opt-in real Codex acceptance. Prompts are synthetic; no transcript is exported.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { once } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import path from "node:path";
import assert from "node:assert/strict";
const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const root = path.join(desktop, "runtime-dist");
const data = path.join(desktop, "runtime/state/chat-integration");
await mkdir(data, { recursive: true });
const child = spawn(path.join(root, "node.exe"), [path.join(root, "bridge.mjs")], { env: { ...process.env, LODY_DATA_DIR: data }, windowsHide: true, stdio: ["pipe", "pipe", "inherit"] });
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
  const answeredPermissions = new Set();
  let last;
  while (Date.now() < deadline) {
    last = await request("chatRead", { sessionId });
    const user = last.turns.find((turn) => turn.id === turnId);
    const assistant = last.turns.find((turn) => turn.role === "assistant" && turn.userTurnId === turnId);
    const failure = last.turns.flatMap((turn) => turn.items || []).find((item) => item.type === "system_notice" && item.name === "chat_failed");
    if (failure) throw new Error(`Native turn failed: ${JSON.stringify(failure)}`);
    if (user?.status === "failed" || user?.status === "canceled") throw new Error(`User turn ${user.status}`);
    // The harness stands in for the user; it only ever takes a one-shot grant.
    const pending = last.turns.flatMap((turn) => turn.items || [])
      .find((item) => item.type === "tool_call" && item.permissionRequest && !item.permissionRequest.outcome
        && !answeredPermissions.has(item.permissionRequest.requestId));
    if (pending) {
      const allow = pending.permissionRequest.options.find((option) => option.kind === "allow_once")
        || pending.permissionRequest.options.find((option) => option.kind === "allow_session");
      if (!allow) throw new Error(`Permission offered no allow option: ${JSON.stringify(pending.permissionRequest.options)}`);
      answeredPermissions.add(pending.permissionRequest.requestId);
      console.log(JSON.stringify({ permission: pending.permissionRequest.toolCall?.title, option: allow.kind }));
      await request("chatPermission", { sessionId, requestId: pending.permissionRequest.requestId, optionId: allow.optionId });
    }
    if (assistant?.finished || assistant?.endedAt) return assistant.items.filter((item) => item.type === "text").map((item) => item.text).join("\n");
    await pause();
  }
  throw new Error(`Assistant did not complete; status=${JSON.stringify(last?.meta?.status)}`);
}
const checks = [];
try {
  await request("start");
  console.log("engine ready");
  const catalog = await request("chatCatalog");
  console.log(JSON.stringify({ configs: catalog.map((config) => ({ id: config.id, name: config.name, models: config.models.length })) }));
  assert.ok(catalog.length);
  const config = catalog[0];
  const probe = await request("chatRefresh", { configId: config.id });
  console.log(JSON.stringify({ authRequired: probe.authRequired, models: probe.models.length }));
  assert.equal(probe.authRequired, false);
  checks.push("real Codex configuration and runtime capability probe");
  const project = path.join(data, "项目"); await mkdir(project, { recursive: true });
  const marker = `STUDIO_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  await writeFile(path.join(project, "project-marker.txt"), marker);
  const projects = await request("addProject", { path: project });
  const registered = projects.find((entry) => entry.path.toLowerCase() === project.toLowerCase());
  assert.ok(registered?.id);
  const sessionId = randomUUID(), turnId = randomUUID();
  await request("chatSend", { sessionId, turnId, configId: config.id, projectId: registered.id, text: "读取当前工作目录中的 project-marker.txt，只回答其中的标记。不要修改文件。" });
  console.log("turn accepted");
  const first = await answer(sessionId, turnId);
  assert.ok(first.includes(marker));
  checks.push("real model reply and the selected project working directory");
  await request("stop");
  await request("start");
  assert.ok((await request("chatList")).some((session) => session.id === sessionId));
  const restored = await request("chatRead", { sessionId });
  assert.ok(restored.turns.some((turn) => turn.id === turnId));
  checks.push("authoritative session and history survive an engine restart");
  const followupId = randomUUID();
  await request("chatSend", { sessionId, turnId: followupId, configId: config.id, projectId: registered.id, text: "不要再读文件，只根据上一轮对话回答刚才那个标记。" });
  const followup = await answer(sessionId, followupId);
  assert.ok(followup.includes(marker));
  checks.push("the same native conversation retains context after restart");
  await writeFile(path.join(data, "report.json"), `${JSON.stringify({ ok: true, checks }, null, 2)}\n`);
  console.log(JSON.stringify({ ok: true, checks }));
} finally {
  await request("stop").catch((error) => console.error(error.message));
  child.stdin.end();
  await exited;
  for (const value of pending.values()) clearTimeout(value.timer);
}
