// Reuse only a completed synthetic preferred-agent test workspace, never user data.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { createInterface } from "node:readline";
import path from "node:path";
import { fileURLToPath } from "node:url";

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const data = path.resolve(process.argv[2]);
const allowed = path.join(desktop, "runtime/state/preferred-agents");
assert.equal(path.dirname(data), allowed);
assert.match(path.basename(data), /^[a-f0-9-]{36}$/);
const runtime = path.join(desktop, "runtime-dist");
const reports = path.join(desktop, "runtime/state/agent-switch");
await mkdir(reports, { recursive: true });
const child = spawn(path.join(runtime, "node.exe"), [path.join(runtime, "bridge.mjs")], {
  env: { ...process.env, LODY_DATA_DIR: data }, windowsHide: true, stdio: ["pipe", "pipe", "inherit"],
});
const exited = once(child, "exit");
const pending = new Map();
let next = 0;
child.on("exit", () => {
  for (const reply of pending.values()) { clearTimeout(reply.timer); reply.reject(new Error("Bridge exited")); }
  pending.clear();
});
createInterface({ input: child.stdout }).on("line", (line) => {
  const message = JSON.parse(line), reply = pending.get(message.id);
  if (!reply) return;
  pending.delete(message.id); clearTimeout(reply.timer);
  if (message.ok) reply.resolve(message.result); else reply.reject(new Error(message.error));
});
const request = (action, payload) => new Promise((resolve, reject) => {
  const id = next++;
  const timer = setTimeout(() => { pending.delete(id); reject(new Error(`Timed out: ${action}`)); }, 90000);
  pending.set(id, { resolve, reject, timer });
  child.stdin.write(`${JSON.stringify({ id, action, payload })}\n`);
});
const checks = [];
try {
  await request("start");
  const catalog = await request("chatCatalog");
  const native = catalog.filter((row) => !row.viaMagpie && row.models.length);
  for (const label of ["ZCode", "DeepSeek Harness", "Codex", "Qoder CN"]) {
    const row = native.find((item) => item.name === label);
    assert.ok(row, `Missing native cache: ${label}`);
    assert.ok(Array.isArray(row.controls?.options));
    assert.ok(row.fetchedAt > 0);
  }
  checks.push("a restarted engine returns all four real saved model catalogs and their control metadata without probing");
  const codex = native.find((item) => item.agentType === "codex");
  await assert.rejects(request("chatRefresh", { configId: codex.id, force: "yes" }));
  checks.push("refresh force accepts only an explicit boolean at the bridge boundary");
  const firstStarted = performance.now();
  const first = await request("chatRefresh", { configId: codex.id, force: true });
  const forcedProbeMs = performance.now() - firstStarted;
  assert.ok(!first.error && !first.authRequired && first.models.length);
  const afterForced = (await request("chatCatalog")).find((row) => row.id === codex.id);
const stable2 = (c) => JSON.stringify({ models: (c.options || []).filter((o) => o.category === 'model'), reasoningEfforts: c.reasoningEfforts });assert.equal(stable2(afterForced.controls), stable2(first.controls), 'model-stable controls drift after forced refresh');
  checks.push("forced native refresh and persisted catalog use the same model-dependent controls");
  const cachedStarted = performance.now();
  const cached = await request("chatRefresh", { configId: codex.id });
  const cachedProbeMs = performance.now() - cachedStarted;
  assert.deepEqual(cached.models, first.models);
  assert.equal((await request("chatCatalog")).find((row) => row.id === codex.id).fetchedAt, afterForced.fetchedAt);
  checks.push("an ordinary capability request reuses the owner's validated cache instead of forcing another native launch");
  const timings = [];
  for (let i = 0; i < 20; i++) {
    const started = performance.now();
    const rows = await request("chatCatalog");
    timings.push(performance.now() - started);
    assert.equal(rows.find((row) => row.id === codex.id).fetchedAt, afterForced.fetchedAt);
const stableControls = (c) => JSON.stringify({ models: (c.options || []).filter((o) => o.category === 'model'), reasoningEfforts: c.reasoningEfforts });assert.equal(stableControls(rows.find((row) => row.id === codex.id).controls), stableControls(first.controls), 'model-stable controls drift between catalog reads');
  }
  checks.push("repeated catalog reads preserve cached model and control data without triggering another capability probe");
  await request("stop");
  child.stdin.end();
  assert.equal((await exited)[0], 0);
  const metrics = { forcedProbeMs, cachedProbeMs, catalogAverageMs: timings.reduce((a, b) => a + b, 0) / timings.length, catalogMaxMs: Math.max(...timings) };
  await writeFile(path.join(reports, "report.json"), `${JSON.stringify({ ok: true, checks, metrics, models: native.map((row) => ({ name: row.name, count: row.models.length })) }, null, 2)}\n`);
  console.log(JSON.stringify({ ok: true, checks, metrics }));
} finally {
  child.stdin.end();
  await exited;
}
