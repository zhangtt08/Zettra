// Reuse only a completed synthetic preferred-agent test workspace, never user data.
import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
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
const reports = path.join(desktop, "runtime/state/model-sources");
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
  assert.deepEqual(afterForced.controls, first.controls);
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
    assert.deepEqual(rows.find((row) => row.id === codex.id).controls, first.controls);
  }
  checks.push("repeated catalog reads preserve cached model and control data without triggering another capability probe");
  const gateway = 'http://127.0.0.1:3425';
  const nativeBefore = (await request('chatCatalog')).filter((row) => !row.viaMagpie);
  const sessionsBefore = (await request('chatList')).map((row) => row.id).sort();
  const nativeFile = path.join(process.env.USERPROFILE, '.codex/config.toml');
  const nativeHash = createHash('sha256').update(await readFile(nativeFile)).digest('hex');
  const preview = await request('chatMagpiePreview', { gateway });
  assert.equal(preview.find((row) => row.agentType === 'codex').configured, false);
  assert.deepEqual(preview.find((row) => row.agentType === 'codex').models, []);
  const expected = await (await fetch(`${gateway}/v1/models`, { headers: { Authorization: 'Bearer magpie-dsh' } })).json();
  assert.deepEqual(preview.find((row) => row.agentType === 'deepseek').models.map((row) => row.id), expected.data.map((row) => row.id));
  checks.push('Magpie preview follows its actual per-client catalog and leaves unconfigured Codex empty');
  const legacy = (await request('chatCatalog')).find((row) => row.viaMagpie && row.agentType === 'codex');
  if (legacy) { assert.equal(legacy.supported, false); assert.deepEqual(legacy.models, []); }
  await assert.rejects(request('chatMagpie', { gateway, agents: ['codex'] }), /尚未为 Codex/);
  checks.push('legacy global Codex caches cannot become selectable models and explicit unconfigured imports fail');
  const imported = await request('chatMagpie', { gateway });
  assert.deepEqual(imported.providers.map((row) => row.agentType), ['deepseek']);
  const dsh = imported.providers[0];
  const probeStart = performance.now();
  const scoped = await Promise.all(Array.from({ length: 8 }, () => request('chatRefresh', { configId: dsh.id, force: true })));
  const magpieRefreshMs = performance.now() - probeStart;
  for (const result of scoped) assert.deepEqual(result.models.map((row) => row.id), expected.data.map((row) => row.id));
  checks.push('concurrent gateway refreshes return the same scoped models without starting an ACP agent');
  const invalid = { sessionId: randomUUID(), turnId: randomUUID(), configId: dsh.id, model: 'NATIVE_ONLY_INVALID', text: 'synthetic rejection check' };
  await assert.rejects(request('chatSend', invalid), /不在这个 Agent/);
  const wrongRoute = 'dsh-route:' + Buffer.from(JSON.stringify(['another-provider', expected.data[0].id])).toString('base64url');
  await assert.rejects(request('chatSend', { ...invalid, model: wrongRoute }), /无法识别/);
  if (legacy) await assert.rejects(request('chatSend', { ...invalid, configId: legacy.id, model: expected.data[0].id }), /尚未为 Codex/);
  await assert.rejects(request('chatHandoff', { sessionId: randomUUID(), targetSessionId: randomUUID(), turnId: randomUUID(), configId: dsh.id, model: 'NATIVE_ONLY_INVALID', expectedLastTurnId: randomUUID(), context: 'synthetic rejection check' }), /不在这个 Agent/);
  assert.deepEqual((await request('chatList')).map((row) => row.id).sort(), sessionsBefore);
  checks.push('wrong-source sends and handoffs fail before creating or retiring any conversation');
  // Native capability rows carry live command/skill lists published by the real
  // native apps (e.g. a DSH MCP plugin appearing mid-run); the synchronization
  // invariant this check owns is the model catalog plus the untouched Codex profile.
  const modelCatalog = (rows) => rows.map((row) => ({ id: row.id, models: (row.models ?? []).map((model) => model.id) }));
  assert.deepEqual(modelCatalog((await request('chatCatalog')).filter((row) => !row.viaMagpie)), modelCatalog(nativeBefore));
  assert.equal(createHash('sha256').update(await readFile(nativeFile)).digest('hex'), nativeHash);
  checks.push('native Agent models and the native Codex profile remain unchanged after gateway synchronization');
  await request("stop");
  child.stdin.end();
  assert.equal((await exited)[0], 0);
  const metrics = { magpieRefreshMs, scopedModels: expected.data.length, forcedProbeMs, cachedProbeMs, catalogAverageMs: timings.reduce((a, b) => a + b, 0) / timings.length, catalogMaxMs: Math.max(...timings) };
  await writeFile(path.join(reports, "report.json"), `${JSON.stringify({ ok: true, checks, metrics, models: native.map((row) => ({ name: row.name, count: row.models.length })) }, null, 2)}\n`);
  console.log(JSON.stringify({ ok: true, checks, metrics }));
} finally {
  child.stdin.end();
  await exited;
}
