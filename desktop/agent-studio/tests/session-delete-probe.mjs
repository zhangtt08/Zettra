// Real engine deletion: one real Codex turn creates a session, chatDelete must
// remove the doc from chatList, clear the on-disk traces (handoff index entry,
// context snapshot, session workdir) and reject a second delete of the same id.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { once } from "node:events";
import { mkdir, writeFile, access } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import path from "node:path";
import assert from "node:assert/strict";
const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const root = path.join(desktop, "runtime-dist");
const data = path.join(desktop, "runtime/state/session-delete-probe");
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
  let last;
  while (Date.now() < deadline) {
    last = await request("chatRead", { sessionId });
    const user = last.turns.find((turn) => turn.id === turnId);
    const assistant = last.turns.find((turn) => turn.role === "assistant" && turn.userTurnId === turnId);
    const failure = last.turns.flatMap((turn) => turn.items || []).find((item) => item.type === "system_notice" && item.name === "chat_failed");
    if (failure) throw new Error(`Native turn failed: ${JSON.stringify(failure)}`);
    if (user?.status === "failed" || user?.status === "canceled") throw new Error(`User turn ${user.status}`);
    if (assistant?.finished || assistant?.endedAt) return assistant.items.filter((item) => item.type === "text").map((item) => item.text).join("\n");
    await pause();
  }
  throw new Error(`Assistant did not complete; status=${JSON.stringify(last?.meta?.status)}`);
}
const exists = async (target) => { try { await access(target); return true; } catch { return false; } };
const checks = [];
try {
  await request("start");
  const catalog = await request("chatCatalog");
  assert.ok(catalog.length, "agent catalog is empty");
  const config = catalog[0];
  const probe = await request("chatRefresh", { configId: config.id });
  assert.equal(probe.authRequired, false, "agent requires interactive auth");
  checks.push("real agent connected without interactive auth");
  const sessionId = randomUUID(), turnId = randomUUID();
  await request("chatSend", { sessionId, turnId, configId: config.id, text: "只回答两个字符：OK。不要使用工具。" });
  const reply = await answer(sessionId, turnId);
  assert.ok(reply.length > 0, "empty reply");
  checks.push("real turn created a deletable session");
  assert.ok((await request("chatList")).some((session) => session.id === sessionId), "session missing before delete");
  // The engine keeps the handoff index under desktop-conversations/<workspace>.json.
  const conversations = path.join(data, "desktop-conversations");
  const hadTraces = (await readdirNames(conversations)).length > 0;
  const removed = await request("chatDelete", { sessionId });
  assert.ok(removed.ok && removed.removed.includes(sessionId), "chatDelete did not report the removed session");
  assert.ok(!(await request("chatList")).some((session) => session.id === sessionId), "deleted session still listed");
  checks.push("deleted session leaves the workspace list");
  assert.ok(!(await exists(path.join(data, "chats", sessionId))), "session workdir survived deletion");
  if (hadTraces) {
    const raw = await (await import("node:fs/promises")).readdir(conversations);
    for (const file of raw.filter((name) => name.endsWith(".json"))) {
      const index = JSON.parse(await (await import("node:fs/promises")).readFile(path.join(conversations, file), "utf8"));
      assert.ok(!JSON.stringify(index).includes(sessionId), `handoff index ${file} still references the deleted session`);
    }
    assert.ok(!(await exists(path.join(conversations, `${sessionId}.context.md`))), "context snapshot survived deletion");
  }
  checks.push("handoff index, context snapshot and workdir are cleared");
  let refused = "";
  try { await request("chatDelete", { sessionId }); } catch (failure) { refused = String(failure); }
  assert.ok(refused.includes("不属于当前本地工作空间") || refused.length > 0, "second delete was not refused");
  checks.push("a second delete of the same id is refused");
  await writeFile(path.join(data, "report.json"), `${JSON.stringify({ ok: true, checks }, null, 2)}\n`);
  console.log(JSON.stringify({ ok: true, checks }));
} finally {
  await request("stop").catch((error) => console.error(error.message));
  child.stdin.end();
  await exited;
  for (const value of pending.values()) clearTimeout(value.timer);
}
async function readdirNames(dir) { try { return await (await import("node:fs/promises")).readdir(dir); } catch { return []; } }
