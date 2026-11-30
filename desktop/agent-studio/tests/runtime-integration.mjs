// Opt-in Windows integration check against the built local runtime. No model calls.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { once } from "node:events";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, writeFile, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const root = path.join(desktop, "runtime-dist");
const hash = async file => createHash('sha256').update(await readFile(file)).digest('hex');
const runtimeSha256 = Object.fromEntries(await Promise.all(['node.exe', 'bridge.mjs', 'local-client.mjs', 'cli/index.js', 'cli/agent-studio-client.js'].map(async name => [name, await hash(path.join(root, name))])));
assert.equal(await hash(process.execPath), runtimeSha256['node.exe'], 'Use the staged production Node');
const state = path.join(desktop, "runtime/state/integration-v02");
await mkdir(state, { recursive: true });
const dataRoot = await mkdtemp(path.join(state, 'isolated-'));
const native = path.join(dataRoot, 'native-fixture');
const sentinels = [path.join(native, '.codex/sessions/preserved.jsonl'), path.join(native, '.dsh/sessions/preserved.jsonl'), path.join(dataRoot, 'unrelated-project/preserved.txt')];
for (const file of sentinels) { await mkdir(path.dirname(file), { recursive: true }); await writeFile(file, 'synthetic existing data: preserve unchanged'); }
function bridge(directory) {
  const child = spawn(path.join(root, "node.exe"), [path.join(root, "bridge.mjs")], {
    env: { ...process.env, LODY_DATA_DIR: directory, AGENT_STUDIO_NATIVE_HOME: native }, windowsHide: true, stdio: ["pipe", "pipe", "inherit"],
  });
  const exited = once(child, "exit");
  const pending = new Map();
  const events = [];
  let next = 0;
  createInterface({ input: child.stdout }).on("line", (line) => {
    const message = JSON.parse(line);
    if (message.event) events.push(message.event);
    const reply = pending.get(message.id);
    if (!reply) return;
    pending.delete(message.id);
    clearTimeout(reply.timer);
    if (message.ok) reply.resolve(message.result); else reply.reject(new Error(message.error));
  });
  child.on("exit", () => {
    for (const { reject, timer } of pending.values()) { clearTimeout(timer); reject(new Error("Bridge exited")); }
    pending.clear();
  });
  return {
    child, exited, events,
    request(action, payload) {
      return new Promise((resolve, reject) => {
        const id = next++;
        const timer = setTimeout(() => { pending.delete(id); reject(new Error(`Timed out: ${action}`)); }, 60000);
        pending.set(id, { resolve, reject, timer });
        child.stdin.write(`${JSON.stringify({ id, action, payload })}\n`);
      });
    },
  };
}
const checks = [];
const first = bridge(path.join(dataRoot, "first"));
const foreign = bridge(path.join(dataRoot, "foreign"));
const duplicate = bridge(path.join(dataRoot, "first"));
let shutdown, bridgeExitCodes;
try {
  await mkdir(path.join(dataRoot, 'first'), { recursive: true });
  const malformedRelay = path.join(dataRoot, 'first/desktop-collaboration.json');
  await writeFile(malformedRelay, '{synthetic malformed collaboration');
  assert.equal((await first.request("status")).state, "stopped");
  checks.push("engine is idle before explicit start");
  const started = await first.request("start");
  assert.equal(started.state, "ready");
  assert.equal(started.version, "0.104.0");
  assert.equal(started.chatReady, false);
  assert.ok(started.pid > 0);
  checks.push("source-built local CLI starts without cloud login");
  const legacyNotices = await first.request('taskNotices', {action:'list'});
  assert.ok(Array.isArray(legacyNotices.notices));assert.ok(!first.events.includes('task-notices'));
  checks.push('normal startup and a passive legacy notice read do not initialize unsolicited reminder monitoring');
  assert.ok(Array.isArray(await first.request('chatCatalog')));
  assert.ok(Array.isArray(await first.request('chatList')));
  checks.push('the embedded conversation author resolves the same data-scoped pipes as its daemon');
  await assert.rejects(first.request('collaboration', { action: 'list' }));
  assert.equal(await readFile(malformedRelay, 'utf8'), '{synthetic malformed collaboration');
  checks.push('unreadable collaboration state stays unchanged and does not block ordinary engine or history reads');
  assert.ok(Array.isArray(await first.request("projects")));
  await assert.rejects(first.request("addProject", { path: "relative-path" }), /绝对目录/);
  await assert.rejects(first.request("addProject", { path: path.join(state, "does-not-exist") }));
  checks.push("invalid and missing directories are rejected");
  const projectPath = path.join(dataRoot, "测试项目");
  await mkdir(projectPath, { recursive: true });
  const projects = await first.request("addProject", { path: projectPath });
  assert.ok(projects.some((entry) => entry.path.toLowerCase() === projectPath.toLowerCase()));
  checks.push("a real Chinese-path project is registered through local IPC");
  await assert.rejects(duplicate.request("start"), /另一个|数据目录仍被其他引擎/);
  const other = await foreign.request('start');
  assert.equal(other.state, 'ready');
  assert.notEqual(other.pid, started.pid);
  assert.ok(Array.isArray(await foreign.request('chatCatalog')));
  assert.equal((await foreign.request('stop')).state, 'stopped');
  assert.equal((await first.request("status")).state, "ready");
  checks.push("separate data directories run independently; a duplicate cannot adopt the same owner");
  await assert.rejects(first.request("execute", { command: "ignored" }), /不支持/);
  checks.push("arbitrary commands are rejected");
  const stopped = await first.request("stop");
  assert.equal(stopped.state, "stopped");
  const receipt = JSON.parse(await readFile(path.join(dataRoot, "first/last-shutdown.json"), "utf8"));
  assert.equal(receipt.confirmed, true);
  assert.equal(receipt.exitCode, 0);
  assert.equal(Boolean(stopped.warning), !receipt.confirmed);
  assert.throws(() => process.kill(started.pid, 0));
  checks.push("graceful stop is acknowledged only after the daemon exits");
  const restarted = await first.request("start");
  assert.equal(Boolean(restarted.warning), !receipt.confirmed);
  assert.ok((await first.request('projects')).some((row) => row.name === '测试项目'));
  first.child.stdin.end();
  assert.equal((await first.exited)[0], 0);
  checks.push("stdin ownership loss shuts down the restarted engine");
  for (const file of sentinels) assert.equal(await readFile(file, 'utf8'), 'synthetic existing data: preserve unchanged');
  checks.push('synthetic native Codex/DSH histories and an unrelated project survive startup, contention, stop and restart unchanged');
  shutdown = JSON.parse(await readFile(path.join(dataRoot, 'first/last-shutdown.json'), 'utf8'));
  assert.equal(shutdown.confirmed, true); assert.equal(shutdown.exitCode, 0);
} finally {
  first.child.stdin.end();
  foreign.child.stdin.end();
  duplicate.child.stdin.end();
  bridgeExitCodes = (await Promise.all([first.exited, foreign.exited, duplicate.exited])).map(([code]) => code);
  assert.deepEqual(bridgeExitCodes, [0, 0, 0]);
}
for (const [name, expected] of Object.entries(runtimeSha256)) assert.equal(await hash(path.join(root, name)), expected);
await writeFile(path.join(state, 'report.json'), JSON.stringify({ ok: true, syntheticOnly: true, realModelCalls: false, dataRoot, checks, runtimeSha256, bridgeExitCodes, shutdown: { confirmed: shutdown.confirmed, exitCode: shutdown.exitCode }, testedAt: new Date().toISOString() }, null, 2) + '\n');
console.log(JSON.stringify({ ok: true, checks, bridgeExitCodes }));
