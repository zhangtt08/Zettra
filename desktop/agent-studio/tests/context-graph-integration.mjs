// Real local Lody owner plus synthetic ACP peers, optionally kept under real-time UI load.
import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { mkdtemp, mkdir, writeFile, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID, randomBytes, createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import http from 'node:http';
import { request as ownerRequest, socketPaths } from '../runtime/local-client.mjs';
import { stub } from './ui-harness/fixtures.mjs';
const desktop=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'), runtime=process.env.ZETTRA_VERIFICATION_RUNTIME||path.join(desktop,'runtime-dist');
const largeFiles=process.argv.includes('--large-files'), binaryBytes=6*1024*1024;
assert.ok(!(largeFiles&&process.argv.includes('--soak')), 'Use a separate fixture for the large-file test');
const runtimeHashes=async()=>Object.fromEntries(await Promise.all(['bridge.mjs','parallel.mjs','task-context.mjs','cli/index.js','cli/agent-studio-client.js']
  .map(async file=>[file,createHash('sha256').update(await readFile(path.join(runtime,file))).digest('hex')])));
const runtimeSha256=await runtimeHashes();
const fixture=await realpath(await mkdtemp(path.join(os.tmpdir(),'studio-context-graph-'))), data=path.join(fixture,'data'), native=path.join(fixture,'native'), projectPath=path.join(fixture,'project'), capture=path.join(fixture,'prompts.jsonl');
await Promise.all([data,native,projectPath].map((folder)=>mkdir(folder))); await writeFile(capture,'');
const binaryFiles=largeFiles?['b','c'].map(role=>role+'.bin'):[];
for(const file of binaryFiles)await writeFile(path.join(fixture,file),randomBytes(binaryBytes));
const execute=promisify(execFile), git=async(...args)=>(await execute('git',args,{cwd:projectPath,windowsHide:true})).stdout;
await git('init','--quiet'); await git('config','user.name','Synthetic'); await git('config','user.email','synthetic@invalid.local'); await git('config','core.autocrlf','false');
await writeFile(path.join(projectPath,'baseline.txt'),'BASELINE'); await git('add','.'); await git('commit','-qm','Synthetic baseline');
await writeFile(path.join(projectPath,'personal.txt'),'PRESERVED_DIRTY');
const index=await readFile(path.join(projectPath,'.git/index')), head=await git('rev-parse','HEAD'), status=await git('status','--porcelain=v1','-z');
const preserved=[path.join(native,'.codex/sessions/preserved.jsonl'),path.join(native,'.dsh/sessions/preserved.jsonl'),path.join(fixture,'unrelated/preserved.txt')];
for(const file of preserved){await mkdir(path.dirname(file),{recursive:true});await writeFile(file,'PRESERVED');}
const child=spawn(path.join(runtime,'node.exe'),[path.join(runtime,'bridge.mjs')],{env:{...process.env,LODY_DATA_DIR:data,AGENT_STUDIO_NATIVE_HOME:native},windowsHide:true,stdio:['pipe','pipe','inherit']});
const exited=once(child,'exit'), pending=new Map(), timings=[]; let sequence=0;
createInterface({input:child.stdout}).on('line',(line)=>{const row=JSON.parse(line),entry=pending.get(row.id);if(!entry)return;pending.delete(row.id);clearTimeout(entry.timer);row.ok?entry.resolve(row.result):entry.reject(Error(row.error));});
child.on('exit',()=>{for(const entry of pending.values()){clearTimeout(entry.timer);entry.reject(Error('Fixture bridge exited'));}pending.clear();});
function request(action,payload){const started=performance.now();return new Promise((resolve,reject)=>{const id=++sequence,timer=setTimeout(()=>{pending.delete(id);reject(Error('Timeout '+action));},90000);pending.set(id,{resolve:(value)=>{timings.push({action,ms:performance.now()-started});resolve(value);},reject,timer});child.stdin.write(JSON.stringify({id,action,payload})+'\n');});}
async function stopConfirmed(){const result=await request('stop');const receipt=JSON.parse(await readFile(path.join(data,'last-shutdown.json'),'utf8'));assert.equal(receipt.confirmed,true);assert.equal(receipt.exitCode,0);return result;}
async function until(check){const end=Date.now()+120000;while(Date.now()<end){const result=await check();if(result)return result;await delay(100);}throw Error('Synthetic acceptance deadline');}
async function settled(sessionId,turnId){return until(async()=>{const page=await request('chatRead',{sessionId}),turn=page.turns.find((row)=>row.role==='assistant'&&row.userTurnId===turnId);assert.ok(!page.turns.some((row)=>row.id===turnId&&['failed','canceled'].includes(row.status)));if(!turn?.finished||page.meta.status?.type!=='idle')return;const catalog=JSON.parse(await readFile(path.join(data,'workspace-catalog.json'),'utf8')), workspaceId=catalog.workspaces.find((row)=>row.state==='active').workspaceId;const live=await ownerRequest(socketPaths(data).control,'/machine-rpc',{method:'session/get-active-invocation-context',machineId:catalog.machine.machineId,workspaceId,params:{sessionId:turn.agent.sessionId}});return live.ok&&!live.result.active?page:undefined;});}
const reportRoot=process.env.ZETTRA_VERIFICATION_ROOT||path.join(desktop,'runtime/state/context-graph');await mkdir(reportRoot,{recursive:true});
const checks=[];let browser, browserExited, socket, server, soakReport, integrationReport;const cdpPending=new Map();
const assetFiles=['runtime-dist/bridge.mjs','runtime-dist/collaboration.mjs','runtime-dist/profile-backup.mjs','runtime-dist/profile-activation.mjs','runtime-dist/backup-archive.mjs','runtime-dist/profile-git.mjs','runtime-dist/parallel.mjs','runtime-dist/project-review.mjs','runtime-dist/task-graph.mjs','runtime-dist/project-context.mjs','runtime-dist/task-context.mjs','runtime-dist/cli/agent-studio-client.js','runtime-dist/cli/index.js','dist/app.js','dist/message-renderer.js','dist/runtime-ui.js','dist/collaboration-ui.js','dist/index.html','dist/parallel-ui.js','dist/project-context-ui.js','dist/app.css','dist/desktop.css','dist/desktop.js','dist/commands-ui.js'];
const assetHashes=async()=>Object.fromEntries(await Promise.all(assetFiles.map(async(file)=>{
  const target=file.startsWith('runtime-dist/')?path.join(runtime,file.slice('runtime-dist/'.length)):path.join(desktop,file);
  return [file,createHash('sha256').update(await readFile(target)).digest('hex')];
})));
try{
  assert.equal((await request('start')).state,'ready');
  const project=(await request('addProject',{path:projectPath})).find((row)=>row.name==='project');assert.ok(project);assert.equal(path.resolve(project.path).toLowerCase(),path.resolve(projectPath).toLowerCase());
  const configs={};for(const role of ['chat-one','chat-two','a','b','c','d','review'])configs[role]=await request('chatAddAgent',{name:'Synthetic '+role,agentType:'codex',cliType:'custom',customAcp:{command:path.join(runtime,'node.exe'),args:[path.join(desktop,'tests/fixtures/context-graph-acp.mjs'),role,capture,...(largeFiles?['--large-files']:[])]}});
  const blank=(await request('parallel',{action:'projectContext',projectId:project.id})).fields;
  await request('parallel',{action:'saveProjectContext',projectId:project.id,expectedRevision:0,context:{...blank,goal:'CONTEXT_VERSION_ONE'}});
  const first={sessionId:randomUUID(),turnId:randomUUID(),projectId:project.id,configId:configs['chat-one'].id,text:'VISIBLE_USER_REQUEST_ONE'};
  await request('chatSend',first);let page=await settled(first.sessionId,first.turnId), user=page.turns.find((row)=>row.id===first.turnId);
  assert.deepEqual(user.desktopProjectContext,{projectId:project.id,revision:1});assert.equal(user.items[0].text,first.text);assert.match(user.inputConfig.prompt,/CONTEXT_VERSION_ONE/);assert.ok(user.inputConfig.prompt.endsWith(first.text));const frozen=user.inputConfig.prompt;
  checks.push('ordinary chat injects structured project references without changing visible user text');
  const contextFile=path.join(data,'desktop-project-context.json'), originalContext=await readFile(contextFile);
  await writeFile(contextFile,'corrupt');assert.equal((await request('chatSend',first)).alreadyAccepted,true);
  await assert.rejects(request('chatSend',{...first,text:'DIFFERENT'}),/不同内容/);
  await assert.rejects(request('chatSend',{...first,turnId:randomUUID()}));await writeFile(contextFile,originalContext);
  checks.push('accepted retries keep their frozen prompt even if current context is unreadable; new sends fail safely');
  await request('parallel',{action:'saveProjectContext',projectId:project.id,expectedRevision:1,context:{...blank,goal:'CONTEXT_VERSION_TWO'}});
  await stopConfirmed();await request('start');page=await request('chatRead',{sessionId:first.sessionId});assert.equal(page.turns.find((row)=>row.id===first.turnId).inputConfig.prompt,frozen);
  const second={...first,turnId:randomUUID(),configId:configs['chat-two'].id,text:'VISIBLE_USER_REQUEST_TWO'};
  await request('chatSend',second);page=await settled(first.sessionId,second.turnId);user=page.turns.find((row)=>row.id===second.turnId);
  assert.equal(user.desktopProjectContext.revision,2);assert.match(user.inputConfig.prompt,/CONTEXT_VERSION_TWO/);assert.equal(user.items[0].text,second.text);
  let cursor=page.cursor, historical=[...page.turns];while(cursor){const older=await request('chatRead',{sessionId:first.sessionId,cursor});historical.unshift(...older.turns);cursor=older.cursor;}
  assert.equal(historical.find((row)=>row.id===first.turnId).inputConfig.prompt,frozen);assert.equal(historical.find((row)=>row.id===first.turnId).desktopProjectContext.revision,1);
  checks.push('restart and Agent switch retain the original snapshot while the next message adopts the latest project version');
  const legacyPath=path.join(fixture,'legacy-project');await mkdir(legacyPath);
  const legacyProject=(await request('addProject',{path:legacyPath})).find((row)=>row.name==='legacy-project');assert.ok(legacyProject);
  const legacy={...first,sessionId:randomUUID(),turnId:randomUUID(),projectId:legacyProject.id,text:'LEGACY_NO_REFERENCE'};
  await request('chatSend',legacy);const legacyPage=await settled(legacy.sessionId,legacy.turnId), legacyTurn=legacyPage.turns.find((row)=>row.id===legacy.turnId);
  assert.equal(legacyTurn.desktopProjectContext,undefined);assert.ok(!legacyTurn.inputConfig.prompt.includes('<agent-studio-project-reference-v1>'));
  await request('parallel',{action:'saveProjectContext',projectId:legacyProject.id,expectedRevision:0,context:{...blank,goal:'LATER_REFERENCE'}});
  assert.equal((await request('chatSend',legacy)).alreadyAccepted,true);const legacyRetry=await request('chatRead',{sessionId:legacy.sessionId});assert.equal(legacyRetry.turns.find((row)=>row.id===legacy.turnId).inputConfig.prompt,legacyTurn.inputConfig.prompt);
  checks.push('legacy no-reference turns retain their absence when references are later created and the same input is retried');
  const promptsBefore=(await readFile(capture,'utf8')).trim().split('\n').map(JSON.parse);assert.equal(promptsBefore.length,3);
  const graphId=randomUUID(), steps=['a','b','c','d'].map((role,index)=>({configId:configs[role].id,instruction:'Create '+role+'.txt using upstream references',dependsOn:[[],[0],[0],[1,2]][index]}));
  await assert.rejects(request('parallel',{action:'start',id:randomUUID(),projectId:project.id,goal:'cycle',steps:[{...steps[0],dependsOn:[1]},{...steps[1],dependsOn:[0]}],reviewer:{configId:configs.review.id,instruction:'Review'}}),/循环/);
  await request('parallel',{action:'start',id:graphId,projectId:project.id,goal:'SYNTHETIC_DIAMOND_GRAPH',steps,reviewer:{configId:configs.review.id,instruction:'Verify inherited a/b/c/d files and visible results'}});
  const run=await until(async()=>{const row=(await request('parallel',{action:'list',id:graphId})).run;if(row.state==='paused')throw Error(row.error||JSON.stringify(row));return row.state==='completed'?row:undefined;});
  const prompts=(await readFile(capture,'utf8')).trim().split('\n').map(JSON.parse), roles=prompts.slice(3).map((row)=>row.role);
  assert.equal(roles[0],'a');assert.equal(roles.at(-1),'review');assert.ok(roles.indexOf('d')>roles.indexOf('b')&&roles.indexOf('d')>roles.indexOf('c'));assert.equal(roles.length,5);
  for(const role of ['a','b','c','d','review'])assert.equal(await readFile(path.join(run.review.path,role+'.txt'),'utf8'),'FILE_'+role);
  assert.ok(run.lanes.every((lane)=>lane.patchDigest&&lane.resultTree&&lane.seedTree));
  checks.push('real Lody/ACP diamond graph dispatches only ready nodes and carries immutable file changes plus visible upstream outcomes');
  checks.push('independent sibling ACP prompts overlap in the same project before either can finish');
  if(largeFiles){
    const hash=async file=>createHash('sha256').update(await readFile(file)).digest('hex');
    for(const file of binaryFiles){
      const expected=await hash(path.join(fixture,file));
      for(const lane of [run.lanes[3],run.review])assert.equal(await hash(path.join(lane.path,file)),expected);
      const preview=await request('projectReview',{action:'read',projectId:run.review.projectId,file});
      assert.equal(preview.size,binaryBytes);assert.equal(preview.binary,true);assert.equal(preview.text,undefined);
    }
    const audit=await request('parallel',{action:'review',id:graphId});
    assert.deepEqual(audit.review.unmerged,[]);
    await request('parallel',{action:'accept',id:graphId,expectedTurnId:run.reviewer.turnId,tree:audit.review.tree});
    const delivery=await request('parallel',{action:'deliver',id:graphId,expectedTurnId:run.reviewer.turnId,tree:audit.review.tree,deliveryId:randomUUID()});
    const manifest=JSON.parse(await readFile(path.join(delivery.folder,'manifest.json'),'utf8')), patch=manifest.files.find(row=>row.name==='changes.patch');
    assert.ok(patch.bytes>binaryBytes*binaryFiles.length);assert.equal(await hash(path.join(delivery.folder,patch.name)),patch.sha256);
    checks.push('two concurrent 6 MiB binary branch files survive dependency transfer, review, metadata-only preview and verified exact-tree export');
  }
  const lineage=(prompt)=>prompt.split('\n').filter(line=>line.startsWith('来源 {')).map(line=>JSON.parse(line.slice(3)));
  const joinPrompt=prompts.find(row=>row.role==='d').prompt, reviewPrompt=prompts.find(row=>row.role==='review').prompt;
  for(const [at,role] of [[1,'b'],[2,'c']]){
    const step=run.steps[at], source=await request('chatRead',{sessionId:step.sessionId});
    const expected={workspaceId:source.meta.workspaceId,projectId:run.lanes[at].projectId,conversationId:step.sessionId,
      segmentId:step.sessionId,agentConfigId:step.configId,inputId:step.turnId,
      replyIds:source.turns.filter(turn=>turn.role==='assistant'&&turn.userTurnId===step.turnId).map(turn=>turn.id)};
    assert.ok(expected.replyIds.length);
    assert.deepEqual(lineage(joinPrompt).find(entry=>entry.inputId===step.turnId),expected,`joined ${role} source`);
    assert.deepEqual(lineage(reviewPrompt).find(entry=>entry.inputId===step.turnId),expected,`reviewed ${role} source`);
  }
  checks.push('actual downstream and reviewer ACP prompts carry the exact upstream project, conversation, input and reply identities');
  await stopConfirmed();await request('start');const restored=(await request('parallel',{action:'list',id:graphId})).run;assert.deepEqual(restored.lanes,run.lanes);assert.equal(restored.state,'completed');
  assert.equal((await readFile(capture,'utf8')).trim().split('\n').length,8);
  checks.push('finished graph survives restart without redispatching a node or reviewer');
  const noteSession = randomUUID();
  const noteSend = (configId, text) => ({ sessionId: noteSession, turnId: randomUUID(), configId, projectId: project.id, text });
  const previous = noteSend(configs['chat-one'].id, 'STICKY_CANDIDATE_FIRST');
  await request('chatSend', { ...previous, initialTaskContext: 'PINNED_CONSTRAINT_ONE' });
  let notePage = await settled(noteSession, previous.turnId);
  assert.equal((await request('taskContext', { action: 'read', sessionId: noteSession })).text, 'PINNED_CONSTRAINT_ONE');
  assert.ok(!notePage.turns.find(row => row.id === previous.turnId).items[0].text.includes('PINNED_CONSTRAINT_ONE'));
  for (let n = 0; n < 4; n++) {
    const item = noteSend(configs['chat-one'].id, 'SHARED_MARKER_' + n + ' ' + 'historical evidence '.repeat(95));
    await request('chatSend', item);
    await settled(noteSession, item.turnId);
  }
  await request('taskContext', { action: 'save', sessionId: noteSession, expectedRevision: 1, text: 'PINNED_CONSTRAINT_TWO' });
  await assert.rejects(request('taskContext', { action: 'save', sessionId: noteSession, expectedRevision: 1, text: 'STALE_OVERWRITE' }), /已更新/);
  assert.equal((await request('chatSend', { ...previous, initialTaskContext: 'PINNED_CONSTRAINT_ONE' })).alreadyAccepted, true);
  assert.equal((await request('taskContext', { action: 'read', sessionId: noteSession })).text, 'PINNED_CONSTRAINT_TWO');
  await stopConfirmed(); await request('start');
  const next = noteSend(configs['chat-two'].id, 'Continue SHARED_MARKER_0');
  const captureBefore = await readFile(capture, 'utf8');
  const preview = await request('chatContextPreview', { sessionId: noteSession, configId: next.configId, text: next.text });
  assert.equal(preview.taskContext, 'PINNED_CONSTRAINT_TWO');
  assert.ok(preview.excerpts.some(row => row.excerpt.includes('SHARED_MARKER_0') && row.source));
  assert.equal(await readFile(capture, 'utf8'), captureBefore);
  assert.equal((await request('chatRead', { sessionId: noteSession })).meta.configId, previous.configId);
  await request('chatSend', next); notePage = await settled(noteSession, next.turnId);
  const delivered = notePage.turns.find(row => row.id === next.turnId).inputConfig.prompt;
  assert.match(delivered, /PINNED_CONSTRAINT_TWO/);
  for (const row of preview.excerpts) assert.ok(delivered.includes(JSON.stringify({ source: row.source, excerpt: row.excerpt }).replace(/</g, '\\u003c')));
  const follow = noteSend(next.configId, 'Continue SHARED_MARKER_0');
  await request('chatSend', follow); await settled(noteSession, follow.turnId);
  const promptsAfter = (await readFile(capture, 'utf8')).trim().split('\n').map(JSON.parse);
  const historicalBytes = (prompt) => Buffer.byteLength(prompt.split('<shared_sources>\n')[1].split('\n</shared_sources>')[0]);
  const [initialDelivery, followDelivery] = promptsAfter.slice(-2).map(row => row.prompt);
  assert.ok(historicalBytes(initialDelivery) > 6000 && historicalBytes(followDelivery) <= 6000);
  assert.match(followDelivery, /PINNED_CONSTRAINT_TWO/);
  assert.match(followDelivery, /SHARED_MARKER_0/);
  assert.match(followDelivery, /VISIBLE_chat-one/);
  checks.push('notes persist across restart and switching; preview mirrors actual delivery and later turns keep relevant evidence below 6000 bytes');
  const relayId = randomUUID();
  const relayRequest = { action: 'start', id: relayId, goal: 'SYNTHETIC_RELAY_WITH_NOTE', taskContext: 'PINNED_RELAY_CONSTRAINT',
    projectId: project.id, steps: [previous.configId, next.configId].map(configId => ({ configId, instruction: 'Check the given evidence' })) };
  await request('collaboration', relayRequest);
  await assert.rejects(request('collaboration', { ...relayRequest, taskContext: 'DIFFERENT_RELAY_CONSTRAINT' }), /不同内容/);
  const relayResult = await until(async () => {
    const result = await request('collaboration', { action: 'list', id: relayId });
    const run = result.run;
    assert.notEqual(run.state, 'paused', run.error);
    return run.state === 'completed' ? run : undefined;
  });
  const relayPrompts = (await readFile(capture, 'utf8')).trim().split('\n').map(JSON.parse).slice(-2);
  assert.deepEqual(relayPrompts.map(row => row.role), ['chat-one', 'chat-two']);
  assert.ok(relayPrompts.every(row => row.prompt.includes('<task_context>"PINNED_RELAY_CONSTRAINT"</task_context>')));
  assert.equal((await request('taskContext', { action: 'read', sessionId: relayResult.sessionId })).text, 'PINNED_RELAY_CONSTRAINT');
  checks.push('both native segments in a relay receive the same frozen note and retain it after completion');
  const verifyOriginal=async()=>{assert.deepEqual(await readFile(path.join(projectPath,'.git/index')),index);assert.equal(await git('rev-parse','HEAD'),head);assert.equal(await git('status','--porcelain=v1','-z'),status);for(const file of preserved)assert.equal(await readFile(file,'utf8'),'PRESERVED');};
  await verifyOriginal();checks.push('original dirty worktree, index, HEAD and synthetic native/unrelated sentinels remain unchanged');
  assert.deepEqual(await runtimeHashes(),runtimeSha256);
  integrationReport={ok:true,checks,fixture,runtimeSha256,testedAt:new Date().toISOString(),...(largeFiles?{binaryBytes,binaryFiles:binaryFiles.length,availableParallelism:os.availableParallelism(),nodeOptions:process.env.NODE_OPTIONS}: {})};
  console.log(JSON.stringify({phase:'integration-complete',ok:true,checks:checks.length,fixture}));
  if(process.argv.includes('--soak')){
    const token=randomUUID(), dist=path.join(desktop,'dist');
    const shim=stub+`\nconst nativeFixtureInvoke=window.__TAURI__.core.invoke; window.__TAURI__.core.invoke=async(command,args)=>{if(command!=='runtime_request')return nativeFixtureInvoke(command,args);const response=await fetch('/__runtime',{method:'POST',headers:{'x-verification-token':${JSON.stringify(token)}},body:JSON.stringify(args)});const result=await response.json();if(!result.ok)throw Error(result.error);return result.value;};`;
    server=http.createServer(async(req,res)=>{try{const url=new URL(req.url,'http://127.0.0.1');if(url.pathname==='/__stub.js'){res.setHeader('content-type','text/javascript');res.end(shim);return;}if(url.pathname==='/__runtime'){if(req.method!=='POST'||req.headers['x-verification-token']!==token){res.writeHead(403);res.end();return;}let body='';for await(const chunk of req){body+=chunk;if(Buffer.byteLength(body)>65536)throw Error('oversized fixture request');}const {action,payload}=JSON.parse(body);const value=await request(action,payload);res.setHeader('content-type','application/json');res.end(JSON.stringify({ok:true,value}));return;}
      const file=url.pathname==='/'?'index.html':url.pathname.slice(1), target=path.resolve(dist,file);if(!target.startsWith(dist+path.sep))throw Error('foreign fixture asset');let body=await readFile(target);if(file==='index.html')body=String(body).replace('<head>', '<head><script src="/__stub.js"></script>');res.setHeader('content-type',({'.html':'text/html','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml'})[path.extname(file)]||'application/octet-stream');res.end(body);
    }catch(error){res.setHeader('content-type','application/json');res.end(JSON.stringify({ok:false,error:String(error)}));}});
    await new Promise((resolve)=>server.listen(0,'127.0.0.1',resolve));const profile=path.join(fixture,'browser');await mkdir(profile);
    assert.ok(process.env.CHROME_PATH,'Set CHROME_PATH for the owned soak browser');browser=spawn(process.env.CHROME_PATH,['--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--no-proxy-server','--disable-background-networking','--remote-debugging-port=0','--user-data-dir='+profile,'--window-size=1536,1024',...(process.env.AGENT_STUDIO_TEST_NO_SANDBOX==='1'?['--no-sandbox']:[]),'http://127.0.0.1:'+server.address().port+'/'],{windowsHide:true,stdio:'ignore'});browserExited=once(browser,'exit');
    const port=await until(async()=>{try{return Number((await readFile(path.join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0]);}catch{return undefined;}}), targets=await(await fetch('http://127.0.0.1:'+port+'/json/list')).json(), target=targets.find((row)=>row.type==='page');assert.ok(target);
    socket=new WebSocket(target.webSocketDebuggerUrl);await once(socket,'open');let id=0;const errors=[];
    socket.addEventListener('message',({data})=>{const value=JSON.parse(data);if(value.method==='Runtime.exceptionThrown')errors.push(value.params.exceptionDetails.text);const row=cdpPending.get(value.id);if(row){cdpPending.delete(value.id);clearTimeout(row.timer);value.error?row.reject(Error(value.error.message)):row.resolve(value.result);}});
    const send=(method,params={})=>new Promise((resolve,reject)=>{const next=++id,timer=setTimeout(()=>{cdpPending.delete(next);reject(Error('CDP timeout '+method));},10000);cdpPending.set(next,{resolve,reject,timer});socket.send(JSON.stringify({id:next,method,params}));});
    const evaluate=async(expression)=>{const result=await send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(result.exceptionDetails)throw Error(result.exceptionDetails.text);return result.result.value;};
    await send('Runtime.enable');await send('Performance.enable');await until(()=>evaluate('Boolean(window.AgentStudioRuntime && window.AgentStudioParallel && window.AgentStudioProjectContext)'));await evaluate('window.AgentStudioRuntime.ensureReady()');
    const minutes=Number(process.env.ZETTRA_SOAK_MINUTES??'35');
    assert.ok(Number.isInteger(minutes)&&minutes>=35&&minutes<=4320,'Soak duration must be 35 to 4320 minutes');
    const samples=[], interactions=[], resources=[], durationMs=minutes*60*1000, startHashes=await assetHashes(), started=Date.now();
    const interval=minutes>60?30000:5000, sampleEvery=minutes>60?10:6;
    let cycle=0, lastCycle=started, longestGapMs=0;
    async function sample(){await send('HeapProfiler.collectGarbage');const stats=await send('Performance.getMetrics');samples.push({elapsedMs:Date.now()-started,...Object.fromEntries(stats.metrics.filter((row)=>['JSHeapUsedSize','Nodes','TaskDuration','ScriptDuration','LayoutCount'].includes(row.name)).map((row)=>[row.name,row.value]))});}
    async function resource(){const {stdout}=await execute('powershell.exe',['-NoProfile','-Command','Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,WorkingSetSize,PrivatePageCount,KernelModeTime,UserModeTime | ConvertTo-Json -Compress'],{windowsHide:true});const rows=JSON.parse(stdout),owned=new Set([child.pid,browser.pid]);let added;do{added=false;for(const row of rows)if(owned.has(row.ParentProcessId)&&!owned.has(row.ProcessId)){owned.add(row.ProcessId);added=true;}}while(added);const selected=rows.filter((row)=>owned.has(row.ProcessId)), browserIds=new Set([browser.pid]);let grew;do{grew=false;for(const row of selected)if(browserIds.has(row.ParentProcessId)&&!browserIds.has(row.ProcessId)){browserIds.add(row.ProcessId);grew=true;}}while(grew);const breakdown=Object.fromEntries(['interface','bridge','engine'].map((group)=>{const subset=selected.filter((row)=>group==='interface'?browserIds.has(row.ProcessId):group==='bridge'?row.ProcessId===child.pid:!browserIds.has(row.ProcessId)&&row.ProcessId!==child.pid);return [group,{processes:subset.length,workingSetMiB:subset.reduce((sum,row)=>sum+Number(row.WorkingSetSize),0)/1048576,privateMiB:subset.reduce((sum,row)=>sum+Number(row.PrivatePageCount),0)/1048576}];}));resources.push({elapsedMs:Date.now()-started,breakdown,processes:selected.length,workingSetMiB:selected.reduce((sum,row)=>sum+Number(row.WorkingSetSize),0)/1048576,privateMiB:selected.reduce((sum,row)=>sum+Number(row.PrivatePageCount),0)/1048576,cpuSeconds:selected.reduce((sum,row)=>sum+(Number(row.KernelModeTime)+Number(row.UserModeTime))/1e7,0)});}
    await sample();await resource();console.log(JSON.stringify({phase:'soak-start',startedAt:new Date(started).toISOString(),durationMs}));
    while(Date.now()-started<durationMs){
      const now=Date.now();longestGapMs=Math.max(longestGapMs,now-lastCycle);lastCycle=now;
      const before=performance.now();await evaluate(`(async()=>{window.AgentStudioRuntime.open();await new Promise(r=>setTimeout(r,30));for(const tab of ['projects','agents','general'])document.querySelector('[data-settings-tab="'+tab+'"]').click();window.AgentStudioRuntime.close();document.querySelector('[data-session="${first.sessionId}"]')?.click();await new Promise(r=>setTimeout(r,60));document.querySelector('#new-chat').click();await window.AgentStudioProjectContext.open(${JSON.stringify(project.id)});document.querySelector('[data-project-context-close]').click();await window.AgentStudioParallel.open();document.querySelector('[data-parallel-close]').click();window.__calls.length=0;return true;})()`);interactions.push(performance.now()-before);
      assert.equal((await request('status')).state,'ready');await request('chatRead',{sessionId:first.sessionId});await request('projects');cycle++;
      if(cycle%sampleEvery===0){await sample();await resource();await writeFile(path.join(reportRoot,'soak-progress.json'),JSON.stringify({elapsedMs:Date.now()-started,cycles:cycle,longestGapMs,samples:samples.at(-1),resources:resources.at(-1),errors},null,2));console.log(JSON.stringify({phase:'soak-progress',elapsedMs:Date.now()-started,cycles:cycle,heapMiB:samples.at(-1).JSHeapUsedSize/1048576,errors:errors.length}));}
      await delay(Math.min(interval,Math.max(0,durationMs-(Date.now()-started))));
    }
    await sample();await resource();await verifyOriginal();assert.deepEqual(errors,[]);assert.ok(Date.now()-started>=durationMs);
    assert.ok(samples.length>=Math.min(50,Math.floor(durationMs/(interval*sampleEvery+5000))-1));
    if(minutes>60)assert.ok(longestGapMs<10*60*1000,'Observed an unexpected gap in multi-day activity');
    const percentile=(values,p)=>[...values].sort((a,b)=>a-b)[Math.min(values.length-1,Math.floor(values.length*p))];
    const endHashes=await assetHashes();assert.deepEqual(endHashes,startHashes);
    soakReport={ok:true,startedAt:new Date(started).toISOString(),requestedDurationMs:durationMs,elapsedMs:Date.now()-started,cycles:cycle,longestGapMs,realEngine:true,syntheticAgents:true,headlessChromium:true,errors,samples,resources,interactionMs:{p50:percentile(interactions,.5),p95:percentile(interactions,.95),max:Math.max(...interactions)},requests:timings.length,readMs:{p50:percentile(timings.filter((row)=>row.action==='chatRead').map((row)=>row.ms),.5),p95:percentile(timings.filter((row)=>row.action==='chatRead').map((row)=>row.ms),.95)},fixture,assetHashes:startHashes,assetsUnchanged:true};
    const screenshot=await send('Page.captureScreenshot',{format:'png'});await writeFile(path.join(reportRoot,'soak-window.png'),Buffer.from(screenshot.data,'base64'));
    socket.send(JSON.stringify({id:++id,method:'Browser.close'}));await Promise.race([browserExited,delay(10000).then(()=>{throw Error('Owned browser did not exit');})]);browser=undefined;
  }
}finally{
  if(socket){socket.close();for(const row of cdpPending.values()){clearTimeout(row.timer);row.reject(Error('Fixture browser closed'));}cdpPending.clear();}
  if(browser){browser.kill();await browserExited;}
  if(server)await new Promise((resolve)=>server.close(resolve));
  let shutdown, exitCode;
  try {shutdown=await stopConfirmed();} finally {child.stdin.end();[exitCode]=await exited;}
  if(integrationReport){
    assert.equal(shutdown.state,'stopped');assert.equal(exitCode,0);
    integrationReport.shutdown={confirmed:true,exitCode};
    await writeFile(path.join(reportRoot,'report.json'),JSON.stringify(integrationReport,null,2));
  }
  if(soakReport){assert.equal(shutdown.state,'stopped');assert.equal(exitCode,0);const receipt=JSON.parse(await readFile(path.join(data,'last-shutdown.json'),'utf8'));assert.equal(receipt.confirmed,true);assert.equal(receipt.exitCode,0);soakReport.shutdownReceipt=receipt;soakReport.ownedProcessesExited=true;soakReport.bridgeExitCode=exitCode;await writeFile(path.join(reportRoot,'soak-report.json'),JSON.stringify(soakReport,null,2));console.log(JSON.stringify({phase:'soak-complete',ok:true,elapsedMs:soakReport.elapsedMs,cycles:soakReport.cycles}));}
}
