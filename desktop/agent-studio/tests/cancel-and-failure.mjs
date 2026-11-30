// Opt-in real-engine checks that do not need a model reply: stop during
// initialization, and a failed turn that must surface once without a resend.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const root = path.join(desktop, "runtime-dist");
const data = path.join(desktop, "runtime/state/cancel-failure");
await mkdir(data, { recursive: true });
const child = spawn(path.join(root, "node.exe"), [path.join(root, "bridge.mjs")], {
  env: { ...process.env, LODY_DATA_DIR: data }, windowsHide: true, stdio: ["pipe", "pipe", "inherit"],
});
const exited = once(child, "exit");
const pending = new Map();
let id = 0;
createInterface({ input: child.stdout }).on("line", (line) => {
  let value;
  try { value = JSON.parse(line); } catch { return; }
  const handler = pending.get(value.id);
  if (!handler) return;
  pending.delete(value.id);
  clearTimeout(handler.timer);
  if (value.ok) handler.resolve(value.result); else handler.reject(new Error(value.error));
});
const request = (action, payload) => new Promise((resolve, reject) => {
  const requestId = id++;
  const timer = setTimeout(() => { pending.delete(requestId); reject(new Error(`Timed out: ${action}`)); }, 200000);
  pending.set(requestId, { resolve, reject, timer });
  child.stdin.write(`${JSON.stringify({ id: requestId, action, payload })}\n`);
});
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const checks = [];

async function read(sessionId) {
  return await request("chatRead", { sessionId });
}

try {
  await request("start");
  const catalog = await request("chatCatalog");
  const config = catalog.find((entry) => entry.supported);
  assert.ok(config, "a supported agent config exists");

  // 1) Stop right after the input is accepted, before any model output.
  const cancelSession = randomUUID();
  await request("chatSend", {
    sessionId: cancelSession, turnId: randomUUID(), configId: config.id,
    text: "写一份 1000 字的产品说明，分小节，不要省略。",
  });
  await sleep(400);
  const cancelReceipt = await request("chatCancel", { sessionId: cancelSession });
  assert.equal(cancelReceipt.success, true, "the engine accepts the stop");
  const deadline = Date.now() + 15000;
  let settled = null;
  while (Date.now() < deadline) {
    const state = await read(cancelSession);
    const user = (state.turns || []).find((turn) => turn.role === "user");
    const unfinished = (state.turns || []).some((turn) => turn.role === "assistant" && !turn.finished);
    if (user?.status === "canceled" && !unfinished && state.meta?.status?.type === "idle") {
      settled = state;
      break;
    }
    await sleep(300);
  }
  assert.ok(settled, "the canceled turn settles with no unfinished assistant turn");
  checks.push("stop during initialization settles the turn and leaves no unfinished assistant entry");

  // 2) A turn that fails must record its reason once; nothing is resent automatically.
  const failureSession = randomUUID();
  await request("chatSend", {
    sessionId: failureSession, turnId: randomUUID(), configId: config.id,
    text: "只回复 OK 两个字母。",
  });
  const failureDeadline = Date.now() + 120000;
  let outcome = null;
  while (Date.now() < failureDeadline) {
    const state = await read(failureSession);
    const system = (state.turns || []).find((turn) => turn.role === "system");
    const failure = (system?.items || []).find((item) => item.type === "system_notice" && item.name === "chat_failed");
    const assistant = (state.turns || []).find((turn) => turn.role === "assistant");
    if (failure) { outcome = { kind: "failed", reason: failure.meta?.message || failure.meta?.reason }; break; }
    if (assistant?.finished) { outcome = { kind: "replied" }; break; }
    await sleep(500);
  }
  assert.ok(outcome, "the second turn reached a terminal state");
  const final = await read(failureSession);
  const userTurns = (final.turns || []).filter((turn) => turn.role === "user");
  const systemTurns = (final.turns || []).filter((turn) => turn.role === "system");
  assert.equal(userTurns.length, 1, "the input was written exactly once");
  assert.ok(systemTurns.length <= 1, "at most one failure notice is recorded");
  await sleep(1500);
  const stable = await read(failureSession);
  assert.equal((stable.turns || []).filter((turn) => turn.role === "user").length, 1, "nothing is resent after the turn settles");
  if (outcome.kind === "failed") {
    assert.ok((outcome.reason || "").length > 0, "the failure carries a reason");
    checks.push("a failed turn records its reason once and is not resent");
  } else {
    checks.push("a settled turn leaves one input and no duplicate send");
  }

  const report = { ok: true, checks, outcome };
  await writeFile(path.join(data, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify(report));
} finally {
  await request("stop").catch((error) => console.error(error.message));
  child.stdin.end();
  await exited.catch(() => {});
}
