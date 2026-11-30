import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { mkdtemp, mkdir, writeFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { ProjectReview } from '../runtime/project-review.mjs';
const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), root = path.join(desktop, 'runtime-dist');
const fixture = await mkdtemp(path.join(os.tmpdir(), 'studio-parallel-acp-')), data = path.join(fixture, 'data'), native = path.join(fixture, 'native');
const capture = path.join(fixture, 'prompts.jsonl'), gate = path.join(fixture, 'release');
await mkdir(data); await mkdir(native); await writeFile(capture, ''); await writeFile(gate, '');
const projectPath = path.join(fixture, 'project'); await mkdir(projectPath);
const git = new ProjectReview({ dataDir: data, projects: async () => [], addProject: async () => [] });
await git.command(projectPath, ['init']);
await git.command(projectPath, ['config', 'user.name', 'Synthetic']);
await git.command(projectPath, ['config', 'user.email', 'synthetic@invalid.local']);
await writeFile(path.join(projectPath, 'baseline.txt'), 'baseline');
await git.command(projectPath, ['add', 'baseline.txt']);
await git.command(projectPath, ['commit', '-m', 'Synthetic baseline']);
const base = await git.command(projectPath, ['rev-parse', 'HEAD']);
const child = spawn(path.join(root, 'node.exe'), [path.join(root, 'bridge.mjs')], { env: { ...process.env, LODY_DATA_DIR: data, AGENT_STUDIO_NATIVE_HOME: native }, windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] });
const exited = once(child, 'exit'), pending = new Map(); let sequence = 0;
createInterface({ input: child.stdout }).on('line', (line) => { let value; try { value = JSON.parse(line); } catch { return; } const entry = pending.get(value.id); if (!entry) return; pending.delete(value.id); clearTimeout(entry.timer); value.ok ? entry.resolve(value.result) : entry.reject(Error(value.error)); });
child.on('exit', () => { for (const entry of pending.values()) { clearTimeout(entry.timer); entry.reject(Error('Fixture bridge exited')); } pending.clear(); });
async function until(predicate, label) {
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    const value = await predicate();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  throw Error('Synthetic parallel task did not reach expected boundary: ' + label);
}
function request(action, payload) { return new Promise((resolve, reject) => { const id = ++sequence, timer = setTimeout(() => { pending.delete(id); reject(Error(`Timeout ${action}`)); }, 120000); pending.set(id, { resolve, reject, timer }); child.stdin.write(`${JSON.stringify({ id, action, payload })}\n`); }); }
const checks = [];
try {
  assert.equal((await request('start')).state, 'ready');
  const project = (await request('addProject', { path: projectPath })).find((row) => row.name === 'project');
  assert.ok(project);
  const agents = [];
  for (const role of ['planner', 'one', 'two', 'reviewer']) agents.push(await request('chatAddAgent', { name: `Synthetic ${role}`, agentType: 'codex', cliType: 'custom', customAcp: { command: path.join(root, 'node.exe'), args: [path.join(desktop, 'tests/fixtures/parallel-acp.mjs'), role, capture, gate] } }));
  const [lead, one, two, reviewer] = agents;
  const probe = await request('chatRefresh', { configId: one.id });
  assert.ok(probe.models?.some((row) => row.id === 'synthetic-local'), 'the isolated ACP branch declares a model');
  const setup = { action: 'start', projectId: project.id, leadId: lead.id, participants: [one.id, two.id, reviewer.id], execution: 'parallel', notes: 'SYNTHETIC_SHARED_NOTE', models: { [one.id]: 'synthetic-local' } };
  const badId = randomUUID();
  await request('collaboration', { ...setup, id: badId, goal: 'SYNTHETIC_MISSING_REVIEWER' });
  const invalid = await until(async () => (await request('collaboration', { action: 'list', id: badId })).run.error, 'missing reviewer is reported');
  assert.match(invalid, /汇总审阅/);
  assert.equal((await request('parallel', { action: 'list' })).runs.length, 0);
  await request('collaboration', { action: 'end', id: badId });
  checks.push('an incomplete plan remains in the planning conversation and starts no branches');

  const id = randomUUID();
  const payload = { ...setup, id, goal: 'SYNTHETIC_AUTO_PARALLEL_GOAL' };
  const snapshot = await request('collaboration', payload);
  assert.equal(snapshot.run?.state, 'planning', 'parallel execution enters planning');
  await until(async () => {
    const run = (await request('collaboration', { action: 'list', id })).run;
    if (run.error) throw Error(run.error);
    return run.handedOff;
  }, 'the finished plan hands off to one parallel task');
  const final = await until(async () => {
    const { run } = await request('parallel', { action: 'list', id });
    if (run?.error && run.state === 'paused') throw Error(run.error);
    return run?.state === 'completed' && run;
  }, 'the two branches and reviewer finish');
  assert.equal(final.id, id);
  assert.equal(final.planTurnId, snapshot.run.planTurnId);
  assert.equal(final.steps.find((step) => step.configId === one.id).model, 'synthetic-local');
  assert.equal(final.reviewer.configId, reviewer.id);
  assert.equal(final.context.text, setup.notes);
  const rows = (await readFile(capture, 'utf8')).trim().split('\n').map(JSON.parse).filter((row) => row.prompt.includes(payload.goal));
  assert.deepEqual(rows.map((row) => row.role).sort(), ['one', 'planner', 'reviewer', 'two']);
  assert.ok(rows.find((row) => row.role === 'planner').prompt.includes('[reviewer=Agent名称]'));
  assert.equal(new Set(rows.filter((row) => row.role !== 'planner').map((row) => row.cwd)).size, 3);
  checks.push('the planned branches and reviewer execute in three isolated worktrees with the chosen model and notes');
  const audit = await request('parallel', { action: 'review', id });
  const inputs = { id, expectedTurnId: final.reviewer.turnId, tree: audit.review.tree };
  await request('parallel', { action: 'accept', ...inputs });
  const delivery = await request('parallel', { action: 'deliver', ...inputs, deliveryId: randomUUID() });
  assert.match(await readFile(path.join(delivery.folder, 'changes.patch'), 'utf8'), /verified.txt/);
  assert.equal(await git.command(projectPath, ['rev-parse', 'HEAD']), base);
  assert.equal(await git.command(projectPath, ['status', '--porcelain']), '');
  checks.push('explicit acceptance exports the reviewed tree while leaving the original Git project untouched');

  await request('stop'); await request('start');
  assert.equal((await request('collaboration', payload)).run.handedOff, true);
  const restored = await request('parallel', { action: 'list', id });
  assert.equal(restored.runs.length, 1);
  assert.equal(restored.run.planTurnId, final.planTurnId);
  checks.push('restart reloads the handoff receipt and resubmitting the same task does not create new work');
  await request('stop');
  console.log(JSON.stringify({ ok: true, realModelCalls: false, checks, fixture }));
} catch (error) { console.log(JSON.stringify({ ok: false, checks, error: String(error) })); process.exitCode = 1; }
finally { child.stdin.end(); await Promise.race([exited, new Promise((r) => setTimeout(r, 15000))]); child.kill(); }
