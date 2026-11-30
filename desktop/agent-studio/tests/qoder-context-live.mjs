// Real same-provider context/restart check; the cross-provider collaboration gate remains separate.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { access, mkdir, mkdtemp, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2), reportPath = args[1];
assert.ok(args.length === 2 && args[0] === '--live' && path.isAbsolute(reportPath || ''), 'Use --live <new-absolute-report.json>; this calls real Qoder models');
await access(reportPath).then(() => { throw Error('Preserve existing evidence'); }, error => { if (error.code !== 'ENOENT') throw error; });
const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), runtime = path.join(desktop, 'runtime-dist');
const hash = async file => createHash('sha256').update(await readFile(file)).digest('hex');
const runtimeSha256 = Object.fromEntries(await Promise.all(['node.exe', 'bridge.mjs', 'agent-presets.mjs', 'agent-homes.mjs', 'cli/index.js', 'cli/agent-studio-client.js'].map(async file => [file, await hash(path.join(runtime, file))])));
assert.equal(await hash(process.execPath), runtimeSha256['node.exe'], 'Use the staged production Node');
const parent = path.join(os.homedir(), 'AppData/Local/AgentStudioVerification'); await mkdir(parent, { recursive: true });
const data = await realpath(await mkdtemp(path.join(parent, 'studio-qoder-context-')));
const child = spawn(path.join(runtime, 'node.exe'), [path.join(runtime, 'bridge.mjs')], { env: { ...process.env, LODY_DATA_DIR: data, npm_config_cache: path.join(data, 'npm-cache') }, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
const exited = once(child, 'exit'), pending = new Map(); let next = 0;
child.stderr.resume(); child.stdin.on('error', () => {});
child.on('exit', () => { for (const row of pending.values()) { clearTimeout(row.timer); row.reject(Error('Owned bridge exited')); } pending.clear(); });
createInterface({ input: child.stdout }).on('line', line => {
  let message; try { message = JSON.parse(line); } catch { return; }
  const row = pending.get(message.id); if (!row) return;
  pending.delete(message.id); clearTimeout(row.timer); message.ok ? row.resolve(message.result) : row.reject(Error('Private RPC rejected: ' + row.action));
});
const request = (action, payload) => new Promise((resolve, reject) => {
  if (child.exitCode !== null || child.signalCode !== null) return reject(Error('Owned bridge already exited'));
  const id = ++next, timer = setTimeout(() => { pending.delete(id); reject(Error('Private RPC deadline: ' + action)); }, 180000);
  pending.set(id, { action, resolve, reject, timer }); child.stdin.write(JSON.stringify({ id, action, payload }) + '\n');
});
const sessionId = randomUUID(), ids = [randomUUID(), randomUUID(), randomUUID()];
const marker = 'AS_CONTEXT_' + randomUUID(), reserve = 'AS_RESERVE_' + randomUUID();
const checks = [], shutdowns = []; let ok = false, failure, stage = 'start', completedReplies = 0, configIds, snapshotSha256;
async function reply(turnId, expected) {
  const deadline = Date.now() + 150000;
  while (Date.now() < deadline) {
    const page = await request('chatRead', { sessionId });
    const items = page.turns.flatMap(turn => turn.items || []);
    assert.ok(!items.some(item => item.type === 'tool_call' || item.permissionRequest), 'No tools are authorized in this context check');
    assert.ok(!items.some(item => item.type === 'system_notice' && item.name === 'chat_failed'), 'Native model turn failed');
    assert.ok(!page.turns.some(turn => turn.id === turnId && ['failed', 'canceled', 'delivery_unknown'].includes(turn.status)), 'Input did not complete');
    const answer = page.turns.find(turn => turn.role === 'assistant' && turn.userTurnId === turnId && turn.finished);
    if (answer && page.meta.status?.type === 'idle') {
      assert.ok(answer.items.filter(item => item.type === 'text').map(item => item.text).join('\n').includes(expected), 'The visible reply did not retain the required context');
      completedReplies++; return page;
    }
    await delay(300);
  }
  throw Error('No completed visible context reply before deadline');
}
async function idleOwner() {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) { if ((await request('idleStatus')).idle) return; await delay(200); }
  throw Error('The private owner did not confirm idle');
}
async function stop() {
  await request('stop');
  const saved = JSON.parse(await readFile(path.join(data, 'last-shutdown.json'), 'utf8'));
  assert.equal(saved.confirmed, true); assert.equal(saved.exitCode, 0);
  shutdowns.push({ confirmed: true, exitCode: 0 });
}
try {
  assert.equal((await request('start')).state, 'ready');
  const first = await request('chatConnectAgent', { preset: 'qoder' });
  const { preferredAgentConfig } = await import('../runtime-dist/agent-presets.mjs');
  const template = await preferredAgentConfig({ preset: 'qoder' }, { dataDir: data, runtimeDir: runtime });
  const second = await request('chatAddAgent', { ...template, name: 'Qoder context receiver', env: { ...template.env, AGENT_STUDIO_VERIFICATION_ROLE: 'context-receiver' } });
  assert.notEqual(first.id, second.id); configIds = [first.id, second.id];
  for (const configId of configIds) { const probe = await request('chatRefresh', { configId }); assert.ok(!probe.error && !probe.authRequired && probe.models?.length); }
  const project = path.join(data, 'project'); await mkdir(project);
  const registered = (await request('addProject', { path: project })).find(row => path.resolve(row.path).toLowerCase() === path.resolve(project).toLowerCase()); assert.ok(registered?.id);
  stage = 'source-reply'; console.log(JSON.stringify({ stage }));
  await request('chatSend', { sessionId, turnId: ids[0], configId: first.id, projectId: registered.id, text: `Synthetic context check. No tools or files. Remember main marker ${marker} and reserve marker ${reserve}. Reply ONLY with the main marker. Do not print the reserve marker.` });
  await reply(ids[0], marker); await idleOwner();
  checks.push('the first real Qoder config completes a source turn in the private project');
  const nextInput = { sessionId, turnId: ids[1], configId: second.id, projectId: registered.id, text: 'No tools or files. From the inherited conversation reply ONLY with the main marker. Do not print the reserve marker.' };
  assert.ok(!nextInput.text.includes(marker) && !nextInput.text.includes(reserve));
  stage = 'handoff-reply'; console.log(JSON.stringify({ stage }));
  await request('chatSend', nextInput);
  const switched = await reply(ids[1], marker);
  assert.equal(switched.meta.id, sessionId); assert.equal(switched.meta.configId, second.id); assert.equal(switched.meta.projectId, registered.id); assert.equal(switched.meta.segments, 2);
  const visible = switched.turns.find(turn => turn.id === ids[1]); assert.equal(visible.items[0].text, nextInput.text);
  const count = switched.count; assert.equal((await request('chatSend', nextInput)).alreadyAccepted, true); assert.equal((await request('chatRead', { sessionId })).count, count);
  const indexes = (await readdir(path.join(data, 'desktop-conversations'))).filter(name => name.endsWith('.json')); assert.equal(indexes.length, 1);
  const segments = JSON.parse(await readFile(path.join(data, 'desktop-conversations', indexes[0]), 'utf8'))[sessionId]; assert.equal(segments.length, 2); assert.equal(segments[1].contextTurnId, ids[1]);
  const snapshot = path.join(data, 'desktop-conversations', segments[1].sessionId + '.context.md');
  const frozen = await readFile(snapshot, 'utf8'); assert.ok(frozen.includes(marker) && frozen.includes(reserve)); snapshotSha256 = await hash(snapshot);
  checks.push('a distinct real Qoder config inherits frozen context without repeating markers in the visible input; duplicate input identity dispatches no new turn');
  await idleOwner(); await stop();
  assert.equal((await request('start')).state, 'ready'); assert.equal((await request('chatRead', { sessionId })).meta.segments, 2);
  stage = 'restart-reply'; console.log(JSON.stringify({ stage }));
  await request('chatSend', { sessionId, turnId: ids[2], configId: second.id, projectId: registered.id, text: 'No tools or files. From the earlier conversation reply ONLY with the reserve marker, not the main marker. Do not invent a value.' });
  const restored = await reply(ids[2], reserve); assert.equal(restored.meta.id, sessionId); assert.equal(restored.meta.segments, 2);
  const turns = [...restored.turns], cursors = new Set(); let cursor = restored.cursor;
  while (cursor) { assert.ok(!cursors.has(cursor)); cursors.add(cursor); const page = await request('chatRead', { sessionId, cursor }); turns.unshift(...page.turns); cursor = page.cursor; }
  for (const id of ids) assert.equal(turns.filter(turn => turn.id === id).length, 1);
  assert.equal(await hash(snapshot), snapshotSha256);
  checks.push('confirmed engine restart retains the private conversation/project, distinct segment and an un-repeated reserve marker; all three input identities remain unique');
  ok = true;
} catch (error) { failure = { stage, kind: error.name, invariant: error.code === 'ERR_ASSERTION' ? error.message : undefined }; }
finally { try { await stop(); } finally { child.stdin.end(); assert.equal((await exited)[0], 0); } }
for (const [file, expected] of Object.entries(runtimeSha256)) assert.equal(await hash(path.join(runtime, file)), expected);
await mkdir(path.dirname(reportPath), { recursive: true });
const report = { ok, scope: 'two-qoder-configs-restart-context-only', data, sessionId, configIds, inputIds: ids, completedReplies, realModelCalls: completedReplies > 0 ? true : null, syntheticTaskContents: true, permissionsApproved: 0, checks, failure, snapshotSha256, shutdowns, runtimeSha256, testedAt: new Date().toISOString(), limits: ['Two real configs use the same Qoder backend/account with no model override; no cross-provider claim.', 'No tools or automatic delegation; the existing three-provider release gate is unchanged.', 'No Codex, DSH or ZCode dispatch, account changes, credential copies, native-history cleanup or fixture deletion.'] };
await writeFile(reportPath, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' }); console.log(JSON.stringify({ ok, reportPath, completedReplies, failure }));
if (!ok) process.exitCode = 1;
