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
await mkdir(data); await mkdir(native); await writeFile(capture, '');
const projectPath = path.join(fixture, 'project'); await mkdir(projectPath);
const git = new ProjectReview({ dataDir: data, projects: async () => [], addProject: async () => [] });
await git.command(projectPath, ['init']);
await git.command(projectPath, ['config', 'user.name', 'Synthetic']);
await git.command(projectPath, ['config', 'user.email', 'synthetic@invalid.local']);
await git.command(projectPath, ['commit', '--allow-empty', '-m', 'Synthetic baseline']);
const child = spawn(path.join(root, 'node.exe'), [path.join(root, 'bridge.mjs')], { env: { ...process.env, LODY_DATA_DIR: data, AGENT_STUDIO_NATIVE_HOME: native }, windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] });
const exited = once(child, 'exit'), pending = new Map(); let sequence = 0;
createInterface({ input: child.stdout }).on('line', (line) => { const value = JSON.parse(line), entry = pending.get(value.id); if (!entry) return; pending.delete(value.id); clearTimeout(entry.timer); value.ok ? entry.resolve(value.result) : entry.reject(Error(value.error)); });
child.on('exit', () => { for (const entry of pending.values()) { clearTimeout(entry.timer); entry.reject(Error('Fixture bridge exited')); } pending.clear(); });
function request(action, payload) { return new Promise((resolve, reject) => { const id = ++sequence, timer = setTimeout(() => { pending.delete(id); reject(Error(`Timeout ${action}`)); }, 90000); pending.set(id, { resolve, reject, timer }); child.stdin.write(`${JSON.stringify({ id, action, payload })}\n`); }); }
async function untilFile(predicate) {
  const deadline = Date.now() + 90000;
  let lastError;
  while (Date.now() < deadline) {
    try { if (await predicate()) return; }
    catch (error) { if (!['ENOENT', 'EBUSY', 'EPERM'].includes(error.code) && !(error instanceof SyntaxError)) lastError = error; }
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  throw Error('Synthetic state did not reach expected boundary' + (lastError ? `: ${lastError}` : ''));
}
const checks = [];
try {
  assert.equal((await request('start')).state, 'ready');
  const project = (await request('addProject', { path: projectPath })).find((row) => row.name === 'project'); assert.ok(project);
  const agents = [];
  for (const role of ['planner', 'one', 'two', 'reviewer']) agents.push(await request('chatAddAgent', { name: `Synthetic ${role}`, agentType: 'codex', cliType: 'custom', customAcp: { command: path.join(root, 'node.exe'), args: [path.join(desktop, 'tests/fixtures/parallel-acp.mjs'), role, capture, gate] } }));
  const planner = agents.find((row) => row.name === 'Synthetic planner');
  const one = agents.find((row) => row.name === 'Synthetic one'), two = agents.find((row) => row.name === 'Synthetic two');
  // 自动分工：自然语言目标 + 参与者（不含 planner，planner 只负责拆解）→ 引擎筹划 → 派发。
  const id = randomUUID();
  const goal = 'SYNTHETIC_AUTO_PARALLEL_GOAL';
  const participants = [one.id, two.id, agents.find((row) => row.name === 'Synthetic reviewer').id];
  await assert.rejects(request('parallel', { action: 'start', id, projectId: project.id, goal, plan: { instruction: goal, participants } }), /无效的并行请求/);
  assert.equal((await request('parallel', { action: 'list' })).runs.length, 0);
  const snapshot = await request('collaboration', { action: 'start', id, projectId: project.id, goal, leadId: planner.id, participants, execution: 'parallel' });
  assert.equal(snapshot.run.state, 'planning', 'auto start enters the planning state');
  checks.push('auto start accepts a natural-language goal and enters planning');
  // planner 收到筹划 prompt（含 ###PLAN### 与目标）
  await untilFile(async () => (await readFile(capture, 'utf8')).trim().split('\n').filter(Boolean).some((row) => { const entry = JSON.parse(row); return entry.role === 'planner' && entry.prompt.includes('###PLAN###') && entry.prompt.includes(goal); }));
  checks.push('the lead receives the planning prompt carrying the natural-language goal');
  // 释放分支 gate：planner 返回计划 → 引擎解析 → preparing → 两分支并行派发（写入各自 worktree）
  await writeFile(gate, 'release');
  const readBranches = async () => (await readFile(capture, 'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse).filter((row) => ['one', 'two'].includes(row.role));
  await untilFile(async () => new Set((await readBranches()).map((row) => row.role)).size === 2);
  const branchPrompts = await readBranches();
  assert.ok(branchPrompts.every((row) => row.prompt.includes('SYNTHETIC_AUTO_PARALLEL_GOAL')), 'branches carry the shared goal');
  assert.ok(branchPrompts.every((row) => row.cwd.includes('desktop-worktrees')), 'planned lanes keep isolated worktrees');
  checks.push('the parsed plan dispatches two independent branches with the shared goal');
  const final = await request('parallel', { action: 'list', id });
  assert.equal(final.run.planTurnId, snapshot.run.planTurnId);
  assert.equal(final.run.steps.length, 2);
  assert.ok(final.run.reviewer?.configId, 'the planned reviewer is bound');
  checks.push('planning converts into two queued lanes and a planned reviewer');
  console.log(JSON.stringify({ ok: true, checks, fixture }));
  await request('stop');
} catch (error) {
  console.log(JSON.stringify({ ok: false, checks, error: String(error) }));
  process.exitCode = 1;
} finally { child.stdin.end(); await Promise.race([exited, new Promise((r) => setTimeout(r, 15000))]); child.kill(); }
