import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { TaskNotices } from "../runtime/task-notices.mjs";

async function fixture(t, read) {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "studio-notices-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const events = [];
  const input = { dataDir, list: async () => [{ scheduleId: "task", title: "Synthetic task", lastSessionId: "session", lastSessionHistoryBackend: "roost" }], read, emit: (event) => events.push(event), now: () => 1234 };
  return { input, monitor: new TaskNotices(input), events, dataDir };
}
const user = { id: "user", role: "user", status: "handled", scheduleRun: { scheduleId: "task" } };
const assistant = { id: "assistant", role: "assistant", userTurnId: "user", finished: true, items: [{ type: "text", text: "PRIVATE_RESPONSE" }] };

test("completed work persists once, survives restart and retains acknowledgement", async (t) => {
  const { monitor, input, events, dataDir } = await fixture(t, async () => ({ turns: [user, assistant] }));
  await Promise.all([monitor.tick(), monitor.tick()]);
  assert.equal((await monitor.request({ action: "list" })).unread, 1);
  assert.equal(events.filter((row) => row.notice).length, 1);
  assert.equal(events[0].notice.kind, "completed");
  const stored = await readFile(path.join(dataDir, "task-notices.json"), "utf8");
  assert.ok(!stored.includes("PRIVATE_RESPONSE"));
  const restarted = new TaskNotices(input);
  await restarted.tick();
  assert.equal(events.filter((row) => row.notice).length, 1);
  await restarted.request({ action: "read", id: "session:finished" });
  assert.equal((await new TaskNotices(input).request({ action: "list" })).unread, 0);
});
test("permission alerts and final failures have independent stable identities", async (t) => {
  let turns = [user, { ...assistant, finished: false, items: [{ type: "tool_call", permissionRequest: { requestId: "permission" } }] }];
  const { monitor } = await fixture(t, async () => ({ turns }));
  await monitor.tick(); await monitor.tick();
  assert.equal((await monitor.request({ action: "list" })).notices.length, 1);
  turns = [user, assistant, { id: "failure", role: "system", items: [{ type: "system_notice", name: "chat_failed", meta: { message: "PRIVATE_PROVIDER_ERROR" } }] }];
  await monitor.tick();
  const result = await monitor.request({ action: "list" });
  assert.deepEqual(result.notices.map((row) => row.kind), ["failed", "permission"]);
  assert.ok(!JSON.stringify(result).includes("PRIVATE_PROVIDER_ERROR"));
});
test("cancellation is silent and a later human failure cannot rewrite the scheduled outcome", async (t) => {
  let turns = [{ ...user, status: "canceled" }];
  const { monitor, input, events } = await fixture(t, async () => ({ turns }));
  await monitor.tick();
  assert.equal((await monitor.request({ action: "list" })).notices.length, 0);
  assert.equal(events.filter((row) => row.notice).length, 0);
  const fresh = new TaskNotices({ ...input, list: async () => [{ scheduleId: "task", title: "Task", lastSessionId: "another-session" }] });
  turns = [user, assistant, { id: "human", role: "user" }, { id: "human-failure", role: "system", items: [{ type: "system_notice", name: "chat_failed" }] }];
  await fresh.tick();
  assert.equal((await fresh.request({ action: "list" })).notices[0].kind, "completed");
});
test("stopping fences an unfinished read so it cannot publish late notifications", async (t) => {
  let release, entered;
  const barrier = new Promise((resolve) => { entered = resolve; });
  const { monitor, events } = await fixture(t, () => { entered(); return new Promise((resolve) => { release = resolve; }); });
  const work = monitor.tick(); await barrier;
  await monitor.stop(); release({ turns: [user, assistant] }); await work;
  assert.equal((await monitor.request({ action: "list" })).notices.length, 0);
  assert.equal(events.filter((row) => row.notice).length, 0);
});
test("malformed persisted notices are preserved rather than reset", async (t) => {
  const { monitor, dataDir } = await fixture(t, async () => ({ turns: [] }));
  const original = '{"SENSITIVE_FIXTURE":';
  await writeFile(path.join(dataDir, "task-notices.json"), original);
  await assert.rejects(monitor.request({ action: "list" }), /提醒数据无效/);
  assert.equal(await readFile(path.join(dataDir, "task-notices.json"), "utf8"), original);
});
test("notification API rejects unknown operations and unrelated payloads", async (t) => {
  const { monitor } = await fixture(t, async () => ({ turns: [] }));
  await assert.rejects(monitor.request({ action: "execute", command: "bad" }), /无效/);
  await assert.rejects(monitor.request({ action: "read", id: {} }), /无效/);
});
