import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { Parallel, reviewVerdict } from '../runtime/parallel.mjs';

test('final recovery binds previews and receipts, keeps pause and original context, and dispatches only the explicit reviewer input', async () => {
  const dataDir=await mkdtemp(path.join(os.tmpdir(),'studio-merge-owner-')),id=randomUUID(),directory=path.join(dataDir,'desktop-worktrees',id);await mkdir(directory,{recursive:true});
  const stage=(configId,phase)=>({configId,phase,instruction:'Synthetic',sessionId:randomUUID(),turnId:randomUUID()});
  const steps=[stage('one','completed'),stage('two','completed')],reviewer=stage('one','queued'),run={id,goal:'Interrupted integration',projectId:'original',state:'merging',base:'a'.repeat(40),steps,reviewer,lanes:steps.map((_,index)=>({projectId:'lane-'+index,path:path.join(directory,'worker-'+(index+1))})),review:{projectId:'review',path:path.join(directory,'review')}};
  await writeFile(path.join(dataDir,'desktop-parallel.json'),JSON.stringify({version:1,runs:[run]}));await writeFile(path.join(directory,'context.md'),'OLD_CONTEXT_PRESERVED');
  let version=0,permission=false,hold,entered,received;
  const review={directory:path.dirname(directory),resolve:async(root,file)=>path.join(root,file),integrationPlan:async()=>{if(hold){entered();await hold;}return{kind:'integration',prefix:1,total:2,version,canContinue:true};},recoverIntegration:async(_run,_plan,_mode,guard)=>{guard();await writeFile(path.join(directory,'recovered.txt'),'RECOVERED_WITHOUT_RESEND');return[];}};
  const author={releaseIdle:async(sessionId)=>assert.ok(steps.some((step)=>step.sessionId===sessionId)),read:async({sessionId})=>{const step=steps.find((row)=>row.sessionId===sessionId);return{meta:{status:{type:'idle'}},turns:[{role:'user',id:step.turnId,status:'handled'},{role:'assistant',userTurnId:step.turnId,finished:true,items:[{type:'text',text:'VISIBLE_'+step.configId},{type:'thinking',text:'PRIVATE_REASONING'},...(permission?[{type:'tool_call',permissionRequest:{requestId:'pending'}}]:[])]}]};},send:async(input)=>{received=input;}};
  const owner=new Parallel({dataDir,review,client:async()=>author});await owner.start();const payload={id,expectedTurnId:reviewer.turnId};
  try {
    assert.equal(owner.snapshot(id).run.resumeState,'merging');await owner.tick();assert.equal(received,undefined);
    const old=await owner.request({action:'mergeRecoveryPlan',...payload});version++;
    await assert.rejects(owner.request({action:'recoverMerge',...payload,mode:'continue',expectedDigest:old.expectedDigest}),/已变化/);await assert.rejects(readFile(path.join(directory,'recovered.txt')),{code:'ENOENT'});
    permission=true;await assert.rejects(owner.request({action:'mergeRecoveryPlan',...payload}),/权限/);permission=false;
    let release,seen;const began=new Promise((resolve)=>{seen=resolve;});entered=seen;hold=new Promise((resolve)=>{release=resolve;});
    const pending=owner.request({action:'mergeRecoveryPlan',...payload});await began;const rejected=assert.rejects(pending,/状态已变化/),stopping=owner.stop();release();await rejected;await stopping;hold=null;await owner.start();
    const preview=await owner.request({action:'mergeRecoveryPlan',...payload}),recovered=await owner.request({action:'recoverMerge',...payload,mode:'continue',expectedDigest:preview.expectedDigest});
    assert.equal(recovered.run.state,'paused');assert.equal(recovered.run.resumeState,'reviewing');assert.deepEqual(recovered.run.steps.map((step)=>step.turnId),steps.map((step)=>step.turnId));assert.equal(received,undefined);
    assert.equal(await readFile(path.join(directory,'recovered.txt'),'utf8'),'RECOVERED_WITHOUT_RESEND');assert.equal(await readFile(path.join(directory,'context.md'),'utf8'),'OLD_CONTEXT_PRESERVED');
    const contextFile=path.join(directory,recovered.run.mergeContextDigest+'.integration-context.md'),context=await readFile(contextFile,'utf8');assert.ok(context.includes('VISIBLE_one')&&context.includes('VISIBLE_two'));assert.ok(!context.includes('PRIVATE_REASONING'));
    await writeFile(contextFile,'CORRUPT_PRESERVED');await owner.request({action:'resume',id});await owner.tick();assert.equal(owner.snapshot(id).run.state,'paused');assert.equal(received,undefined);assert.equal(await readFile(contextFile,'utf8'),'CORRUPT_PRESERVED');
    await writeFile(contextFile,context);await owner.request({action:'resume',id});await owner.tick();assert.equal(received.turnId,reviewer.turnId);assert.equal(received.sessionId,reviewer.sessionId);assert.ok(received.text.includes(contextFile));assert.ok(received.text.includes('VISIBLE_two'));assert.equal(owner.snapshot(id).run.reviewer.phase,'running');
  } finally {await owner.stop();}
});

test('stop joins an acquired final merge and prevents later context or file writes', async () => {
  const dataDir=await mkdtemp(path.join(os.tmpdir(),'studio-merge-drain-')),id=randomUUID(),directory=path.join(dataDir,'desktop-worktrees',id);await mkdir(directory,{recursive:true});
  const stage=(configId,phase)=>({configId,phase,instruction:'Synthetic',sessionId:randomUUID(),turnId:randomUUID()}),steps=[stage('one','completed'),stage('two','completed')];
  const run={id,goal:'Drain',projectId:'original',state:'running',base:'a'.repeat(40),steps,reviewer:stage('one','queued'),lanes:steps.map((_,index)=>({projectId:'lane-'+index,path:path.join(directory,'worker-'+(index+1))})),review:{projectId:'review',path:path.join(directory,'review')}};await writeFile(path.join(dataDir,'desktop-parallel.json'),JSON.stringify({version:1,runs:[run]}));
  let entered,release;const began=new Promise((resolve)=>{entered=resolve;}),gate=new Promise((resolve)=>{release=resolve;});
  const review={directory:path.dirname(directory),collect:async(_run,guard)=>{entered();await gate;guard();await writeFile(path.join(directory,'late.txt'),'must not write');return[];}};
  const owner=new Parallel({dataDir,review,client:async()=>({read:async()=>assert.fail('completed branches need no dispatch'),send:async()=>assert.fail('no input may replay')})});await owner.start();
  try {await owner.request({action:'resume',id});const working=owner.tick();await began;let stopped=false;const stopping=owner.stop().then(()=>{stopped=true;});await new Promise((resolve)=>setImmediate(resolve));assert.equal(stopped,false);release();await working;await stopping;assert.equal(owner.snapshot(id).run.state,'paused');assert.equal(owner.snapshot(id).run.resumeState,'merging');await assert.rejects(readFile(path.join(directory,'late.txt')),{code:'ENOENT'});await assert.rejects(readFile(path.join(directory,'context.md')),{code:'ENOENT'});}
  finally{release();await owner.stop();}
});

test('recovery rejects stale previews and existing sessions, stays paused, and fences shutdown before writes', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'studio-recovery-fence-')), id = randomUUID(); let version = 0, writes = 0, sessions = [], waitPlan;
  const review = { directory: path.join(dataDir, 'desktop-worktrees'), graphRecoveryPlan: async () => { if (waitPlan) await waitPlan; return { kind: 'seed', version }; }, recoverGraphNode: async (_run, _index, _plan, guard) => { guard(); writes++; return { seedTree: 'b'.repeat(40), seedStatus: 'ready' }; } };
  const stage = (configId, phase, dependsOn = []) => ({ configId, phase, dependsOn, instruction: 'Synthetic', sessionId: randomUUID(), turnId: randomUUID() });
  const steps = [stage('one', 'completed'), stage('two', 'queued', [0])];
  const run = { id, goal: 'Recovery', projectId: 'original', graph: true, state: 'paused', resumeState: 'running', base: 'a'.repeat(40), steps, reviewer: stage('one', 'queued'), lanes: steps.map((_, index) => ({ projectId: `lane-${index}`, path: path.join(review.directory, id, `worker-${index + 1}`), ...(index ? { seedStatus: 'preparing' } : { resultTree: 'b'.repeat(40), patchDigest: 'c'.repeat(64) }) })), review: { projectId: 'review', path: path.join(review.directory, id, 'review') } };
  await writeFile(path.join(dataDir, 'desktop-parallel.json'), JSON.stringify({ version: 1, runs: [run] }));
  const owner = new Parallel({ dataDir, review, client: async () => ({ list: async () => sessions, send: async () => assert.fail('recovery must not send') }) }); await owner.start();
  const payload = { id, index: 1, expectedTurnId: steps[1].turnId };
  try {
    const preview = await owner.request({ action: 'recoveryPlan', ...payload }); version++;
    await assert.rejects(owner.request({ action: 'recover', ...payload, expectedDigest: preview.expectedDigest }), /已变化/); assert.equal(writes, 0);
    sessions = [{ id: steps[1].sessionId }]; await assert.rejects(owner.request({ action: 'recoveryPlan', ...payload }), /已有执行对话/); sessions = [];
    const fresh = await owner.request({ action: 'recoveryPlan', ...payload });
    const recovered = await owner.request({ action: 'recover', ...payload, expectedDigest: fresh.expectedDigest }); assert.equal(recovered.run.state, 'paused'); assert.equal(recovered.run.steps[1].turnId, steps[1].turnId); assert.equal(writes, 1);
    await owner.save((runs) => { delete runs[0].lanes[1].seedTree; runs[0].lanes[1].seedStatus = 'preparing'; });
    let release; waitPlan = new Promise((resolve) => { release = resolve; });
    const pending = owner.request({ action: 'recover', ...payload, expectedDigest: fresh.expectedDigest }); await new Promise((resolve) => setImmediate(resolve));
    const rejected = assert.rejects(pending, /状态已变化/), stopped = owner.stop(); release(); await rejected; await stopped; assert.equal(writes, 1);
  } finally { await owner.stop(); }
});

test('graph scheduler caps active nodes at three and seeds a dependent before sending its frozen upstream context', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'studio-graph-scheduler-')), sent = new Map(), done = new Set(), id = randomUUID(); let seeded = false;
  const review = { directory: path.join(dataDir,'desktop-worktrees'), prepare: async () => { await mkdir(path.join(review.directory,id),{recursive:true}); return { base:'a'.repeat(40), lanes:[1,2,3,4].map((n)=>({projectId:`lane-${n}`,path:path.join(review.directory,id,`worker-${n}`)})), review:{projectId:'review',path:path.join(review.directory,id,'review')} }; }, seedGraphNode: async () => { seeded = true; return 'b'.repeat(40); }, sealGraphNode: async () => ({ resultTree:'c'.repeat(40), patchDigest:'d'.repeat(64) }), collect:async()=>[] };
  const author = {catalog:async()=>[{id:'one',supported:true},{id:'two',supported:true}], send:async(input)=>{if(input.projectId==='lane-4'){assert.ok(seeded);assert.match(input.text,/UPSTREAM_RESULT/);}sent.set(input.sessionId,input);},releaseIdle:async()=>{},read:async({sessionId})=>{const input=sent.get(sessionId),finished=done.has(sessionId);return{meta:{status:{type:finished?'idle':'working'}},turns:[{role:'user',id:input.turnId},{role:'assistant',userTurnId:input.turnId,finished,items:[{type:'text',text:'UPSTREAM_RESULT'}]}]};}};
  const owner = new Parallel({dataDir,review,client:async()=>author}); await owner.start();
  try {
    await owner.request({action:'start',id,goal:'DAG',projectId:'original',steps:[[],[],[],[0]].map((dependsOn,n)=>({configId:n%2?'two':'one',instruction:'Synthetic',dependsOn})),reviewer:{configId:'one',instruction:'Review'}});
    await owner.tick(); await owner.tick(); assert.equal(sent.size,3); assert.ok(![...sent.values()].some((input)=>input.projectId==='lane-4'));
    done.add(owner.snapshot(id).run.steps[0].sessionId); await owner.tick(); await owner.tick(); assert.equal(sent.size,4); assert.ok(seeded);
    for(const sessionId of sent.keys())done.add(sessionId);await owner.tick();assert.equal(owner.snapshot(id).run.state,'reviewing');
  } finally {await owner.stop();}
});

test('interrupted graph seeding or sealing survives restart paused and never reapplies files or dispatches again', async () => {
  for (const phase of ['seed', 'seal']) {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), 'studio-graph-interrupted-')), id = randomUUID(); let writes = 0, sends = 0;
    const review = { directory:path.join(dataDir,'desktop-worktrees'), seedGraphNode:async()=>{writes++;}, sealGraphNode:async()=>{writes++;} };
    const node=(configId,phase,dependsOn=[])=>({configId,instruction:'Synthetic',sessionId:randomUUID(),turnId:randomUUID(),phase,dependsOn});
    const steps=[node('one',phase==='seal'?'sealing':'completed'),node('two','queued',[0])];
    const run={id,goal:'Interrupted graph',projectId:'original',graph:true,state:'running',base:'a'.repeat(40),steps,reviewer:node('one','queued'),lanes:[{projectId:'lane-1',path:path.join(review.directory,id,'worker-1'),seedTree:'a'.repeat(40),seedStatus:'ready',...(phase==='seed'?{resultTree:'b'.repeat(40),patchDigest:'c'.repeat(64)}:{})},{projectId:'lane-2',path:path.join(review.directory,id,'worker-2'),...(phase==='seed'?{seedStatus:'preparing'}:{})}],review:{projectId:'review',path:path.join(review.directory,id,'review')}};
    await writeFile(path.join(dataDir,'desktop-parallel.json'),JSON.stringify({version:1,runs:[run]}));
    const owner=new Parallel({dataDir,review,client:async()=>({send:async()=>{sends++;}})});await owner.start();
    try { assert.equal(owner.snapshot(id).run.state,'paused');await assert.rejects(owner.request({action:'resume',id}),/中断/);await owner.tick();assert.equal(owner.snapshot(id).run.state,'paused');assert.equal(writes,0);assert.equal(sends,0); }
    finally {await owner.stop();}
  }
});

test('parallel inputs persist before concurrent dispatch, wait for all results and hand visible context to review', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'studio-parallel-')), sent = new Map();
  let completed = false, permission = false, collections = 0, releases = 0, admitted;
  const both = new Promise((resolve) => { admitted = resolve; });
  const client = { catalog: async () => ['one', 'two'].map((id) => ({ id, supported: true })),
    send: async (input) => {
      const saved = JSON.parse(await readFile(path.join(dataDir, 'desktop-parallel.json'), 'utf8'));
      assert.ok([...saved.runs[0].steps, saved.runs[0].reviewer].some((step) => step.turnId === input.turnId && step.phase === 'dispatching'));
      sent.set(input.sessionId, input); if (sent.size === 2) admitted(); if (sent.size <= 2) await both;
    },
    read: async ({ sessionId }) => { const input = sent.get(sessionId); return { meta: { status: { type: completed ? 'idle' : 'working' } }, turns: [
      { role: 'user', id: input.turnId }, { role: 'assistant', userTurnId: input.turnId, finished: completed, items: [{ type: 'text', text: `VISIBLE_${input.configId}` }, { type: 'reasoning', text: 'PRIVATE_REASONING' }, ...(permission ? [{ permissionRequest: {} }] : [])] },
    ] }; }, releaseIdle: async () => { ++releases; },
  };
  const review = { directory: path.join(dataDir, 'desktop-worktrees'), prepare: async (_project, id) => {
    await mkdir(path.join(review.directory, id), { recursive: true });
    return { base: 'a'.repeat(40), dirty: true, lanes: [0, 1].map((index) => ({ projectId: `lane-${index}`, path: path.join(review.directory, id, `worker-${index + 1}`) })), review: { projectId: 'review', path: path.join(review.directory, id, 'review') } };
  }, collect: async () => { ++collections; return []; }, audit: async () => ({ tree: 'b'.repeat(40), unmerged: [], truncated: false, files: [] }), retainAcceptance: async () => {} };
  const owner = new Parallel({ dataDir, client: async () => client, review }); await owner.start();
  try {
    const id = randomUUID(), plan = { action: 'start', id, projectId: 'original', goal: 'SHARED_GOAL', steps: ['one', 'two'].map((configId) => ({ configId, instruction: `Work ${configId}` })), reviewer: { configId: 'one', instruction: 'Validate both' } };
    await owner.request(plan); await owner.tick(); await owner.tick(); assert.equal(sent.size, 2);
    assert.notEqual([...sent.values()][0].projectId, [...sent.values()][1].projectId);
    const saved = owner.snapshot(id).run; assert.ok(saved.steps.every((step) => step.phase === 'running'));
    assert.ok(owner.isolated(saved.lanes[0].projectId, saved.steps[0].sessionId)); assert.ok(!owner.isolated(saved.lanes[0].projectId, randomUUID()));
    await owner.tick(); assert.equal(collections, 0);
    completed = true; permission = true; await owner.tick(); assert.equal(collections, 0);
    permission = false; await owner.request({ action: 'pause', id }); await owner.tick(); assert.equal(collections, 0);
    await owner.request({ action: 'resume', id }); await owner.tick(); assert.equal(collections, 1);
    assert.equal(owner.snapshot(id).run.state, 'reviewing');
    await owner.tick(); const finalInput = sent.get(owner.snapshot(id).run.reviewer.sessionId);
    assert.match(finalInput.text, /SHARED_GOAL[\s\S]*VISIBLE_one[\s\S]*VISIBLE_two/); assert.ok(!finalInput.text.includes('PRIVATE_REASONING'));
    await owner.tick(); assert.equal(owner.snapshot(id).run.state, 'completed'); assert.equal(releases, 3);
    const results = await owner.request({ action: 'results', id }); assert.equal(results.steps.length, 3);
    assert.ok(results.steps.every((step) => !step.text.includes('PRIVATE_REASONING')));
    const originalReview = owner.snapshot(id).run.reviewer;
    await assert.rejects(owner.request({ action: 'accept', id, expectedTurnId: originalReview.turnId, tree: 'c'.repeat(40) }), /文件已变化/);
    await owner.request({ action: 'accept', id, expectedTurnId: originalReview.turnId, tree: 'b'.repeat(40) });
    assert.equal(owner.snapshot(id).run.acceptance.tree, 'b'.repeat(40));
    const delivery = { action: 'deliver', id, expectedTurnId: originalReview.turnId, tree: 'b'.repeat(40), deliveryId: randomUUID() };
    review.deliver = async (_run, _id, _tree, report, sources) => ({ report, sources });
    const exported = await owner.request(delivery);
    assert.match(exported.report, /VISIBLE_one[\s\S]*VISIBLE_two/); assert.ok(!exported.report.includes('PRIVATE_REASONING')); assert.equal(exported.sources.length, 3);
    permission = true; await assert.rejects(owner.request(delivery), /状态已变化/); permission = false;
    await assert.rejects(owner.request({ ...delivery, expectedTurnId: randomUUID() }), /先验收/);
    const revision = { action: 'revise', id, expectedTurnId: originalReview.turnId, turnId: randomUUID(), instruction: 'REVISE_WITH_PREVIOUS_VISIBLE_RESULT' };
    await owner.request(revision); const revised = owner.snapshot(id).run;
    assert.equal(revised.reviewer.sessionId, originalReview.sessionId); assert.equal(revised.reviewer.turnId, revision.turnId); assert.equal(revised.reviewHistory[0].turnId, originalReview.turnId);
    assert.deepEqual(revised.steps.map((step) => step.turnId), saved.steps.map((step) => step.turnId)); assert.equal(revised.acceptance, undefined);
    await assert.rejects(owner.request(delivery), /先验收/);
    const progress = await readFile(owner.file, 'utf8'); await owner.request(revision); assert.equal(await readFile(owner.file, 'utf8'), progress);
    await assert.rejects(owner.request({ ...revision, instruction: 'different content' }), /标识/);
    await assert.rejects(owner.request({ ...revision, turnId: randomUUID() }), /回合已变化/);
    await owner.tick(); assert.match(sent.get(originalReview.sessionId).text, /REVISE_WITH_PREVIOUS_VISIBLE_RESULT[\s\S]*VISIBLE_one/);
    assert.ok(!(await readFile(path.join(review.directory, id, `${revision.turnId}.review-context.md`), 'utf8')).includes('PRIVATE_REASONING'));
    await owner.tick(); assert.equal(owner.snapshot(id).run.state, 'completed');
    await assert.rejects(owner.request({ action: 'accept', id, expectedTurnId: originalReview.turnId, tree: 'b'.repeat(40) }), /回合已变化/);
    await owner.stop(); const restored = new Parallel({ dataDir, client: async () => client, review }); await restored.start();
    assert.equal(restored.snapshot(id).run.state, 'completed'); await restored.tick(); assert.equal(sent.size, 3); await restored.stop();
  } finally { await owner.stop(); }
});

test('a late release from the preceding round cannot finish a newly submitted revision', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'studio-parallel-')), id = randomUUID();
  const review = { directory: path.join(dataDir, 'desktop-worktrees') }, directory = path.join(review.directory, id);
  await mkdir(directory, { recursive: true }); await writeFile(path.join(directory, 'context.md'), 'branch context');
  const step = (configId, phase = 'completed') => ({ configId, instruction: 'Synthetic work', sessionId: randomUUID(), turnId: randomUUID(), phase });
  const initial = { id, projectId: 'original', goal: 'Synthetic', state: 'reviewing', steps: [step('one'), step('two')], reviewer: step('one', 'running'), review: { projectId: 'review', path: path.join(directory, 'review') }, base: 'a'.repeat(40), lanes: [1, 2].map((index) => ({ projectId: `lane-${index}`, path: path.join(directory, `worker-${index}`) })) };
  let release, entered, releases = 0, sends = 0;
  const held = new Promise((resolve) => { release = resolve; }), observed = new Promise((resolve) => { entered = resolve; });
  const author = { read: async () => ({ meta: { status: { type: 'idle' } }, turns: [{ id: initial.reviewer.turnId, role: 'user' }, { role: 'assistant', userTurnId: initial.reviewer.turnId, finished: true, items: [{ type: 'text', text: 'previous completed review' }] }] }),
    releaseIdle: async () => { if (++releases === 1) { entered(); await held; } }, send: async () => { ++sends; } };
  const owner = new Parallel({ dataDir, review, client: async () => author }); await owner.start();
  try {
    await owner.save((runs) => runs.push(initial));
    const oldTick = owner.tick(); await observed;
    await owner.request({ action: 'pause', id }); const turnId = randomUUID();
    await owner.request({ action: 'revise', id, expectedTurnId: initial.reviewer.turnId, turnId, instruction: 'new independent revision' });
    release(); await oldTick;
    assert.equal(owner.snapshot(id).run.state, 'reviewing'); assert.equal(owner.snapshot(id).run.reviewer.phase, 'queued'); assert.equal(owner.snapshot(id).run.reviewer.turnId, turnId);
    await owner.tick(); assert.equal(sends, 1); assert.equal(owner.snapshot(id).run.reviewer.phase, 'running');
  } finally { release(); await owner.stop(); }
});

test('failed branch retry retains the workspace and successful sibling, shares visible results and rejects uncertain writes', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'studio-parallel-')), id = randomUUID(), sent = [];
  const review = { directory: path.join(dataDir, 'desktop-worktrees'), workspace: async () => {}, collect: async () => [] }, directory = path.join(review.directory, id); await mkdir(directory, { recursive: true });
  const step = (configId, phase) => ({ configId, instruction: `Synthetic ${configId}`, sessionId: randomUUID(), turnId: randomUUID(), phase });
  const run = { id, projectId: 'original', goal: 'Retry only failed work', state: 'paused', resumeState: 'running', steps: [step('one', 'completed'), step('two', 'failed')], reviewer: step('one', 'queued'), lanes: [1, 2].map((index) => ({ projectId: `lane-${index}`, path: path.join(directory, `worker-${index}`) })), review: { projectId: 'review', path: path.join(directory, 'review') }, base: 'a'.repeat(40) };
  const author = { releaseIdle: async () => {}, send: async (input) => { sent.push(input); }, read: async ({ sessionId }) => {
    const current = sent.findLast((input) => input.sessionId === sessionId), original = run.steps.find((step) => step.sessionId === sessionId);
    const turnId = current?.turnId || original.turnId, failed = !current && sessionId === run.steps[1].sessionId;
    return { meta: { status: { type: 'idle' } }, turns: [{ id: turnId, role: 'user', status: failed ? 'failed' : 'handled' }, { id: randomUUID(), role: 'assistant', userTurnId: turnId, finished: true, items: [{ type: 'text', text: failed ? 'FAILED_VISIBLE' : 'HEALTHY_VISIBLE' }, { type: 'reasoning', text: 'NEVER_SHARE_REASONING' }] }] };
  } };
  const owner = new Parallel({ dataDir, client: async () => author, review }); await owner.start();
  try {
    await owner.save((runs) => runs.push(run));
    const request = { action: 'retry', id, index: 1, expectedTurnId: run.steps[1].turnId, turnId: randomUUID(), instruction: 'Fix failed part' };
    await owner.save((runs) => { runs[0].steps[1].phase = 'dispatching'; });
    await assert.rejects(owner.request(request), /未知回执/); await owner.save((runs) => { runs[0].steps[1].phase = 'failed'; });
    await owner.request(request); const progress = await readFile(owner.file, 'utf8'); await owner.request(request); assert.equal(await readFile(owner.file, 'utf8'), progress);
    const retried = owner.snapshot(id).run; assert.deepEqual(retried.steps[0], run.steps[0]); assert.equal(retried.steps[1].sessionId, run.steps[1].sessionId); assert.equal(retried.steps[1].attempts[0].turnId, run.steps[1].turnId);
    await owner.tick(); assert.equal(sent.length, 1); assert.equal(sent[0].projectId, run.lanes[1].projectId); assert.match(sent[0].text, /FAILED_VISIBLE[\s\S]*HEALTHY_VISIBLE/); assert.ok(!sent[0].text.includes('NEVER_SHARE_REASONING'));
    await owner.tick(); assert.equal(owner.snapshot(id).run.state, 'reviewing');
    await owner.stop(); const restored = new Parallel({ dataDir, client: async () => author, review }); await restored.start(); assert.equal(restored.snapshot(id).run.steps[1].attempts.length, 1); assert.equal(sent.length, 1); await restored.stop();
  } finally { await owner.stop(); }
});

test('unknown dispatch and restart reuse the exact frozen payload after notes change; corrupt snapshots never resend', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'studio-parallel-')), id = randomUUID(), calls = [];
  const review = { directory: path.join(dataDir, 'desktop-worktrees') }, directory = path.join(review.directory, id); await mkdir(directory, { recursive: true });
  const step = (configId, phase) => ({ configId, instruction: 'Synthetic work', sessionId: randomUUID(), turnId: randomUUID(), phase });
  const run = { id, projectId: 'original', goal: 'Frozen desktop input', state: 'running', context: { revision: 1, text: 'FIRST_NOTES' }, steps: [step('one', 'queued'), step('two', 'completed')], reviewer: step('one', 'queued'), lanes: [1, 2].map((index) => ({ projectId: `lane-${index}`, path: path.join(directory, `worker-${index}`) })), review: { projectId: 'review', path: path.join(directory, 'review') }, base: 'a'.repeat(40) };
  const author = { send: async (input) => { calls.push(structuredClone(input)); throw Error('synthetic unknown receipt'); } };
  const owner = new Parallel({ dataDir, review, client: async () => author }); await owner.start();
  try {
    const empty = await owner.projectContext.get('original');
    await owner.projectContext.save('original', 0, { ...empty.fields, decisions: 'PROJECT_FIRST_DECISION' });
    await owner.save((runs) => runs.push(run)); await owner.tick(); assert.equal(calls.length, 1); assert.match(calls[0].text, /FIRST_NOTES/);
    assert.match(calls[0].text, /PROJECT_FIRST_DECISION/);
    const frozen = await owner.request({ action: 'input', id, turnId: run.steps[0].turnId }); assert.equal(frozen.notes.revision, 1);
    await owner.request({ action: 'notes', id, expectedRevision: 1, notes: 'SECOND_NOTES' });
    await owner.projectContext.save('original', 1, { ...empty.fields, decisions: 'PROJECT_SECOND_DECISION' });
    assert.equal(frozen.projectContext.revision, 1); assert.equal(frozen.projectContext.fields.decisions, 'PROJECT_FIRST_DECISION');
    await assert.rejects(owner.request({ action: 'notes', id, expectedRevision: 1, notes: 'stale overwrite' }), /版本已变化/);
    await owner.stop(); const restored = new Parallel({ dataDir, review, client: async () => author }); await restored.start();
    try {
      await restored.request({ action: 'resume', id }); await restored.tick(); assert.deepEqual(calls[1], calls[0]); assert.equal(restored.snapshot(id).run.context.text, 'SECOND_NOTES');
      const file = path.join(directory, `${run.steps[0].turnId}.input.json`); await writeFile(file, '{}');
      await restored.request({ action: 'resume', id }); await restored.tick(); assert.equal(calls.length, 2); assert.match(restored.snapshot(id).run.error, /冻结输入已损坏/);
      await assert.rejects(restored.request({ action: 'input', id, turnId: run.steps[0].turnId }), /冻结输入已损坏/);
    } finally { await restored.stop(); }
  } finally { await owner.stop(); }
});

test('opted-in review repair uses a fresh input, respects permissions and its persisted round cap', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'studio-review-cycle-')), id = randomUUID(), directory = path.join(dataDir, 'desktop-worktrees', id); await mkdir(directory, { recursive: true }); await writeFile(path.join(directory, 'context.md'), 'visible branch context');
  const step = (configId, phase = 'completed') => ({ configId, instruction: 'Synthetic', sessionId: randomUUID(), turnId: randomUUID(), phase });
  const run = { id, projectId: 'original', goal: 'Review cycle', state: 'reviewing', steps: [step('one'), step('two')], reviewer: step('one', 'running'), lanes: [1, 2].map((n) => ({ projectId: `lane-${n}`, path: path.join(directory, `worker-${n}`) })), review: { projectId: 'review', path: path.join(directory, 'review') }, base: 'a'.repeat(40), reviewBudget: 1, autoReviewsUsed: 0 };
  let permission = true, sends = 0, owner, closing = true;
  const author = { releaseIdle: async () => { if (closing) { closing = false; throw Object.assign(Error('still finalizing'), { code: 'AGENT_STUDIO_SESSION_BUSY' }); } }, send: async (input) => { ++sends; assert.match(input.text, /AGENT_STUDIO_REVIEW=/); assert.match(input.text, /missing validation/); }, read: async () => { const current = owner.snapshot(id).run.reviewer; return { meta: { status: { type: 'idle' } }, turns: [{ role: 'user', id: current.turnId }, { role: 'assistant', userTurnId: current.turnId, finished: true, items: [{ type: 'text', text: 'AGENT_STUDIO_REVIEW={"status":"needs_changes","issues":"missing validation"}' }, ...(permission ? [{ permissionRequest: {} }] : [])] }] }; } };
  owner = new Parallel({ dataDir, review: { directory: path.dirname(directory) }, client: async () => author }); await owner.start();
  try {
    await owner.save((runs) => runs.push(run));
    await owner.tick(); assert.equal(owner.snapshot(id).run.autoReviewsUsed, 0); assert.equal(sends, 0);
    permission = false; await owner.tick(); assert.equal(owner.snapshot(id).run.state, 'reviewing'); assert.equal(owner.snapshot(id).run.reviewer.releaseChecks, 1); assert.equal(sends, 0);
    await owner.tick(); const queued = owner.snapshot(id).run; assert.equal(queued.state, 'reviewing'); assert.equal(queued.autoReviewsUsed, 1); assert.equal(queued.reviewHistory[0].turnId, run.reviewer.turnId); assert.notEqual(queued.reviewer.turnId, run.reviewer.turnId);
    await owner.tick(); assert.equal(sends, 1); await owner.tick(); assert.equal(owner.snapshot(id).run.state, 'completed'); assert.equal(owner.snapshot(id).run.reviewOutcome.status, 'needs_changes'); assert.equal(owner.snapshot(id).run.acceptance, undefined);
    await owner.tick(); assert.equal(sends, 1);
    await owner.save((runs) => { const row = runs.find((entry) => entry.id === id); row.state = 'reviewing'; row.reviewer.phase = 'running'; row.reviewer.releaseChecks = 20; });
    author.releaseIdle = async () => { throw Object.assign(Error('still finalizing'), { code: 'AGENT_STUDIO_SESSION_BUSY' }); };
    await owner.tick(); assert.equal(owner.snapshot(id).run.state, 'paused'); assert.match(owner.snapshot(id).run.error, /收尾尚未确认/); assert.equal(sends, 1);
    author.releaseIdle = async () => {}; await owner.request({ action: 'resume', id }); await owner.tick(); assert.equal(owner.snapshot(id).run.state, 'completed'); assert.equal(sends, 1);
    assert.equal(reviewVerdict('AGENT_STUDIO_REVIEW={"status":"ready","issues":""}\nAGENT_STUDIO_REVIEW={"status":"ready","issues":""}'), null);
    await owner.stop(); const restored = new Parallel({ dataDir, review: { directory: path.dirname(directory) }, client: async () => author }); await restored.start(); assert.equal(restored.snapshot(id).run.autoReviewsUsed, 1); await restored.tick(); assert.equal(sends, 1); await restored.stop();
  } finally { await owner.stop(); }
});

test('interrupted dispatch is paused on restart and corrupt workspace ownership cannot grant parallel execution', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'studio-parallel-'));
  const id = randomUUID(), step = (configId) => ({ configId, instruction: 'Synthetic assignment', sessionId: randomUUID(), turnId: randomUUID(), phase: 'dispatching' });
  const file = path.join(dataDir, 'desktop-parallel.json');
  const run = { id, projectId: 'original', goal: 'Synthetic', state: 'running', steps: [step('one'), step('two')], reviewer: step('one') };
  await writeFile(file, JSON.stringify({ version: 1, runs: [run] }));
  const review = { directory: path.join(dataDir, 'desktop-worktrees') };
  const owner = new Parallel({ dataDir, client: async () => { throw Error('must not dispatch'); }, review });
  await owner.start(); assert.equal(owner.snapshot(id).run.state, 'paused'); assert.deepEqual(owner.snapshot(id).run.steps.map((step) => step.turnId), run.steps.map((step) => step.turnId)); await owner.stop();
  run.lanes = [{ projectId: 'foreign', path: path.join(dataDir, 'outside-managed-worktrees') }];
  const raw = JSON.stringify({ version: 1, runs: [run] }); await writeFile(file, raw);
  const invalid = new Parallel({ dataDir, client: async () => {}, review }); await assert.rejects(invalid.start()); assert.ok(!invalid.owns('foreign'));
  assert.equal(await readFile(file, 'utf8'), raw);
});

test('long multilingual shared context stays below the existing input frame and retains the fuller artifact', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'studio-parallel-')), id = randomUUID();
  const review = { directory: path.join(dataDir, 'desktop-worktrees') }, directory = path.join(review.directory, id);
  await mkdir(directory, { recursive: true }); const context = '双方成果与验证。'.repeat(10000); await writeFile(path.join(directory, 'context.md'), context);
  let received;
  const owner = new Parallel({ dataDir, review, client: async () => ({ send: async (input) => { received = input; } }) });
  await owner.start();
  const step = (configId) => ({ configId, instruction: '核对分工'.repeat(400), sessionId: randomUUID(), turnId: randomUUID(), phase: 'completed' });
  try {
    await owner.save((runs) => runs.push({ id, projectId: 'original', goal: '共同目标'.repeat(2000), state: 'reviewing', steps: [step('one'), step('two')], reviewer: { ...step('one'), phase: 'queued' }, review: { projectId: 'review', path: path.join(directory, 'review') }, lanes: [1, 2].map((index) => ({ projectId: `lane-${index}`, path: path.join(directory, `worker-${index}`) })), base: 'a'.repeat(40) }));
    await owner.tick(); assert.ok(Buffer.byteLength(JSON.stringify(received)) <= 60000); assert.match(received.text, /内联内容已截断/); assert.ok(received.text.includes(path.join(directory, 'context.md')));
    assert.equal(await readFile(path.join(directory, 'context.md'), 'utf8'), context);
  } finally { await owner.stop(); }
});
