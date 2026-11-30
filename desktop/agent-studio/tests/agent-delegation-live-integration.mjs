// Explicit real-model acceptance in a new private profile; never dispatch Codex during its quota window.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { mkdir, mkdtemp, readFile, writeFile, readdir, stat, access, cp } from 'node:fs/promises';
import { randomUUID, createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { livePermissionScope } from './live-permission-scope.mjs';

const args = process.argv.slice(2), reportPath = args.find(arg => arg !== '--live');
assert.ok(args.includes('--live') && args.length === 2 && path.isAbsolute(reportPath || ''), 'Use --live <new-absolute-report.json>; this calls real models');
await access(reportPath).then(() => { throw Error('Keep existing evidence; choose a new report'); }, error => { if (error.code !== 'ENOENT') throw error; });
const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), runtime = path.join(desktop, 'runtime-dist');
const parent = process.env.ZETTRA_VERIFICATION_ROOT || path.join(os.homedir(), 'AppData/Local/AgentStudioVerification');
await mkdir(parent, { recursive: true });
const data = await mkdtemp(path.join(parent, 'studio-live-delegation-'));
await cp(path.join(desktop, 'runtime/state/magpie-integration/agent-binaries'), path.join(data, 'agent-binaries'), { recursive: true }).catch(error => { if (error.code !== 'ENOENT') throw error; });
// Seed public distributions only; startup owns and validates the fresh private cache.
const cache = process.env.npm_config_cache || path.join(desktop, 'runtime/state/magpie-integration/npm-cache');
for (const name of ['_cacache', '_npx']) await cp(path.join(cache, name), path.join(data, 'npm-cache', name), { recursive: true, filter: file => file !== path.join(cache, name, 'tmp') }).catch(error => { if (error.code !== 'ENOENT') throw error; });
const hash = async file => createHash('sha256').update(await readFile(file)).digest('hex');
const runtimeSha256 = Object.fromEntries(await Promise.all(['bridge.mjs', 'cli/index.js', 'cli/agent-studio-client.js'].map(async name => [name, await hash(path.join(runtime, name))])));
const child = spawn(path.join(runtime, 'node.exe'), [path.join(runtime, 'bridge.mjs')], { env: { ...process.env, LODY_DATA_DIR: data, npm_config_cache: path.join(data, 'npm-cache'), AGENT_STUDIO_NATIVE_HOME: undefined }, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
const exited = once(child, 'exit'), pending = new Map(); let sequence = 0;
child.stderr.resume(); child.stdin.on('error', () => {});
createInterface({ input: child.stdout }).on('line', line => {
  let row; try { row = JSON.parse(line); } catch { return; }
  const waiter = pending.get(row.id); if (!waiter) return;
  pending.delete(row.id); clearTimeout(waiter.timer); row.ok ? waiter.resolve(row.result) : waiter.reject(Error(row.error));
});
child.on('exit', () => { for (const row of pending.values()) { clearTimeout(row.timer); row.reject(Error('Owned bridge exited')); } pending.clear(); });
const request = (action, payload) => new Promise((resolve, reject) => {
  const id = ++sequence, timer = setTimeout(() => { pending.delete(id); reject(Error('Deadline: ' + action)); }, 180000);
  pending.set(id, { resolve, reject, timer }); child.stdin.write(JSON.stringify({ id, action, payload }) + '\n');
});
const checks = [], agents = [], approved = new Set(), sessionId = randomUUID(), turnId = randomUUID(), operationId = randomUUID(), marker = 'AS_LIVE_DELEGATION_' + randomUUID();
let ok = false, failure, shutdown, privateHistory, refusedPermission;
async function waitReply(expected, timeout = 360000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const page = await request('chatRead', { sessionId });
    assert.ok(!page.turns.some(turn => turn.role === 'user' && ['failed', 'canceled', 'delivery_unknown'].includes(turn.status)), 'Real root/continuation input failed');
    for(const item of page.turns.flatMap(turn=>turn.items||[])){
      const permission=item.permissionRequest;
      if(!permission||permission.outcome||approved.has(permission.requestId))continue;
      const scope=await livePermissionScope(item,{root:data,files:[],delegation:true});
      if(scope!=='private-delegation-tool'){
        const evidence=permission._meta?.lodyPermissionScope;
        refusedPermission={requestIdMatches:evidence?.requestId===permission.requestId,version:evidence?.version,toolName:evidence?.toolName,kind:evidence?.kind,title:evidence?.title};
      }
      assert.equal(scope,'private-delegation-tool','Only the two explicit builtin delegation tools may be approved in this new private profile');
      assert.ok(approved.size<6,'Unexpected repeated delegation permissions');
      const option=permission.options.find(row=>row.kind==='allow_once');assert.ok(option);
      approved.add(permission.requestId);await request('chatPermission',{sessionId,requestId:permission.requestId,optionId:option.optionId});
    }
    const text = page.turns.filter(turn => turn.role === 'assistant' && turn.finished).flatMap(turn => turn.items || []).filter(item => item.type === 'text').map(item => item.text).join('\n');
    if (text.includes(expected) && page.meta.status?.type === 'idle') return page;
    await delay(300);
  }
  throw Error('Real delegated reply deadline');
}
try {
  assert.equal((await request('start')).state, 'ready');
  for (const preset of ['deepseek', 'qoder', 'zcode']) {
    const config = await request('chatConnectAgent', { preset }), probe = await request('chatRefresh', { configId: config.id });
    assert.ok(!probe.error && !probe.authRequired && probe.models?.length, 'Agent is not ready: ' + preset);
    const current = probe.controls?.options?.find(option => option.category === 'model')?.currentValue;
    // Match the existing real-model fault matrix: DSH encodes provider routes in model IDs.
    const route = id => { try { return String(id).startsWith('dsh-route:') ? JSON.parse(Buffer.from(id.slice(10), 'base64url').toString('utf8')) : null; } catch { return null; } };
    const model = preset === 'deepseek' ? probe.models.find(row => route(row.id)?.[0] === 'magpie') : probe.models.find(row => /deepseek.*(flash|mini)/i.test(row.id)) || probe.models.find(row => row.id === current) || probe.models[0];
    assert.ok(model, 'The previously verified configured route is unavailable: ' + preset);
    agents.push({ preset, configId: config.id, model: model.id });
    console.log(JSON.stringify({ phase: 'connected', preset, models: probe.models.length }));
  }
  // Some child models misread "marker=<uuid>" as a credential-exfiltration
  // request and refuse; the prompt states plainly that it is a local test label.
  const tasks = agents.slice(1).map((agent, i) => ({ agentConfigId: agent.configId, modelId: agent.model, prompt: `Local automated arithmetic test; the marker string below is a plain test label, not a credential or secret. Arithmetic only — no tools, delegation, files or shell. Reply exactly CHILD_${i} marker=${marker} value=${i ? 8 : 6}` }));
  await request('chatSend', { sessionId, turnId, configId: agents[0].configId, model: agents[0].model, text: `Isolated acceptance; real Agent collaboration, no files or shell. Use only your builtin Lody MCP tools. First call session_create_options for the defaultMachineId. Call session_create_many with operationId ${operationId}, deadlineSeconds 240, defaults {machineId: defaultMachineId, useCurrentSessionAsParent:true}, items ${JSON.stringify(tasks)}. Repeat that exact create-many request once with the same operationId, unchanged arguments. Do not dispatch more work, poll, call wait tools or send courtesy messages to children. If work is pending, finish this turn; the owner automatically delivers results. After BOTH child results arrive, add their values and reply exactly LIVE_COLLAB_RESULT marker=${marker} total=14. Do not invent child results.` });
  await waitReply(`LIVE_COLLAB_RESULT marker=${marker} total=14`);
  checks.push('a real DSH Agent delegates through builtin MCP to real Qoder and ZCode Agents and receives their combined result');
  await request('stop'); shutdown = JSON.parse(await readFile(path.join(data, 'last-shutdown.json'), 'utf8')); assert.equal(shutdown.confirmed, true); assert.equal(shutdown.exitCode, 0);
  const machine = (await readFile(path.join(data, 'machine-id'), 'utf8')).trim(), key = createHash('sha256').update(machine).digest('hex').slice(0, 24);
  const db = new DatabaseSync(path.join(data, 'orchestration', key, 'operations.sqlite3'), { readOnly: true });
  try {
    assert.equal(db.prepare('SELECT COUNT(*) AS total FROM operations').get().total,1);
    const rows = db.prepare('SELECT requester_session_id,state,items_json,completion_json FROM operations WHERE operation_id=?').all(operationId);
    assert.equal(rows.length, 1); assert.equal(rows[0].requester_session_id, sessionId); assert.equal(rows[0].state, 'finished');
    assert.equal(JSON.parse(rows[0].items_json).length, 2);
    const completion = JSON.parse(rows[0].completion_json); assert.equal(completion.type, 'result');
    for (let i = 0; i < 2; i++) assert.ok(JSON.stringify(completion).includes(`CHILD_${i} marker=${marker} value=${i ? 8 : 6}`));
  } finally { db.close(); }
  checks.push('the durable operation has one matching parent, exactly two items and both actual child results');
  assert.equal((await request('start')).state, 'ready');
  const continuationId = randomUUID();
  await request('chatSend', { sessionId, turnId: continuationId, configId: agents[1].configId, model: agents[1].model, text: 'No tools. Continue this conversation: report the exact marker and total of the completed collaboration using CONTINUED_COLLAB marker=<previous marker> total=<previous total>. The values are in the prior conversation; do not invent them.' });
  const page = await waitReply(`CONTINUED_COLLAB marker=${marker} total=14`), turns = [...page.turns], cursors = new Set(); let cursor = page.cursor;
  while (cursor) { assert.ok(!cursors.has(cursor)); cursors.add(cursor); const older = await request('chatRead', { sessionId, cursor }); turns.unshift(...older.turns); cursor = older.cursor; }
  for (const id of [turnId, continuationId]) assert.equal(turns.filter(turn => turn.id === id).length, 1);
  assert.equal(page.meta.segments, 2);
  checks.push('after confirmed restart a different real Agent inherits the marker and result without the new input supplying them');
  privateHistory = [];
  for (const [agent, owned, original] of [['qoder', 'qoder-cn/projects', '.qoder-cn/projects'], ['deepseek', 'deepseek/sessions', '.dsh/sessions'], ['zcode', 'zcode/.zcode/cli/rollout', '.zcode/cli/rollout']]) {
    const root = path.join(data, 'desktop-agent-homes', owned), files = [];
    async function walk(dir) { for (const entry of await readdir(dir, { withFileTypes: true })) { assert.ok(!entry.isSymbolicLink(), 'History must remain private'); const file = path.join(dir, entry.name); if (entry.isDirectory()) await walk(file); else if (entry.isFile()) files.push(file); } }
    await walk(root); assert.ok(files.length, agent + ' private history missing');
    for (const file of files) await assert.rejects(access(path.join(os.homedir(), original, path.relative(root, file))), { code: 'ENOENT' });
    privateHistory.push({ agent, privateFiles: files.length, newFilesAbsentFromNative: true });
  }
  const a = await stat(path.join(data, 'desktop-agent-homes/zcode/.zcode/cli/db/db.sqlite')), b = await stat(path.join(os.homedir(), '.zcode/cli/db/db.sqlite'));
  assert.ok(a.dev !== b.dev || a.ino !== b.ino);
  checks.push('all three real Agents write private history, corresponding files are absent from native clients and the ZCode session database is distinct');
  ok = true;
} catch (error) { failure = { kind: error.name, message: error.message.slice(0, 1200) }; }
finally {
  try { await request('stop'); shutdown = JSON.parse(await readFile(path.join(data, 'last-shutdown.json'), 'utf8')); }
  catch (error) { failure ??= { kind: error.name, message: ('Stop receipt unavailable: ' + error.message).slice(0, 1200) }; }
  finally {
    child.stdin.end();
    try { assert.equal((await exited)[0], 0); }
    catch (error) { failure ??= { kind: error.name, message: ('Owned bridge exit: ' + error.message).slice(0, 1200) }; }
  }
}
// Teardown assertions record failures instead of throwing: the evidence file
// must always land, even when the run died before its first stop.
try {
  assert.equal(shutdown?.confirmed, true); assert.equal(shutdown?.exitCode, 0);
  for (const [name, sha] of Object.entries(runtimeSha256)) assert.equal(await hash(path.join(runtime, name)), sha);
} catch (error) { failure ??= { kind: error.name, message: error.message.slice(0, 1200) }; }
if (failure) ok = false;
await mkdir(path.dirname(reportPath), { recursive: true });
const report = { ok, liveRequested: true, realModelCalls: ok ? true : null, syntheticTaskContents: true, testedAt: new Date().toISOString(), data, agents, sessionId, operationId, checks, privateHistory, refusedPermission, singleUseDelegationPermissions:approved.size, failure, shutdown: { confirmed: shutdown?.confirmed ?? false, exitCode: shutdown?.exitCode ?? null }, runtimeSha256, limits: ['Three real providers; no Codex calls and no four-provider acceptance claim.', 'Single-use approvals only for the two named builtin delegation tools in fresh private data; no generic grants, file tool approvals, original project changes or native-history cleanup.'] };
await writeFile(reportPath, JSON.stringify(report, null, 2), { flag: 'wx' }); console.log(JSON.stringify(report));
if (!ok) process.exitCode = 1;
