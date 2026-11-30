// Real private Lody/ACP relay using two synthetic peers; never a live model.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { mkdir, mkdtemp, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID, createHash } from 'node:crypto';
import { existsSync, watch } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { Collaboration } from '../runtime/collaboration.mjs';
const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = process.env.ZETTRA_VERIFICATION_RUNTIME || path.join(desktop, 'runtime-dist');
const state = process.env.ZETTRA_VERIFICATION_ROOT || path.join(desktop, 'runtime/state/collaboration');
const hash = async file => createHash('sha256').update(await readFile(file)).digest('hex');
const runtimeSha256 = Object.fromEntries(await Promise.all(['bridge.mjs', 'collaboration.mjs', 'profile-backup.mjs', 'cli/index.js', 'cli/agent-studio-client.js'].map(async name => [name, await hash(path.join(root, name))])));
await mkdir(state, { recursive: true });
const fixture = await mkdtemp(path.join(state, 'studio-collaboration-acp-'));
const native = path.join(fixture, 'native-fixture'), data = path.join(fixture, 'engine'), capture = path.join(fixture, 'prompts.jsonl');
const gate = path.join(fixture, 'release-first-step');
const sentinels = [path.join(native, '.codex/sessions/preserved.jsonl'), path.join(native, '.dsh/sessions/preserved.jsonl'), path.join(fixture, 'unrelated-project/preserved.txt')];
for (const file of sentinels) { await mkdir(path.dirname(file), { recursive: true }); await writeFile(file, 'synthetic data: unchanged'); }
const child = spawn(path.join(root, 'node.exe'), [path.join(root, 'bridge.mjs')], { env: { ...process.env, LODY_DATA_DIR: data, AGENT_STUDIO_NATIVE_HOME: native }, windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] });
const exited = once(child, 'exit'), pending = new Map(), observers = new Set(); let sequence = 0;
createInterface({ input: child.stdout }).on('line', (line) => {
  const value = JSON.parse(line);
  if (value.event === 'collaboration') for (const observe of observers) observe(value.data);
  const reply = pending.get(value.id); if (!reply) return;
  pending.delete(value.id); clearTimeout(reply.timer); value.ok ? reply.resolve(value.result) : reply.reject(new Error(value.error));
});
child.on('exit', () => { for (const entry of pending.values()) { clearTimeout(entry.timer); entry.reject(new Error('Fixture bridge exited')); } pending.clear(); });
function request(action, payload) {
  return new Promise((resolve, reject) => {
    const id = ++sequence, timer = setTimeout(() => { pending.delete(id); reject(new Error(`Fixture timeout: ${action}`)); }, 60000);
    pending.set(id, { resolve, reject, timer }); child.stdin.write(`${JSON.stringify({ id, action, payload })}\n`);
  });
}
const checks = [];
const sourced = (prompt) => /<shared_sources>\n([\s\S]*?)\n<\/shared_sources>/.exec(prompt)?.[1].split('\n').filter(Boolean).map(JSON.parse) ?? [];
function untilRun(id, predicate, rejectPaused = true) {
  const promise = new Promise((resolve, reject) => {
    const finish = (error, run) => { clearTimeout(timer); observers.delete(observe); error ? reject(error) : resolve(run); };
    const observe = (snapshot) => { if (snapshot.run?.id !== id) return; if (predicate(snapshot.run)) finish(null, snapshot.run); else if (rejectPaused && snapshot.run.state === 'paused') finish(new Error(snapshot.run.error)); };
    const timer = setTimeout(() => finish(new Error('Synthetic relay did not reach its expected state')), 60000); timer.unref(); observers.add(observe);
  });
  promise.catch(() => {}); return promise;
}
function untilCaptured(goal) {
  return new Promise((resolve, reject) => {
    let done = false;
    const finish = (error) => { if (done) return; done = true; clearTimeout(timer); watcher.close(); error ? reject(error) : resolve(); };
    const timer = setTimeout(() => finish(new Error('Synthetic ACP input was not observed')), 60000);
    const watcher = watch(capture, () => { void check(); });
    watcher.on('error', finish);
    async function check() {
      try {
        const rows = (await readFile(capture, 'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse);
        if (rows.some(row => row.prompt.includes(goal))) finish();
      } catch (error) { if (!(error instanceof SyntaxError)) finish(error); }
    }
    void check();
  });
}
async function untilConversation(sessionId, predicate) {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    const page = await request('chatRead', { sessionId });
    if (predicate(page)) return page;
    await delay(100);
  }
  throw new Error('Synthetic handoff conversation did not settle');
}
try {
  assert.equal((await request('start')).state, 'ready');
  const projectPath = path.join(fixture, 'project'); await mkdir(projectPath);
  const projects = await request('addProject', { path: projectPath });
  const project = projects.find((row) => path.resolve(row.path).toLowerCase() === projectPath.toLowerCase()); assert.ok(project);
  const agents = [];
  for (const role of ['analyst', 'reviewer']) agents.push(await request('chatAddAgent', { name: `Synthetic ${role}`, agentType: 'codex', cliType: 'custom', customAcp: { command: path.join(root, 'node.exe'), args: [path.join(desktop, 'tests/fixtures/collaboration-acp.mjs'), role, capture, ...(role === 'analyst' ? [gate] : [])] } }));
  assert.notEqual(agents[0].id, agents[1].id); checks.push('two independent synthetic ACP peers register inside one isolated Lody engine');
  const id = randomUUID();
  const accepted = untilRun(id, (run) => run.steps[0].phase === 'running');
  await request('collaboration', { action: 'start', id, projectId: project.id, goal: 'SYNTHETIC_SHARED_GOAL_7361', steps: [{ configId: agents[0].id, instruction: 'Analyze the synthetic objective.' }, { configId: agents[1].id, instruction: 'Check the preceding analysis using its exact token.' }] });
  const first = await accepted;
  await request('collaboration', { action: 'pause', id });
  const expectedSteps = first.steps.map(({ configId, instruction }) => ({ configId, instruction })), revised = structuredClone(expectedSteps);
  revised[1].instruction = 'REVISED_REVIEW_2901: Validate the preceding analysis using its exact token.';
  const edited = await request('collaboration', { action: 'edit', id, expectedTurnIds: first.steps.map((step) => step.turnId), steps: revised });
  assert.equal(edited.run.state, 'paused'); assert.equal(edited.run.sessionId, first.sessionId);
  assert.equal(edited.run.steps[0].turnId, first.steps[0].turnId); assert.notEqual(edited.run.steps[1].turnId, first.steps[1].turnId);
  checks.push('editing an unsubmitted assignment preserves the accepted input and private root while remaining paused');
  const complete = untilRun(id, (run) => run.state === 'completed');
  await writeFile(gate, 'release'); await request('collaboration', { action: 'resume', id });
  const result = await complete;
  assert.equal(result.index, 2); assert.ok(result.steps.every((step) => step.phase === 'completed'));
  checks.push('background relay dispatches both steps and completes through durable history observations');
  const prompts = (await readFile(capture, 'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(prompts.length, 2); assert.deepEqual(prompts.map((row) => row.role), ['analyst', 'reviewer']);
  assert.ok(prompts.every((row) => row.prompt.includes('SYNTHETIC_SHARED_GOAL_7361')));
  assert.ok(prompts[1].prompt.includes('SYNTHETIC_ANALYSIS_TOKEN_4927'));
  assert.ok(prompts[1].prompt.includes('REVISED_REVIEW_2901'));
  checks.push('the receiving ACP peer actually receives the shared goal and first peer result through Lody context replay');
  assert.ok(prompts.every((row) => path.resolve(row.cwd).toLowerCase() === projectPath.toLowerCase()));
  checks.push('both ACP peers receive the same registered project working directory');
  let page = await request('chatRead', { sessionId: result.sessionId }), turns = page.turns;
  while (page.cursor) { page = await request('chatRead', { sessionId: result.sessionId, cursor: page.cursor }); turns = [...page.turns, ...turns]; }
  const relayReply = turns.find((turn) => turn.userTurnId === result.steps[0].turnId && turn.role === 'assistant');
  const citedRelay = sourced(prompts[1].prompt).find((row) => row.source?.turnId === relayReply.id);
  assert.deepEqual(citedRelay.source, { workspaceId: page.meta.workspaceId, projectId: project.id, conversationId: result.sessionId,
    segmentId: relayReply.desktopSegmentId, agentConfigId: agents[0].id, inputId: result.steps[0].turnId, turnId: relayReply.id, role: 'assistant' });
  assert.ok(citedRelay.excerpt.includes('SYNTHETIC_ANALYSIS_TOKEN_4927'));
  checks.push('the receiving ACP peer gets an extractive summary with exact workspace, segment, input and reply provenance');
  assert.ok(turns.some((turn) => turn.items?.some((item) => item.text?.includes('SYNTHETIC_ANALYSIS_TOKEN_4927'))));
  assert.ok(turns.some((turn) => turn.items?.some((item) => item.text?.includes('SYNTHETIC_REVIEW_TOKEN_8193'))));
  assert.equal(new Set(turns.filter((turn) => turn.role === 'assistant').map((turn) => turn.agent.configId)).size, 2);
  checks.push('one visible private conversation retains both peer outputs with their originating Agent identities');
  const beforeReport = await readFile(path.join(data, 'desktop-collaboration.json'), 'utf8');
  const results = await request('collaboration', { action: 'results', id });
  assert.ok(results.steps[0].text.includes('SYNTHETIC_ANALYSIS_TOKEN_4927')); assert.ok(results.steps[1].text.includes('SYNTHETIC_REVIEW_TOKEN_8193'));
  assert.deepEqual(results.steps.map((step) => step.configId), agents.map((agent) => agent.id));
  assert.equal(await readFile(path.join(data, 'desktop-collaboration.json'), 'utf8'), beforeReport);
  checks.push('result aggregation reads each current input with its originating Agent without rewriting saved progress');
  const reuseId = randomUUID(), reused = untilRun(reuseId, (run) => run.state === 'completed');
  await request('collaboration', { action: 'start', id: reuseId, projectId: project.id, goal: 'SYNTHETIC_REUSED_GOAL_1079', steps: revised });
  const next = await reused; assert.notEqual(next.sessionId, result.sessionId);
  const allPrompts = (await readFile(capture, 'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(allPrompts.length, 4); assert.ok(!allPrompts[2].prompt.includes('SYNTHETIC_SHARED_GOAL_7361'));
  assert.equal((await request('collaboration', { action: 'results', id })).steps[0].text, results.steps[0].text);
  checks.push('a reused assignment plan gets a fresh root without importing the old goal and leaves the original results readable');
  await request('stop'); await request('start');
  const restored = await request('collaboration', { action: 'list', id });
  assert.equal(restored.run.state, 'completed'); assert.equal(restored.run.sessionId, result.sessionId);
  assert.equal((await readFile(capture, 'utf8')).trim().split('\n').length, 4);
  checks.push('engine restart restores the completed relay without resubmitting either model input');
  const cancelGate = path.join(fixture, 'release-canceled-step');
  const cancelAgent = await request('chatAddAgent', { name: 'Synthetic cancellable analyst', agentType: 'codex', cliType: 'custom', customAcp: { command: path.join(root, 'node.exe'), args: [path.join(desktop, 'tests/fixtures/collaboration-acp.mjs'), 'analyst', capture, cancelGate] } });
  const cancelId = randomUUID(), cancelGoal = 'SYNTHETIC_CANCEL_RECOVERY_' + randomUUID();
  const cancelRunning = untilRun(cancelId, run => run.steps[0].phase === 'running');
  await request('collaboration', { action: 'start', id: cancelId, projectId: project.id, goal: cancelGoal, steps: [{ configId: cancelAgent.id, instruction: 'Wait for the synthetic gate before completing.' }, revised[1]] });
  const running = await cancelRunning;
  await untilCaptured(cancelGoal);
  const failed = untilRun(cancelId, run => run.state === 'paused' && run.steps[0].phase === 'failed', false);
  assert.equal((await request('chatCancel', { sessionId: running.sessionId })).success, true);
  const canceled = await failed;
  assert.equal(canceled.index, 0); assert.equal(canceled.steps[1].phase, 'queued');
  const originalInput = canceled.steps[0].turnId;
  const canceledPage = await request('chatRead', { sessionId: running.sessionId });
  assert.equal(canceledPage.turns.find(turn => turn.id === originalInput)?.status, 'canceled');
  checks.push('canceling a held real ACP input pauses its owning relay and leaves the next Agent queued');
  await request('stop'); await request('start');
  const recovered = (await request('collaboration', { action: 'list', id: cancelId })).run;
  assert.equal(recovered.state, 'paused'); assert.equal(recovered.steps[0].turnId, originalInput);
  assert.equal((await readFile(capture, 'utf8')).trim().split('\n').map(JSON.parse).filter(row => row.prompt.includes(cancelGoal)).length, 1);
  checks.push('restart retains the canceled input and paused progress without automatic resend');
  await writeFile(cancelGate, 'release');
  const retryComplete = untilRun(cancelId, run => run.state === 'completed');
  const retried = (await request('collaboration', { action: 'resume', id: cancelId })).run;
  assert.notEqual(retried.steps[0].turnId, originalInput); assert.equal(retried.sessionId, running.sessionId);
  const recoveredResult = await retryComplete;
  const recoveryPrompts = (await readFile(capture, 'utf8')).trim().split('\n').map(JSON.parse).filter(row => row.prompt.includes(cancelGoal));
  assert.deepEqual(recoveryPrompts.map(row => row.role), ['analyst', 'analyst', 'reviewer']);
  assert.equal(recoveredResult.steps[1].turnId, canceled.steps[1].turnId);
  checks.push('explicit retry uses a fresh input in the same conversation and runs the queued reviewer exactly once');
  const recoveryResults = await request('collaboration', { action: 'results', id: cancelId });
  assert.ok(recoveryResults.steps[0].text.includes('SYNTHETIC_ANALYSIS_TOKEN_4927'));
  assert.ok(recoveryResults.steps[1].text.includes('SYNTHETIC_REVIEW_TOKEN_8193'));
  let recoveryPage = await request('chatRead', { sessionId: running.sessionId }), recoveryTurns = [...recoveryPage.turns];
  while (recoveryPage.cursor) { recoveryPage = await request('chatRead', { sessionId: running.sessionId, cursor: recoveryPage.cursor }); recoveryTurns.unshift(...recoveryPage.turns); }
  assert.equal(recoveryTurns.filter(turn => turn.id === originalInput && turn.status === 'canceled').length, 1);
  for (const step of recoveredResult.steps) assert.equal(recoveryTurns.filter(turn => turn.id === step.turnId).length, 1);
  assert.equal((await request('collaboration', { action: 'results', id })).steps[0].text, results.steps[0].text);
  checks.push('recovered results use the current inputs while retaining the canceled history and unrelated completed relay');
  await writeFile(cancelGate, 'fail');
  const failureId = randomUUID(), failureGoal = 'SYNTHETIC_FAILURE_RECOVERY_' + randomUUID();
  const failurePaused = untilRun(failureId, run => run.state === 'paused' && run.steps[1].phase === 'failed', false);
  await request('collaboration', { action: 'start', id: failureId, projectId: project.id, goal: failureGoal, steps: [revised[1], { configId: cancelAgent.id, instruction: 'Produce the synthetic analysis after the first Agent result.' }] });
  const failedRun = await failurePaused;
  assert.equal(failedRun.index, 1); assert.equal(failedRun.steps[0].phase, 'completed');
  const failedInput = failedRun.steps[1].turnId, completedInput = failedRun.steps[0].turnId;
  await request('stop'); await request('start');
  const failureRestored = (await request('collaboration', { action: 'list', id: failureId })).run;
  assert.equal(failureRestored.state, 'paused'); assert.equal(failureRestored.steps[1].turnId, failedInput);
  assert.deepEqual((await readFile(capture, 'utf8')).trim().split('\n').map(JSON.parse).filter(row => row.prompt.includes(failureGoal)).map(row => row.role), ['reviewer', 'analyst']);
  checks.push('a real ACP error pauses only the failed step and restart preserves the completed sibling without resending either input');
  await writeFile(cancelGate, 'release');
  const failureComplete = untilRun(failureId, run => run.state === 'completed');
  const failureRetry = (await request('collaboration', { action: 'resume', id: failureId })).run;
  assert.equal(failureRetry.sessionId, failedRun.sessionId);
  assert.equal(failureRetry.steps[0].turnId, completedInput); assert.notEqual(failureRetry.steps[1].turnId, failedInput);
  await failureComplete;
  const failurePrompts = (await readFile(capture, 'utf8')).trim().split('\n').map(JSON.parse).filter(row => row.prompt.includes(failureGoal));
  assert.deepEqual(failurePrompts.map(row => row.role), ['reviewer', 'analyst', 'analyst']);
  assert.ok(failurePrompts[2].prompt.includes('SYNTHETIC_REVIEW_TOKEN_8193'));
  const failureResults = await request('collaboration', { action: 'results', id: failureId });
  assert.ok(failureResults.steps[0].text.includes('SYNTHETIC_REVIEW_TOKEN_8193'));
  assert.ok(failureResults.steps[1].text.includes('SYNTHETIC_ANALYSIS_TOKEN_4927'));
  checks.push('explicit failure retry keeps the successful sibling input and context, executes only the failed Agent and aggregates the current results');
  const leadGate = path.join(fixture, 'lead-response');
  await writeFile(leadGate, 'bad-plan');
  const leadAgent = await request('chatAddAgent', { name: 'Synthetic lead', agentType: 'codex', cliType: 'custom', customAcp: { command: path.join(root, 'node.exe'), args: [path.join(desktop, 'tests/fixtures/collaboration-acp.mjs'), 'lead', capture, leadGate] } });
  const autoId = randomUUID(), autoGoal = 'SYNTHETIC_AUTO_GOAL_' + randomUUID();
  const planRejected = untilRun(autoId, (run) => run.state === 'planning' && Boolean(run.error));
  await assert.rejects(request('collaboration', { action: 'start', id: randomUUID(), goal: 'x', leadId: leadAgent.id, participants: [agents[0].id] }), /参与 Agent/);
  await assert.rejects(request('collaboration', { action: 'start', id: randomUUID(), goal: 'x', leadId: leadAgent.id, participants: [agents[0].id, agents[1].id], models: { [agents[0].id]: 'unavailable-model' } }), /模型偏好/);
  const autoSnapshot = await request('collaboration', { action: 'start', id: autoId, projectId: project.id, goal: autoGoal, leadId: leadAgent.id, participants: [agents[0].id, agents[1].id] });
  assert.equal(autoSnapshot.run.state, 'planning'); assert.equal(autoSnapshot.run.leadId, leadAgent.id);
  assert.deepEqual(autoSnapshot.run.participants, [agents[0].id, agents[1].id]);
  assert.deepEqual(autoSnapshot.run.steps, []);
  const pendingPlan = await request('collaboration', { action: 'resume', id: autoId });
  assert.equal(pendingPlan.run.planTurnId, autoSnapshot.run.planTurnId);
  assert.match((await planRejected).error, /Unregistered worker/);
  await writeFile(leadGate, 'release');
  const autoRunning = untilRun(autoId, (run) => run.steps.length === 2 && run.steps[0].phase === 'running');
  const retriedPlan = await request('collaboration', { action: 'resume', id: autoId });
  assert.notEqual(retriedPlan.run.planTurnId, autoSnapshot.run.planTurnId);
  const autoFirst = await autoRunning;
  assert.deepEqual(autoFirst.steps.map((step) => step.configId), [agents[0].id, agents[1].id]);
  assert.ok(autoFirst.steps[0].instruction.includes('Analyze the lead objective'));
  checks.push('a lead-only start plans through the指挥 Agent and materializes ordered assignments without manual steps');
  const autoComplete = untilRun(autoId, (run) => run.state === 'completed');
  const autoResult = await autoComplete;
  assert.ok(autoResult.steps.every((step) => step.phase === 'completed'));
  const autoPrompts = (await readFile(capture, 'utf8')).trim().split(String.fromCharCode(10)).map(JSON.parse).filter((row) => row.prompt.includes(autoGoal) || row.prompt.includes('###PLAN###'));
  assert.deepEqual(autoPrompts.map((row) => row.role), ['lead', 'lead', 'analyst', 'reviewer']);
  assert.ok(autoPrompts[0].prompt.includes(autoGoal) && autoPrompts[0].prompt.includes('C:' + String.fromCharCode(92) + 'AgentWorkspace'));
  assert.ok(autoPrompts[0].prompt.includes(agents[0].name) && autoPrompts[0].prompt.includes(agents[1].name) && !autoPrompts[0].prompt.includes('Synthetic lead'), 'the planning roster only offers the chosen participants');
  const autoResults = await request('collaboration', { action: 'results', id: autoId });
  assert.ok(autoResults.steps[0].text.includes('SYNTHETIC_ANALYSIS_TOKEN_4927'));
  assert.ok(autoResults.steps[1].text.includes('SYNTHETIC_REVIEW_TOKEN_8193'));
  checks.push('auto relay executes only the lead-planned steps and aggregates their visible results');
  checks.push('an unregistered worker plan pauses dispatch; one explicit retry starts one fresh planning input');
  const abandonedId = randomUUID();
  await request('collaboration', { action: 'start', id: abandonedId, goal: 'End a planning run before dispatch', leadId: leadAgent.id });
  const abandoned = (await request('collaboration', { action: 'end', id: abandonedId })).run;
  assert.equal(abandoned.state, 'ended');
  const saved = Collaboration.parse(await readFile(path.join(data, 'desktop-collaboration.json'), 'utf8'));
  assert.deepEqual(saved.find(run => run.id === abandonedId).steps, []);
  checks.push('ending an unplanned run leaves a readable history with no worker assignments');

  await request('stop'); await request('start');
  const source = await request('chatRead', { sessionId: autoResult.sessionId });
  const handoff = { sessionId: autoResult.sessionId, targetSessionId: randomUUID(), turnId: randomUUID(),
    configId: agents[0].id, expectedLastTurnId: source.turns.at(-1).id, context: 'SYNTHETIC_APPROVED_HANDOFF_2104' };
  assert.equal(source.meta.configId, agents[1].id);
  await assert.rejects(request('chatHandoff', { ...handoff, expectedLastTurnId: randomUUID() }), /源会话已变化/);
  const busyId = randomUUID(), busyTurn = randomUUID(), busyText = 'SYNTHETIC_HANDOFF_BLOCKER_4103';
  const heldAgent = await request('chatAddAgent', { name: 'Synthetic handoff blocker', agentType: 'codex', cliType: 'custom',
    customAcp: { command: path.join(root, 'node.exe'), args: [path.join(desktop, 'tests/fixtures/collaboration-acp.mjs'), 'analyst', capture, path.join(fixture, 'release-handoff-blocker')] } });
  const blockerStarted = untilCaptured(busyText);
  await request('chatSend', { sessionId: busyId, turnId: busyTurn, configId: heldAgent.id, projectId: project.id, text: busyText });
  await blockerStarted;
  assert.deepEqual(await request('chatArchive', { sessionId: busyId, archived: true }), { sessionId: busyId, archived: true });
  assert.ok(!(await request('chatList')).some((row) => row.id === busyId));
  assert.ok((await request('chatList', { archived: true })).some((row) => row.id === busyId));
  await assert.rejects(request('chatHandoff', handoff), /另一个会话正在执行/);
  const blocked = await request('chatRead', { sessionId: handoff.sessionId });
  assert.equal(blocked.meta.pendingHandoff?.targetSessionId, handoff.targetSessionId);
  assert.equal(blocked.meta.pendingHandoff.context, handoff.context);
  assert.ok(!blocked.turns.some((turn) => turn.id === handoff.turnId));
  await assert.rejects(request('chatHandoff', { ...handoff, context: 'CHANGED' }), /已用于不同内容/);
  await assert.rejects(request('chatSend', { sessionId: handoff.sessionId, turnId: randomUUID(), configId: agents[0].id, projectId: project.id, text: 'Ordinary draft' }), /待继续/);
  assert.equal((await request('chatCancel', { sessionId: busyId })).success, true);
  await untilConversation(busyId, (page) => page.turns.some((turn) => turn.id === busyTurn && turn.status === 'canceled'));
  checks.push('desktop archive hides a running session without canceling it or bypassing execution admission');
  await request('stop');
  const archive = path.join(fixture, 'pending-handoff.asbackup');
  const backup = spawnSync(path.join(root, 'node.exe'), [path.join(root, 'profile-backup.mjs')], {
    env: { ...process.env, LODY_DATA_DIR: data }, windowsHide: true, encoding: 'utf8', timeout: 30000,
    input: JSON.stringify({ action: 'create', destination: archive, password: 'synthetic-fixture-passphrase' }),
  });
  assert.equal(backup.status, 1);
  assert.match(JSON.parse(backup.stderr.trim().split('\n').at(-1)).error, /尚待继续的 Agent 交接/);
  assert.equal(existsSync(archive), false);
  await request('start');
  const pendingHandoff = await request('chatRead', { sessionId: handoff.sessionId });
  assert.equal(pendingHandoff.meta.pendingHandoff?.context, handoff.context);
  assert.ok(!pendingHandoff.turns.some((turn) => turn.id === handoff.turnId));
  const retryHandoff = { sessionId: handoff.sessionId, targetSessionId: handoff.targetSessionId };
  await request('chatHandoff', retryHandoff);
  const received = await untilConversation(handoff.sessionId, (page) => page.meta.status.type === 'idle' &&
    page.turns.some((turn) => turn.userTurnId === handoff.turnId && turn.finished));
  assert.equal(received.meta.configId, agents[0].id);
  assert.equal(received.meta.projectId, project.id);
  assert.equal(received.meta.pendingHandoff, undefined);
  assert.equal(received.turns.filter((turn) => turn.id === handoff.turnId).length, 1);
  assert.ok(received.turns.find((turn) => turn.id === handoff.turnId).items.some((item) => item.text.includes(handoff.context)));
  await request('chatHandoff', retryHandoff);
  await assert.rejects(request('chatHandoff', { ...handoff, context: 'CHANGED' }), /已用于不同内容/);
  assert.equal((await request('chatRead', { sessionId: handoff.sessionId })).count, received.count);
  assert.equal((await request('chatList')).filter((row) => row.id === handoff.sessionId).length, 1);
  assert.equal((await readFile(capture, 'utf8')).trim().split('\n').map(JSON.parse)
    .filter((row) => row.prompt.includes(handoff.context)).length, 1);
  checks.push('explicit handoff survives a mapped-but-undelivered input, retries after restart and dispatches the approved summary exactly once');
  await assert.rejects(request('chatHandoff', { ...retryHandoff, discard: true }), /交接输入已确认/);
  await request('stop'); await request('start');
  const discarded = { ...handoff, targetSessionId: randomUUID(), turnId: randomUUID(), configId: agents[1].id,
    expectedLastTurnId: received.turns.at(-1).id, context: 'SYNTHETIC_DISCARDED_HANDOFF' };
  const nextBusy = randomUUID(), nextBusyTurn = randomUUID(), nextBusyText = 'SYNTHETIC_HANDOFF_BLOCKER_8920';
  const nextBlocker = untilCaptured(nextBusyText);
  await request('chatSend', { sessionId: nextBusy, turnId: nextBusyTurn, configId: heldAgent.id, projectId: project.id, text: nextBusyText });
  await nextBlocker;
  await assert.rejects(request('chatHandoff', discarded), /另一个会话正在执行/);
  const discardAddress = { sessionId: discarded.sessionId, targetSessionId: discarded.targetSessionId, discard: true };
  assert.equal((await request('chatHandoff', discardAddress)).configId, agents[0].id);
  assert.equal((await request('chatHandoff', discardAddress)).configId, agents[0].id);
  await assert.rejects(request('chatHandoff', discarded), /这次交接已放弃/);
  const afterDiscard = await request('chatRead', { sessionId: discarded.sessionId });
  assert.equal(afterDiscard.meta.configId, agents[0].id);
  assert.equal(afterDiscard.meta.pendingHandoff, undefined);
  assert.equal(afterDiscard.meta.segments, received.meta.segments);
  assert.equal((await request('chatList')).some((row) => row.id === discarded.targetSessionId), false);
  await request('chatCancel', { sessionId: nextBusy });
  await untilConversation(nextBusy, (page) => page.turns.some((turn) => turn.id === nextBusyTurn && turn.status === 'canceled'));

  // Reopen a saved reservation whose target metadata was never created.
  const reserved = { ...discarded, targetSessionId: randomUUID(), turnId: randomUUID(),
    expectedLastTurnId: afterDiscard.turns.at(-1).id, context: 'SYNTHETIC_RESERVED_HANDOFF' };
  await request('stop');
  const indexDir = path.join(data, 'desktop-conversations');
  const files = (await readdir(indexDir)).filter((name) => name.endsWith('.json'));
  assert.equal(files.length, 1);
  const indexFile = path.join(indexDir, files[0]);
  const index = JSON.parse(await readFile(indexFile, 'utf8'));
  const digest = createHash('sha256').update(JSON.stringify([reserved.turnId, reserved.configId, null, reserved.context, reserved.expectedLastTurnId])).digest('hex');
  index[reserved.sessionId].push({ sessionId: reserved.targetSessionId, sourceLastTurnId: reserved.expectedLastTurnId, sourceCount: afterDiscard.turns.length,
    handoff: { phase: 'reserved', turnId: reserved.turnId, configId: reserved.configId, context: reserved.context, digest } });
  await writeFile(indexFile, JSON.stringify(index));
  await request('start');
  const beforeTarget = await request('chatRead', { sessionId: reserved.sessionId });
  assert.equal(beforeTarget.meta.configId, agents[0].id);
  assert.equal(beforeTarget.meta.pendingHandoff?.targetSessionId, reserved.targetSessionId);
  await request('chatHandoff', { sessionId: reserved.sessionId, targetSessionId: reserved.targetSessionId });
  const afterReservation = await untilConversation(reserved.sessionId, (page) => page.meta.status.type === 'idle' &&
    page.turns.some((turn) => turn.userTurnId === reserved.turnId && turn.finished));
  assert.equal(afterReservation.meta.configId, agents[1].id);
  assert.equal(afterReservation.turns.filter((turn) => turn.id === reserved.turnId).length, 1);
  assert.equal(afterReservation.meta.pendingHandoff, undefined);
  checks.push('a saved reservation with no target document reopens on the source and creates the intended target on explicit retry');

  // Establish a reopened history before testing the archive, since engine
  // shutdown can settle a synthetic provider's user-turn status.
  await request('stop'); await request('start');
  const reopenedHistory = (await request('chatRead', { sessionId: reserved.sessionId })).turns;
  const transcript = (turns) => turns.map(({ id, role, items, agent }) => ({ id, role, items, agent }));
  assert.deepEqual(transcript(reopenedHistory), transcript(afterReservation.turns));
  const archiveInput = { sessionId: reserved.sessionId, archived: true };
  await assert.rejects(request('chatArchive', { ...archiveInput, sessionId: reserved.targetSessionId }));
  assert.equal((await request('chatArchive', { ...archiveInput, legacy: true })).archived, true);
  await request('stop'); await request('start');
  assert.ok(!(await request('chatList')).some((row) => row.id === reserved.sessionId));
  const archivedRows = (await request('chatList', { archived: true })).filter((row) => [reserved.sessionId, reserved.targetSessionId].includes(row.id));
  assert.deepEqual(archivedRows.map((row) => [row.id, row.projectId]), [[reserved.sessionId, project.id]]);
  assert.deepEqual((await request('chatRead', { sessionId: reserved.sessionId })).turns, reopenedHistory);
  assert.equal((await request('chatArchive', { ...archiveInput, archived: false })).archived, false);
  await request('stop'); await request('start');
  assert.equal((await request('chatArchive', { ...archiveInput, legacy: true })).archived, false);
  assert.ok((await request('chatList')).some((row) => row.id === reserved.sessionId));
  checks.push('legacy archive and explicit restore survive restart without changing the original conversation or workspace');
  await request('chatArchive', archiveInput);

  const deletion = await request('chatDelete', { sessionId: discarded.sessionId });
  assert.ok(deletion.removed.includes(discarded.targetSessionId));
  assert.ok(deletion.removed.includes(handoff.targetSessionId));
  assert.ok(deletion.removed.includes(reserved.targetSessionId));
  assert.equal((await request('chatList')).some((row) => [discarded.sessionId, discarded.targetSessionId, handoff.targetSessionId, reserved.targetSessionId].includes(row.id)), false);
  assert.ok(!(await request('chatList', { archived: true })).some((row) => row.id === reserved.sessionId));
  checks.push('only an undelivered handoff can be abandoned, and later deletion leaves no detached target in the workspace');

  const forker = await request('chatAddAgent', { name: 'Synthetic fork provider', agentType: 'codex', cliType: 'custom',
    customAcp: { command: path.join(root, 'node.exe'), args: [path.join(desktop, 'tests/fixtures/collaboration-acp.mjs'), 'forker', capture] } });
  const forkSource = randomUUID(), forkInput = randomUUID(), forkTarget = randomUUID();
  await request('chatSend', { sessionId: forkSource, turnId: forkInput, configId: forker.id, projectId: project.id, text: 'SYNTHETIC_FORK_SOURCE' });
  const original = await untilConversation(forkSource, (page) => page.meta.status.type === 'idle' &&
    page.turns.some((turn) => turn.userTurnId === forkInput && turn.finished));
  const point = original.turns.find((turn) => turn.userTurnId === forkInput);
  const branch = { sessionId: forkSource, sourceTurnId: point.id, targetSessionId: forkTarget };
  await request('stop'); await request('start');
  assert.equal((await request('chatFork', { ...branch, sourceTurnId: forkInput })).success, false);
  assert.deepEqual(await request('chatFork', branch), { success: true, sessionId: forkTarget, warnings: [] });
  const forked = await request('chatRead', { sessionId: forkTarget });
  assert.equal(forked.meta.projectId, project.id);
  assert.equal(forked.meta.configId, forker.id);
  assert.deepEqual(forked.turns.find((turn) => turn.id === point.id).items, point.items);
  assert.ok(forked.turns.some((turn) => turn.items.some((item) => item.name === 'session_fork_origin' &&
    item.meta.sourceSessionId === forkSource && item.meta.sourceTurnId === point.id)));
  assert.ok(!(await request('chatRead', { sessionId: forkSource })).turns.some((turn) => turn.items.some((item) => item.name === 'session_fork_origin')));
  const forkCalls = async () => (await readFile(path.join(fixture, 'fork-calls.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse).filter((row) => row.method === 'session/fork');
  assert.deepEqual((await forkCalls()).map((row) => path.resolve(row.cwd).toLowerCase()), [projectPath.toLowerCase()]);
  checks.push('desktop fork uses the native provider boundary and keeps original replies, project and explicit provenance');

  await request('stop');
  const forkIndex = JSON.parse(await readFile(indexFile, 'utf8'));
  forkIndex[forkTarget] = [{ sessionId: forkTarget, pendingFork: { sessionId: forkSource, sourceTurnId: point.id } }];
  await writeFile(indexFile, JSON.stringify(forkIndex));
  const forkBackup = spawnSync(path.join(root, 'node.exe'), [path.join(root, 'profile-backup.mjs')], {
    env: { ...process.env, LODY_DATA_DIR: data }, windowsHide: true, encoding: 'utf8', timeout: 30000,
    input: JSON.stringify({ action: 'create', destination: path.join(fixture, 'pending-fork.asbackup'), password: 'synthetic-fixture-passphrase' }),
  });
  assert.equal(forkBackup.status, 1);
  assert.match(JSON.parse(forkBackup.stderr.trim().split('\n').at(-1)).error, /尚未确认的会话分叉/);
  await request('start');
  assert.ok(!(await request('chatList')).some((row) => row.id === forkTarget));
  await assert.rejects(request('chatRead', { sessionId: forkTarget }), /分叉目标尚未确认/);
  await assert.rejects(request('chatDelete', { sessionId: forkSource }), /先重试确认/);
  assert.deepEqual(await request('chatFork', { ...branch, discard: true }), { success: true, sessionId: forkTarget, warnings: [] });
  assert.deepEqual(await request('chatFork', branch), { success: true, sessionId: forkTarget, warnings: [] });
  assert.equal((await forkCalls()).length, 1);
  assert.ok(!(await request('chatDelete', { sessionId: forkSource })).removed.includes(forkTarget));
  assert.ok((await request('chatList')).some((row) => row.id === forkTarget));
  assert.ok((await request('chatRead', { sessionId: forkTarget })).turns.some((turn) => turn.id === point.id));
  checks.push('interrupted fork receipts recover the same independent target after restart without another provider fork');

  const stitchedSource = randomUUID(), priorInput = randomUUID(), nextInput = randomUUID(), nextSegment = randomUUID();
  const privateMarker = 'SYNTHETIC_PRIVATE_BEFORE_HANDOFF', approvedMarker = 'SYNTHETIC_APPROVED_AFTER_HANDOFF';
  await request('chatSend', { sessionId: stitchedSource, turnId: priorInput, configId: agents[1].id, projectId: project.id, text: privateMarker });
  const priorPage = await untilConversation(stitchedSource, (page) => page.meta.status.type === 'idle' &&
    page.turns.some((turn) => turn.userTurnId === priorInput && turn.finished));
  const priorReply = priorPage.turns.find((turn) => turn.userTurnId === priorInput);
  await request('stop'); await request('start');
  await request('chatHandoff', { sessionId: stitchedSource, configId: forker.id, targetSessionId: nextSegment,
    turnId: nextInput, expectedLastTurnId: priorPage.turns.at(-1).id, context: approvedMarker });
  const nextPage = await untilConversation(stitchedSource, (page) => page.meta.status.type === 'idle' &&
    page.turns.some((turn) => turn.userTurnId === nextInput && turn.finished));
  const nextReply = nextPage.turns.find((turn) => turn.userTurnId === nextInput);
  assert.equal(nextReply.desktopSegmentId, nextSegment);
  await request('stop'); await request('start');
  const stitchedFork = { sessionId: stitchedSource, sourceSegmentId: nextSegment, sourceTurnId: nextReply.id, targetSessionId: randomUUID() };
  await assert.rejects(request('chatFork', { ...stitchedFork, sourceSegmentId: forkTarget }), /不属于原对话/);
  assert.deepEqual(await request('chatFork', stitchedFork), { success: true, sessionId: stitchedFork.targetSessionId, warnings: [] });
  const current = await request('chatRead', { sessionId: stitchedFork.targetSessionId });
  assert.ok(current.cursor);
  assert.ok(current.turns.some((turn) => turn.id === nextReply.id && turn.desktopSegmentId === stitchedFork.targetSessionId));
  assert.ok(current.turns.some((turn) => turn.items.some((item) => item.name === 'session_fork_origin' && item.meta.sourceSessionId === nextSegment)));
  const readPrefix = () => request('chatRead', { sessionId: stitchedFork.targetSessionId, cursor: current.cursor });
  const copied = await readPrefix();
  assert.equal(copied.cursor, null);
  assert.equal(copied.turns.find((turn) => turn.id === priorReply.id).agent.configId, agents[1].id);
  assert.equal(copied.turns.find((turn) => turn.id === priorReply.id).desktopSegmentId, undefined);
  assert.ok(copied.turns.some((turn) => turn.items.some((item) => item.text?.includes(privateMarker))));
  const preview = await request('chatRead', { sessionId: stitchedSource, contextPreview: true });
  assert.ok(preview.meta.suggestedHandoff.includes(nextReply.id) && !preview.meta.suggestedHandoff.includes(privateMarker));
  const scopedSwitch = randomUUID(), scopedText = 'SYNTHETIC_AUTOMATIC_SWITCH_AFTER_APPROVAL';
  const scopedInput = { sessionId: stitchedSource, turnId: scopedSwitch, configId: agents[1].id, projectId: project.id, text: scopedText };
  await request('chatSend', scopedInput);
  const switched = await untilConversation(stitchedSource, (page) => page.turns.some((turn) => turn.userTurnId === scopedSwitch && turn.finished));
  const nextPrompt = (await readFile(capture, 'utf8')).trim().split('\n').map(JSON.parse).find((row) => row.prompt.includes(scopedText)).prompt;
  assert.ok(nextPrompt.includes(approvedMarker) && !nextPrompt.includes(privateMarker));
  assert.ok(sourced(nextPrompt).some((entry) => entry.source?.turnId === nextReply.id && entry.source.segmentId === nextSegment));
  const sealedPath = path.join(indexDir, `${switched.meta.activeSegmentId}.context.md`);
  const sealed = await readFile(sealedPath);
  await writeFile(sealedPath, 'SYNTHETIC_TAMPER');
  assert.equal((await request('chatSend', scopedInput)).alreadyAccepted, true);
  await assert.rejects(request('chatSend', { ...scopedInput, turnId: randomUUID() }), /共享历史校验失败/);
  await writeFile(sealedPath, sealed);
  checks.push('an automatic Agent switch after explicit handoff preserves the approved sharing boundary and its source replies');
  await request('chatDelete', { sessionId: stitchedSource });
  await request('stop'); await request('start');
  assert.deepEqual((await readPrefix()).turns, copied.turns);
  const continuation = randomUUID();
  const continuationText = 'SYNTHETIC_STITCHED_FORK_CONTINUATION';
  await request('chatSend', { sessionId: stitchedFork.targetSessionId, turnId: continuation, configId: forker.id, projectId: project.id, text: continuationText });
  await untilConversation(stitchedFork.targetSessionId, (page) => page.turns.some((turn) => turn.userTurnId === continuation && turn.finished));
  const captured = (await readFile(capture, 'utf8')).trim().split('\n').map(JSON.parse).find((row) => row.prompt.includes(continuationText));
  assert.ok(captured && captured.prompt.includes(approvedMarker) && !captured.prompt.includes(privateMarker));
  assert.equal((await forkCalls()).length, 2);
  checks.push('forking a later Agent segment preserves the prior visible history and its Agent without expanding the approved continuation context');

  const incomplete = randomUUID(), incompleteInput = randomUUID();
  await request('stop'); await request('start');
  await request('chatSend', { sessionId: incomplete, turnId: incompleteInput, configId: forker.id, projectId: project.id, text: 'SYNTHETIC_UNCOMMITTED_TARGET' });
  await untilConversation(incomplete, (page) => page.turns.some((turn) => turn.userTurnId === incompleteInput && turn.finished));
  await request('stop');
  const unfinishedIndex = JSON.parse(await readFile(indexFile, 'utf8'));
  const unfinished = { sessionId: forkTarget, sourceTurnId: point.id, targetSessionId: incomplete };
  unfinishedIndex[incomplete] = [{ sessionId: incomplete, pendingFork: { sessionId: forkTarget, sourceTurnId: point.id } }];
  await writeFile(indexFile, JSON.stringify(unfinishedIndex));
  await request('start');
  assert.deepEqual((await request('chatRead', { sessionId: forkTarget })).meta.pendingForks, [unfinished]);
  await assert.rejects(request('chatFork', unfinished), /尚未完整保存/);
  assert.deepEqual(await request('chatFork', { ...unfinished, discard: true }), { success: true, discarded: true });
  assert.ok(!(await request('chatList')).some((row) => row.id === incomplete));
  assert.deepEqual((await request('chatRead', { sessionId: forkTarget })).meta.pendingForks, []);
  assert.equal((await forkCalls()).length, 2);
  checks.push('explicit recovery discards an owned incomplete target with a missing origin while preserving the original history');

  const movePath = path.join(fixture, 'move-target');
  await mkdir(movePath);
  const originalFile = path.join(projectPath, 'workspace-origin.txt'), targetFile = path.join(movePath, 'workspace-target.txt');
  await writeFile(originalFile, 'source retained');
  await writeFile(targetFile, 'destination retained');
  const destination = (await request('addProject', { path: movePath })).find((row) => path.resolve(row.path).toLowerCase() === movePath.toLowerCase());
  assert.ok(destination);
  const moveSource = randomUUID(), moveInput = randomUUID(), movedSegment = randomUUID();
  const beforeMoveText = 'SYNTHETIC_ORIGINAL_WORKSPACE_CONTEXT';
  await request('chatSend', { sessionId: moveSource, turnId: moveInput, configId: agents[1].id, projectId: project.id, text: beforeMoveText });
  const beforeMove = await untilConversation(moveSource, (page) => page.meta.status.type === 'idle' && page.turns.some((turn) => turn.userTurnId === moveInput && turn.finished));
  const movement = { sessionId: moveSource, expectedSegmentId: moveSource, targetSessionId: movedSegment, projectId: destination.id };
  await request('stop'); await request('start');
  await assert.rejects(request('chatMove', { ...movement, projectId: randomUUID() }), /找不到已登记的项目/);
  await assert.rejects(request('chatMove', { ...movement, expectedSegmentId: randomUUID() }), /工作区绑定已变化/);
  const captureBeforeMove = await readFile(capture, 'utf8');
  const moved = { sessionId: moveSource, projectId: destination.id };
  assert.deepEqual(await request('chatMove', movement), moved);
  assert.deepEqual(await request('chatMove', movement), moved);
  const movedPage = await request('chatRead', { sessionId: moveSource });
  assert.equal(movedPage.meta.projectId, destination.id);
  assert.equal(movedPage.meta.activeSegmentId, movedSegment);
  assert.equal(movedPage.meta.configId, agents[1].id);
  assert.deepEqual(movedPage.turns, []);
  assert.equal((await request('chatList')).filter((row) => row.id === moveSource && row.projectId === destination.id).length, 1);
  assert.ok(!(await request('chatList')).some((row) => row.id === movedSegment));
  const oldMovePage = await request('chatRead', { sessionId: moveSource, cursor: movedPage.cursor });
  assert.deepEqual(oldMovePage.turns.map((turn) => [turn.id, turn.desktopProjectId]), beforeMove.turns.map((turn) => [turn.id, project.id]));
  assert.equal(await readFile(capture, 'utf8'), captureBeforeMove);

  await request('stop');
  const moveIndex = JSON.parse(await readFile(indexFile, 'utf8'));
  moveIndex[moveSource].at(-1).move.phase = 'reserved';
  await writeFile(indexFile, JSON.stringify(moveIndex));
  const snapshotFile = path.join(indexDir, `${movedSegment}.context.md`);
  const snapshot = await readFile(snapshotFile);
  await rename(snapshotFile, path.join(fixture, 'move-snapshot-before-interruption.md'));
  const moveBackup = spawnSync(path.join(root, 'node.exe'), [path.join(root, 'profile-backup.mjs')], {
    env: { ...process.env, LODY_DATA_DIR: data }, windowsHide: true, encoding: 'utf8', timeout: 30000,
    input: JSON.stringify({ action: 'create', destination: path.join(fixture, 'pending-move.asbackup'), password: 'synthetic-fixture-passphrase' }),
  });
  assert.equal(moveBackup.status, 1);
  assert.match(JSON.parse(moveBackup.stderr.trim().split('\n').at(-1)).error, /尚未确认的工作区移动/);
  await request('start');
  const recovering = await request('chatRead', { sessionId: moveSource });
  assert.equal(recovering.meta.projectId, project.id);
  assert.deepEqual(recovering.meta.pendingWorkspaceMove, { expectedSegmentId: moveSource, targetSessionId: movedSegment, projectId: destination.id });
  await assert.rejects(request('chatMove', { ...movement, projectId: project.id }), /待确认的移动/);
  await assert.rejects(request('chatSend', { sessionId: moveSource, turnId: randomUUID(), configId: agents[1].id, projectId: project.id, text: 'BLOCKED_WHILE_MOVING' }), /待确认的工作区移动/);
  assert.deepEqual(await request('chatMove', { ...movement, targetSessionId: randomUUID() }), moved);
  assert.deepEqual(await readFile(snapshotFile), snapshot);
  assert.equal(await readFile(capture, 'utf8'), captureBeforeMove);
  const movedTurn = randomUUID(), movedText = 'SYNTHETIC_MOVED_WORKSPACE_CONTINUATION';
  await assert.rejects(request('chatSend', { sessionId: moveSource, turnId: movedTurn, configId: agents[1].id, projectId: project.id, text: movedText }), /工作区已变化/);
  await request('chatSend', { sessionId: moveSource, turnId: movedTurn, configId: agents[1].id, projectId: destination.id, text: movedText });
  await untilConversation(moveSource, (page) => page.turns.some((turn) => turn.userTurnId === movedTurn && turn.finished));
  const movedPrompt = (await readFile(capture, 'utf8')).trim().split('\n').map(JSON.parse).find((row) => row.prompt.includes(movedText));
  assert.equal(path.resolve(movedPrompt.cwd).toLowerCase(), movePath.toLowerCase());
  assert.ok(movedPrompt.prompt.includes(beforeMoveText) && movedPrompt.prompt.includes('新的工作区'));
  assert.equal(await readFile(originalFile, 'utf8'), 'source retained');
  assert.equal(await readFile(targetFile, 'utf8'), 'destination retained');
  checks.push('workspace move keeps one conversation and prior project history while the next ACP process runs in the registered destination');

  await request('stop'); await request('start');
  const defaultMove = { sessionId: moveSource, expectedSegmentId: movedSegment, targetSessionId: randomUUID(), projectId: null };
  assert.deepEqual(await request('chatMove', defaultMove), { sessionId: moveSource, projectId: null });
  assert.equal((await request('chatRead', { sessionId: moveSource })).meta.projectId, undefined);
  await request('stop');
  const abandonedMove = JSON.parse(await readFile(indexFile, 'utf8'));
  abandonedMove[moveSource].at(-1).move.phase = 'reserved';
  await writeFile(indexFile, JSON.stringify(abandonedMove));
  await request('start');
  assert.deepEqual(await request('chatMove', { ...defaultMove, discard: true }), { ...moved, discarded: true });
  assert.equal((await request('chatRead', { sessionId: moveSource })).meta.activeSegmentId, movedSegment);
  assert.ok(!(await request('chatList')).some((row) => row.id === defaultMove.targetSessionId));
  checks.push('workspace move recovery resumes the same reservation or discards its empty target without dispatching work');

  for (const file of sentinels) assert.equal(await readFile(file, 'utf8'), 'synthetic data: unchanged');
  checks.push('synthetic native histories and unrelated project files remain unchanged');
  await request('stop');
  const shutdown = JSON.parse(await readFile(path.join(data, 'last-shutdown.json'), 'utf8'));
  assert.equal(shutdown.confirmed, true); assert.equal(shutdown.exitCode, 0);
  for (const [name, expected] of Object.entries(runtimeSha256)) assert.equal(await hash(path.join(root, name)), expected);
  await writeFile(path.join(state, 'report.json'), JSON.stringify({ ok: true, fixture, liveModelCalls: false, checks, runtimeSha256, shutdown: { confirmed: shutdown.confirmed, exitCode: shutdown.exitCode } }, null, 2));
  console.log(JSON.stringify({ ok: true, checks }));
} catch (error) {
  console.error('Last verified check:', checks.at(-1));
  throw error;
} finally { await writeFile(gate, 'release').catch(() => {}); child.stdin.end(); assert.equal((await exited)[0], 0); }
