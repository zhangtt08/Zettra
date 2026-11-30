import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm, mkdir, rmdir, rename } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { Collaboration } from '../runtime/collaboration.mjs';

const plan = () => ({ action: 'start', id: randomUUID(), goal: 'Synthetic shared objective', projectId: 'synthetic-project', steps: [
  { configId: 'analyst', instruction: 'Analyze the fixture without modifying unrelated files' },
  { configId: 'reviewer', model: 'synthetic-model', instruction: 'Use the analysis and validate the result' },
] });
async function fixture(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'studio-collaboration-'));
  const turns = [], inputs = [], accepted = new Set(); let status = 'idle';
  const author = {
    catalog: async () => [{ id: 'analyst', supported: true }, { id: 'reviewer', supported: true }],
    send: async (input) => {
      if (accepted.has(input.turnId)) return { alreadyAccepted: true };
      accepted.add(input.turnId); inputs.push(input); status = 'running';
      turns.push({ id: input.turnId, role: 'user', status: 'handled', items: [{ type: 'text', text: input.text }] });
    },
    read: async () => ({ turns: structuredClone(turns), meta: { status: { type: status } } }),
  };
  const options = { dataDir, client: async () => author };
  const runner = new Collaboration(options); await runner.start();
  t.after(async () => { await runner.stop(); const target = path.resolve(dataDir); assert.equal(path.dirname(target), path.resolve(os.tmpdir())); assert.ok(path.basename(target).startsWith('studio-collaboration-')); await rm(target, { recursive: true, force: true }); });
  return { runner, options, author, turns, inputs, dataDir,
    complete() { turns.push({ id: randomUUID(), role: 'assistant', userTurnId: inputs.at(-1).turnId, finished: true, items: [{ type: 'text', text: 'SYNTHETIC_RESULT' }] }); status = 'idle'; },
  };
}

test('two Agents relay one goal, project and conversation, advancing only after a completed result', async (t) => {
  const f = await fixture(t), p = plan();
  const profile = await f.runner.projectContext.get(p.projectId);
  await f.runner.projectContext.save(p.projectId, 0, { ...profile.fields, decisions: 'RELAY_PROJECT_V1' });
  await f.runner.request(p); await f.runner.tick(); await f.runner.tick();
  await f.runner.projectContext.save(p.projectId, 1, { ...profile.fields, decisions: 'RELAY_PROJECT_V2' });
  assert.equal(f.inputs.length, 1); assert.equal(f.runner.snapshot().run.index, 0);
  f.complete(); await f.runner.tick(); await f.runner.tick();
  assert.equal(f.inputs.length, 2); assert.deepEqual(f.inputs.map((input) => input.configId), ['analyst', 'reviewer']);
  assert.ok(f.inputs.every((input) => input.text.includes('RELAY_PROJECT_V1') && !input.text.includes('RELAY_PROJECT_V2')));
  assert.equal(f.inputs[0].sessionId, f.inputs[1].sessionId);
  assert.ok(f.inputs.every((input) => input.projectId === p.projectId && input.text.includes(p.goal)));
  assert.notEqual(f.inputs[0].turnId, f.inputs[1].turnId);
  f.complete(); await f.runner.tick(); await f.runner.tick();
  assert.equal(f.runner.snapshot().run.state, 'completed'); assert.equal(f.inputs.length, 2);
  const stored = JSON.parse(await readFile(f.runner.file, 'utf8'));
  assert.equal(stored.runs[0].steps[1].phase, 'completed'); assert.ok(!JSON.stringify(stored).includes('SYNTHETIC_RESULT'));
  await f.runner.request(p); assert.equal(f.runner.snapshot().runs.length, 1);
});

test('pause never cancels the current turn; resume and restart retain the accepted input identity', async (t) => {
  const f = await fixture(t), p = plan();
  await f.runner.request(p); await f.runner.tick();
  await f.runner.request({ action: 'pause', id: p.id }); f.complete(); await f.runner.tick();
  assert.equal(f.runner.snapshot().run.index, 0); assert.equal(f.inputs.length, 1);
  await f.runner.stop();
  const restarted = new Collaboration(f.options); await restarted.start();
  assert.equal(restarted.snapshot().run.state, 'paused'); await restarted.tick(); assert.equal(f.inputs.length, 1);
  await restarted.request({ action: 'resume', id: p.id }); await restarted.tick(); await restarted.tick();
  assert.equal(f.inputs.length, 2); assert.equal(f.inputs[0].sessionId, f.inputs[1].sessionId); await restarted.stop();
});

test('permissions and unfinished assistants prevent advancement; cancellation requires an explicit retry', async (t) => {
  const f = await fixture(t), p = plan(); await f.runner.request(p); await f.runner.tick();
  f.turns.push({ id: randomUUID(), role: 'assistant', userTurnId: f.inputs[0].turnId, finished: false, items: [{ type: 'tool_call', permissionRequest: { requestId: 'approval' } }] });
  await f.runner.tick(); assert.equal(f.runner.snapshot().run.waiting, true); assert.equal(f.inputs.length, 1);
  f.turns[0].status = 'canceled'; await f.runner.tick();
  assert.equal(f.runner.snapshot().run.state, 'paused'); assert.equal(f.runner.snapshot().run.steps[0].phase, 'failed');
  await f.runner.tick(); assert.equal(f.inputs.length, 1);
  await f.runner.request({ action: 'resume', id: p.id }); await f.runner.tick();
  assert.equal(f.inputs.length, 2); assert.equal(f.inputs[1].configId, 'analyst'); assert.notEqual(f.inputs[0].turnId, f.inputs[1].turnId);
});

test('a send with an unknown receipt retries the same durable input without creating another inference', async (t) => {
  const f = await fixture(t), p = plan(), send = f.author.send; let lost = true;
  f.author.send = async (input) => { const result = await send(input); if (lost) { lost = false; throw new Error('Synthetic lost receipt'); } return result; };
  await f.runner.request(p); await f.runner.tick();
  assert.equal(f.runner.snapshot().run.state, 'paused'); assert.equal(f.inputs.length, 1);
  const turnId = f.runner.snapshot().run.steps[0].turnId;
  await f.runner.request({ action: 'resume', id: p.id }); await f.runner.tick();
  assert.equal(f.inputs.length, 1); assert.equal(f.runner.snapshot().run.steps[0].turnId, turnId); assert.equal(f.runner.snapshot().run.steps[0].phase, 'running');
});

test('unresolved current-step permission prevents advancement even when completion metadata is idle', async (t) => {
  const f = await fixture(t); await f.runner.request(plan()); await f.runner.tick(); f.complete();
  f.turns.at(-1).items.push({ type: 'tool_call', permissionRequest: { requestId: 'unresolved' } });
  await f.runner.tick(); assert.equal(f.runner.snapshot().run.index, 0); assert.equal(f.runner.snapshot().run.waiting, true);
  f.turns.at(-1).items.at(-1).permissionRequest.outcome = { outcome: 'selected', optionId: 'allow_once' };
  await f.runner.tick(); assert.equal(f.runner.snapshot().run.index, 1);
});

test('stop fences a held read, and restarting never dispatches a persisted running relay automatically', async (t) => {
  const f = await fixture(t), p = plan(); await f.runner.request(p); await f.runner.tick(); f.complete();
  let release, entered; const waiting = new Promise((resolve) => { entered = resolve; });
  const read = f.author.read; f.author.read = async () => { entered(); await new Promise((resolve) => { release = resolve; }); return read(); };
  const pending = f.runner.tick(); await waiting; await f.runner.stop(); release(); await pending;
  assert.equal(f.runner.snapshot().run.state, 'paused'); assert.equal(f.runner.snapshot().run.index, 0); assert.equal(f.inputs.length, 1);
  const raw = JSON.parse(await readFile(f.runner.file, 'utf8')); raw.runs[0].state = 'running'; await writeFile(f.runner.file, JSON.stringify(raw));
  const restarted = new Collaboration(f.options); await restarted.start(); await restarted.tick();
  assert.equal(restarted.snapshot().run.state, 'paused'); assert.equal(f.inputs.length, 1); await restarted.stop();
});

test('interrupted planning is fenced until explicit resume and reuses an accepted plan', async (t) => {
  const f = await fixture(t);
  const p = { action: 'start', id: randomUUID(), leadId: 'analyst', goal: 'Plan the fixture' };
  await f.runner.request(p); await f.runner.tick();
  assert.equal(f.runner.active, true);
  const original = f.inputs[0];
  f.complete();
  f.turns.at(-1).items[0].text = '###PLAN###\n1. [agent=analyst] Inspect\n2. [agent=reviewer] Verify\n###END###';
  await f.runner.stop();
  const restarted = new Collaboration(f.options); await restarted.start();
  try {
    await restarted.tick();
    assert.equal(restarted.active, false);
    assert.equal(restarted.snapshot().run.state, 'planning');
    assert.match(restarted.snapshot().run.error, /核对执行对话/);
    assert.equal(f.inputs.length, 1);
    await restarted.request({ action: 'resume', id: p.id });
    await restarted.tick(); await restarted.tick();
    assert.equal(restarted.snapshot().run.planTurnId, original.turnId);
    assert.equal(restarted.snapshot().run.state, 'running');
    assert.equal(f.inputs.length, 2);
    assert.match(f.inputs[1].text, /当前步骤/);
  } finally { await restarted.stop(); }
});

test('provider failure and unexpected human input pause only the owning relay and preserve its conversation', async (t) => {
  const f = await fixture(t), p = plan(); await f.runner.request(p); await f.runner.tick(); f.complete();
  f.turns.push({ id: randomUUID(), role: 'user', status: 'handled' });
  await f.runner.tick(); assert.equal(f.runner.snapshot().run.state, 'paused'); assert.match(f.runner.snapshot().run.error, /额外输入/);
  await f.runner.request({ action: 'resume', id: p.id }); await f.runner.tick(); await f.runner.tick();
  assert.equal(f.inputs.length, 2);
  f.turns.push({ id: randomUUID(), role: 'system', items: [{ type: 'system_notice', name: 'chat_failed' }] });
  await f.runner.tick(); assert.equal(f.runner.snapshot().run.steps[1].phase, 'failed'); assert.equal(f.runner.snapshot().run.state, 'paused');
  await f.runner.request({ action: 'end', id: p.id }); await f.runner.tick();
  assert.equal(f.runner.snapshot().run.state, 'ended'); assert.equal(f.inputs.length, 2);
});

test('read errors retain the current step; strict requests and unavailable Agents never dispatch', async (t) => {
  const f = await fixture(t), p = plan();
  await assert.rejects(f.runner.request({ ...p, arbitrary: true }));
  await assert.rejects(f.runner.request({ ...p, steps: [p.steps[0], p.steps[0]] }));
  await assert.rejects(f.runner.request({ ...p, steps: [p.steps[0], { ...p.steps[1], configId: 'unavailable' }] }));
  await f.runner.request(p); await f.runner.tick();
  f.author.read = async () => { throw new Error('Synthetic read failure'); };
  await f.runner.tick(); assert.equal(f.runner.snapshot().run.state, 'paused'); assert.equal(f.runner.snapshot().run.index, 0);
  await assert.rejects(f.runner.request({ ...p, goal: 'different' })); assert.equal(f.inputs.length, 1);
});

test('corrupt stored collaboration data remains unchanged', async (t) => {
  const f = await fixture(t); await writeFile(f.runner.file, '{invalid synthetic state');
  const broken = new Collaboration(f.options);
  await assert.rejects(broken.request({ action: 'list' }));
  assert.equal(await readFile(f.runner.file, 'utf8'), '{invalid synthetic state'); assert.equal(f.inputs.length, 0);
});

test('a persistence failure reports the stopped relay before any unrecorded input can be dispatched', async (t) => {
  const f = await fixture(t); await f.runner.request(plan());
  const backup = `${f.runner.file}.preserved`; await rename(f.runner.file, backup); await mkdir(f.runner.file);
  let observe; const failed = new Promise((resolve) => { observe = resolve; });
  f.runner.emit = (event) => { if (event.error) observe(event); };
  try {
    t.mock.timers.tick(1500); const event = await failed;
    assert.equal(event.run.state, 'paused'); assert.match(event.error, /保存/);
    assert.equal(f.inputs.length, 0); assert.equal(f.runner.enabled, false);
    assert.equal(JSON.parse(await readFile(backup, 'utf8')).runs[0].steps[0].phase, 'queued');
  } finally { await rmdir(f.runner.file); await rename(backup, f.runner.file); }
});

const assignments = (run) => run.steps.map(({ configId, model, instruction }) => ({ configId, ...(model ? { model } : {}), instruction }));
test('paused edits retain submitted work and conversation identity while changing only unsubmitted assignments', async (t) => {
  const f = await fixture(t), p = plan(); p.steps.push({ configId: 'analyst', instruction: 'Final synthesis' }); await f.runner.request(p); await f.runner.tick();
  f.complete(); await f.runner.tick(); await f.runner.request({ action: 'pause', id: p.id });
  const original = f.runner.snapshot().run, expectedSteps = assignments(original), steps = structuredClone(expectedSteps);
  steps[1].instruction = 'Revised validation using the same prior result';
  steps[1].model = 'synthetic-revised-model'; steps[2].configId = 'reviewer';
  const expectedTurnIds = original.steps.map((step) => step.turnId);
  const changed = await f.runner.request({ action: 'edit', id: p.id, expectedTurnIds, steps });
  assert.equal(changed.run.sessionId, original.sessionId); assert.deepEqual(changed.run.steps[0], original.steps[0]);
  assert.notEqual(changed.run.steps[1].turnId, original.steps[1].turnId); assert.equal(changed.run.state, 'paused');
  assert.equal(changed.run.steps[2].configId, 'reviewer'); assert.notEqual(changed.run.steps[2].turnId, original.steps[2].turnId);
  const stable = changed.run.steps[1].turnId; await f.runner.request({ action: 'edit', id: p.id, expectedTurnIds, steps });
  assert.equal(f.runner.snapshot().run.steps[1].turnId, stable);
  await f.runner.request({ action: 'resume', id: p.id }); await f.runner.tick();
  assert.ok(f.inputs[1].text.includes(steps[1].instruction)); assert.equal(f.inputs[0].sessionId, f.inputs[1].sessionId);
  assert.equal(f.inputs[1].model, 'synthetic-revised-model'); f.complete(); await f.runner.tick(); await f.runner.tick();
  assert.equal(f.inputs[2].configId, 'reviewer'); assert.equal(f.inputs[2].sessionId, original.sessionId);
});

test('stale edits, submitted-step rewrites and unavailable Agents leave saved work unchanged', async (t) => {
  const f = await fixture(t), p = plan(); await f.runner.request(p); await f.runner.tick(); await f.runner.request({ action: 'pause', id: p.id });
  const run = f.runner.snapshot().run, expectedSteps = assignments(run);
  const request = (steps) => f.runner.request({ action: 'edit', id: p.id, expectedTurnIds: run.steps.map((step) => step.turnId), steps });
  await assert.rejects(request([{ ...expectedSteps[0], instruction: 'Rewrite a sent input' }, expectedSteps[1]]), /已提交/);
  await assert.rejects(request([expectedSteps[0], { ...expectedSteps[1], configId: 'unavailable' }]), /已接入/);
  const wanted = [expectedSteps[0], { ...expectedSteps[1], instruction: 'Changed queued step' }]; await request(wanted);
  await assert.rejects(request([expectedSteps[0], { ...expectedSteps[1], instruction: 'Stale overwrite' }]), /已变化/);
  assert.equal(f.runner.snapshot().run.steps[0].turnId, run.steps[0].turnId);
  assert.equal(f.runner.snapshot().run.steps[1].instruction, wanted[1].instruction); assert.equal(f.inputs.length, 1);
});

test('six long Chinese assignments remain editable within the desktop IPC frame without duplicating their text', async (t) => {
  const f = await fixture(t), p = plan();
  p.steps = Array.from({ length: 6 }, (_, index) => ({ configId: index % 2 ? 'reviewer' : 'analyst', instruction: '中'.repeat(2000) }));
  await f.runner.request(p); await f.runner.request({ action: 'pause', id: p.id });
  const run = f.runner.snapshot().run, steps = assignments(run); steps[5].instruction = '文'.repeat(2000);
  const payload = { action: 'edit', id: p.id, expectedTurnIds: run.steps.map((step) => step.turnId), steps };
  assert.ok(Buffer.byteLength(JSON.stringify({ id: Number.MAX_SAFE_INTEGER, action: 'collaboration', payload })) + 1 <= 65536);
  const edited = await f.runner.request(payload); assert.equal(edited.run.steps[5].instruction, steps[5].instruction);
  assert.equal(edited.run.state, 'paused'); assert.equal(f.inputs.length, 0);
});

test('results read all owned pages, deduplicate overlap and expose only matching visible assistant text', async (t) => {
  const f = await fixture(t), p = plan(); await f.runner.request(p); await f.runner.tick(); f.complete(); await f.runner.tick();
  const input = f.inputs[0], reply = { ...f.turns[1], agent: { configId: 'analyst', name: 'Synthetic analyst' }, items: [{ type: 'text', text: 'VISIBLE_RESULT' }, { type: 'reasoning', text: 'HIDDEN_REASONING' }, { type: 'tool_call', text: 'HIDDEN_TOOL' }] };
  f.author.read = async ({ cursor }) => cursor ? { turns: [f.turns[0], reply], cursor: null } : { turns: [reply, { id: randomUUID(), role: 'assistant', userTurnId: randomUUID(), items: [{ type: 'text', text: 'UNRELATED_RESULT' }] }], cursor: 'older' };
  const before = await readFile(f.runner.file, 'utf8');
  const result = await f.runner.request({ action: 'results', id: p.id });
  assert.equal(result.steps[0].text, 'VISIBLE_RESULT'); assert.equal(result.steps[0].agentName, 'Synthetic analyst');
  assert.equal(result.steps[0].turnId, input.turnId); assert.equal(result.steps[1].text, '');
  assert.ok(!JSON.stringify(result).includes('HIDDEN_') && !JSON.stringify(result).includes('UNRELATED_RESULT'));
  assert.equal(await readFile(f.runner.file, 'utf8'), before); assert.equal(f.inputs.length, 1);
});

test('results reject looping cursors and wrong Agent provenance, and bound text at complete Unicode characters', async (t) => {
  const f = await fixture(t), p = plan(); await f.runner.request(p); await f.runner.tick();
  const reply = { id: randomUUID(), role: 'assistant', userTurnId: f.inputs[0].turnId, agent: { configId: 'reviewer' }, items: [{ type: 'text', text: 'WRONG_SOURCE' }] };
  f.author.read = async () => ({ turns: [reply], cursor: null });
  await assert.rejects(f.runner.request({ action: 'results', id: p.id }), /来源/);
  reply.agent.configId = 'analyst'; reply.items[0].text = 'x'.repeat(15999) + '😀尾部';
  const result = await f.runner.request({ action: 'results', id: p.id });
  assert.equal(result.steps[0].truncated, true); assert.equal(result.steps[0].text, 'x'.repeat(15999));
  f.author.read = async () => ({ turns: [], cursor: 'loop' });
  await assert.rejects(f.runner.request({ action: 'results', id: p.id }), /分页/);
  assert.equal(f.runner.snapshot().run.state, 'running'); assert.equal(f.inputs.length, 1);
});

test('results are isolated from unrelated progress but reject changes to their own assignments', async (t) => {
  const f = await fixture(t), p = plan(); await f.runner.request(p); await f.runner.tick(); f.complete(); await f.runner.tick();
  await f.runner.request({ action: 'pause', id: p.id });
  const read = f.author.read; let release, entered;
  let waiting = new Promise((resolve) => { entered = resolve; });
  f.author.read = async () => { entered(); await new Promise((resolve) => { release = resolve; }); return read(); };
  const independent = f.runner.request({ action: 'results', id: p.id }); await waiting;
  await f.runner.request(plan()); release(); assert.ok((await independent).steps[0].text.includes('SYNTHETIC_RESULT'));
  waiting = new Promise((resolve) => { entered = resolve; });
  const stale = f.runner.request({ action: 'results', id: p.id }); await waiting;
  const expectedSteps = assignments(f.runner.snapshot(p.id).run), steps = structuredClone(expectedSteps); steps[1].instruction = 'New pending assignment';
  await f.runner.request({ action: 'edit', id: p.id, expectedTurnIds: f.runner.snapshot(p.id).run.steps.map((step) => step.turnId), steps }); release();
  await assert.rejects(stale, /进度已变化/);
});
