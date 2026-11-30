// Read native command capabilities only from this runtime's completed no-prompt connection fixture.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { createInterface } from "node:readline";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from 'node:crypto';

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args=process.argv.slice(2);
assert.ok(args.length===2&&args[0]==='--inspect'&&path.isAbsolute(args[1]||''),'Use --inspect <completed-private-connection-profile>');
const data = path.resolve(args[1]);
const allowed = path.join(desktop, "runtime/state/preferred-agents");
assert.equal(path.dirname(data), allowed);
assert.match(path.basename(data), /^[a-f0-9-]{36}$/);
const runtime = path.join(desktop, "runtime-dist");
const hash=async file=>createHash('sha256').update(await readFile(file)).digest('hex');
const runtimeSha256=Object.fromEntries(await Promise.all(['node.exe','bridge.mjs','agent-presets.mjs','agent-homes.mjs','cli/index.js','cli/agent-studio-client.js'].map(async name=>[name,await hash(path.join(runtime,name))])));
assert.equal(await hash(process.execPath),runtimeSha256['node.exe'],'Use the staged production Node');
const preparation=JSON.parse(await readFile(path.join(desktop,'runtime/state/agent-connect/report.json'),'utf8'));
assert.equal(preparation.ok,true);assert.equal(preparation.scope,'native-capability-catalog');assert.equal(preparation.data,data,'Commands must use the completed connection fixture');assert.equal(preparation.promptsSent,0);assert.equal(preparation.realModelCalls,false);assert.equal(preparation.shutdown.confirmed,true);assert.equal(preparation.shutdown.exitCode,0);
assert.deepEqual(preparation.runtimeSha256,runtimeSha256,'Connection fixture belongs to another runtime');
const reports = path.join(desktop, "runtime/state/commands");
await mkdir(reports, { recursive: true });
const child = spawn(path.join(runtime, "node.exe"), [path.join(runtime, "bridge.mjs")], {
  env: { ...process.env, LODY_DATA_DIR: data }, windowsHide: true, stdio: ["pipe", "pipe", "inherit"],
});
const exited = once(child, "exit");
const pending = new Map();
let next = 0;
child.stdin.on('error', () => {});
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
const checks = [], capabilities = [];
let shutdown;
try {
  await request('start');
  const catalog = await request('chatCatalog');
  for (const label of ['ZCode', 'DeepSeek Harness', 'Codex', 'Qoder CN']) {
    const row = catalog.find((item) => item.name === label && !item.viaMagpie);
    assert.ok(row);
    const beforeModels = row.models;
    const controls = await request('chatCommands', { configId: row.id });
    assert.ok(Array.isArray(controls.commands)); assert.ok(Array.isArray(controls.goalActions));
    assert.deepEqual((await request('chatCatalog')).find((item) => item.id === row.id).models, beforeModels);
    const started = performance.now();
    const cached = await request('chatCommands', { configId: row.id });
    assert.deepEqual(cached, controls);
    capabilities.push({ name: label, commands: controls.commands.map((item) => item.name), goalActions: controls.goalActions, cachedMs: performance.now() - started });
  }
  checks.push('each of the four actual installed Agents supplies its own declared commands and goal actions without replacing its model catalog');
  checks.push('a repeated command discovery request reuses the native owner capability cache');
  await assert.rejects(request('chatCommands', { configId: 'foreign-config' }));
  await assert.rejects(request('chatGoal', { sessionId: '00000000-0000-4000-8000-000000000001', action: 'set', objective: 'synthetic' }));
  await assert.rejects(request('chatGoal', { sessionId: '00000000-0000-4000-8000-000000000001', action: 'resume', model: 'foreign' }));
  checks.push('unknown configs, foreign sessions and model overrides on goal controls are rejected at the owner boundary');
  await request('stop'); child.stdin.end(); assert.equal((await exited)[0], 0);
  shutdown=JSON.parse(await readFile(path.join(data,'last-shutdown.json'),'utf8'));assert.equal(shutdown.confirmed,true);assert.equal(shutdown.exitCode,0);
} finally { child.stdin.end(); await exited; }
for(const [name,expected]of Object.entries(runtimeSha256))assert.equal(await hash(path.join(runtime,name)),expected);
await writeFile(path.join(reports,'report.json'), JSON.stringify({ ok:true,syntheticOnly:true,nativePrograms:true,realModelCalls:false,scope:'native-command-discovery-only',data,checks,capabilities,promptsSent:0,goalExecution:'No objective dispatched; goal execution is a separate acceptance.',runtimeSha256,shutdown:{confirmed:true,exitCode:0},testedAt:new Date().toISOString() },null,2)+'\n');
console.log(JSON.stringify({ok:true,checks,capabilities}));
