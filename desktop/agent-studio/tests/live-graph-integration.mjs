// Opt-in real accounts, new private conversations/project; do not export credentials or transcripts.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { mkdir, mkdtemp, readFile, writeFile, cp, realpath } from 'node:fs/promises';
import { watch } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID, createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { ProjectReview } from '../runtime/project-review.mjs';
import { livePermissionScope } from './live-permission-scope.mjs';
const desktop=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const runtime=process.env.ZETTRA_VERIFICATION_RUNTIME || path.join(desktop,'runtime-dist');
const inspecting=process.argv.includes('--inspect');
const leading=process.argv.includes('--lead');
const handingOff=process.argv.includes('--handoff');
const forking=process.argv.includes('--fork');
const moving=process.argv.includes('--move');
if(!inspecting&&!process.argv.includes('--live'))throw Error('真实协作验收须显式指定 --live；--inspect 只读取能力目录。');
if([inspecting,leading,handingOff,forking,moving].filter(Boolean).length>1)throw Error('Choose one acceptance mode.');
const gatewayModel=(preset,model)=>{if(preset==='zcode')return /^magpie[\\/]/.test(model.id);if(preset==='deepseek'&&model.id.startsWith('dsh-route:')){try{return JSON.parse(Buffer.from(model.id.slice(10),'base64url').toString('utf8'))[0].startsWith('magpie');}catch{return false;}}return false;};
const parent=process.env.ZETTRA_VERIFICATION_ROOT || path.join(os.homedir(),'AppData/Local/AgentStudioVerification');
await mkdir(parent,{recursive:true});
const data=await mkdtemp(path.join(parent,'studio-live-graph-')), projectPath=path.join(data,'project'); await mkdir(projectPath);
const runtimeHashes=async()=>Object.fromEntries(await Promise.all(['bridge.mjs','collaboration.mjs','parallel.mjs','task-graph.mjs','cli/agent-studio-client.js','cli/index.js'].map(async (file)=>[
 file,createHash('sha256').update(await readFile(path.join(runtime,file))).digest('hex'),
])));
const runtimeSha256=await runtimeHashes();
// Reuse verified program distributions only; account bindings belong to normal app startup.
const needsDsh=!moving&&!forking&&!handingOff&&!leading;
const distributions=moving?[]:needsDsh?['agent-binaries','npm-cache/_npx/38a0c23f971f9741']:['agent-binaries'];
for(const folder of distributions) await cp(path.join(desktop,'runtime/state/magpie-integration',folder),path.join(data,folder),{recursive:true}).catch((error)=>{if(error.code!=='ENOENT')throw error;});
if(needsDsh){
 assert.equal(JSON.parse(await readFile(path.join(data,'npm-cache/_npx/38a0c23f971f9741/node_modules/@deepseek-ai/dsh/package.json'),'utf8')).version,'0.2.1-rc.2');
}
const git=new ProjectReview({dataDir:data,projects:async()=>[],addProject:async()=>[]});
await git.command(projectPath,['init']); await git.command(projectPath,['config','user.name','Live acceptance']);await git.command(projectPath,['config','user.email','acceptance@invalid.local']);await git.command(projectPath,['config','core.autocrlf','false']);
await writeFile(path.join(projectPath,'package.json'),'{"private":true,"type":"module","scripts":{"test":"node --test"}}\n');
await writeFile(path.join(projectPath,'README.md'),'Small isolated collaboration acceptance project. No dependencies, commits, push, network or files outside this directory are needed.\n');
await git.command(projectPath,['add','.']);await git.command(projectPath,['commit','-m','Isolated acceptance baseline']);
const before=await readFile(path.join(projectPath,'.git/index')), head=(await git.command(projectPath,['rev-parse','HEAD'])).trim();
const child=spawn(path.join(runtime,'node.exe'),[path.join(runtime,'bridge.mjs')],{env:{...process.env,LODY_DATA_DIR:data,npm_config_cache:path.join(data,'npm-cache'),AGENT_STUDIO_NATIVE_HOME:undefined},windowsHide:true,stdio:['pipe','pipe','pipe']});
const exited=once(child,'exit'), pending=new Map();let seq=0;
child.stderr.resume(); child.stdin.on('error',()=>{});
createInterface({input:child.stdout}).on('line',(line)=>{let m;try{m=JSON.parse(line);}catch{return;}const item=pending.get(m.id);if(item){pending.delete(m.id);clearTimeout(item.timer);m.ok?item.resolve(m.result):item.reject(Error(m.error));}});
child.on('exit',()=>{for(const item of pending.values()){clearTimeout(item.timer);item.reject(Error('Live owner exited'));}pending.clear();});
const request=(action,payload)=>new Promise((resolve,reject)=>{const id=++seq,timer=setTimeout(()=>{pending.delete(id);reject(Error(`Timeout ${action}`));},350000);pending.set(id,{resolve,reject:(error)=>reject(Object.assign(error,{action})),timer});child.stdin.write(JSON.stringify({id,action,payload})+'\n');});
const probes=[],checks=[];let pausedForRestart=false, restarted=false, initialTurns, runId, exportedDelivery, failure, ok=false, reason='not_started';
const failureCategory=(message)=>[
 ['missing_gateway',/网关.*(不可用|离线|未运行)|gateway.*(unavailable|offline)|ECONNREFUSED/i],
 ['authentication',/auth(?:entication)? required|unauthorized|login required|请先登录/i],
 ['access_denied',/access denied|permission denied|EPERM|EACCES|拒绝访问/i],
 ['model_rejected',/model.*(not found|unsupported)|unsupported.*model|模型.*(不支持|不存在)/i],
 ['quota',/quota|rate.limit|额度|too many requests/i],
 ['timeout',/timeout|timed out|deadline|超时/i],
 ['missing_path',/ENOENT|无法找到|系统找不到/i],
].find(([,pattern])=>pattern.test(message))?.[0]||'unclassified';
const taskAction=leading?'collaboration':'parallel';
const relayRejections=new Set();
async function waitForRelay(predicate, label, {allowPaused=false}={}) {
 const end=Date.now()+180000;
 while(Date.now()<end) {
  const {run}=await request('collaboration',{action:'list',id:runId});
  if(predicate(run))return run;
  if(run.waiting) {
   const inputId=run.state==='planning'?run.planTurnId:run.steps[run.index]?.turnId;
   const page=await request('chatRead',{sessionId:run.sessionId});
   for(const turn of page.turns.filter(row=>row.role==='assistant'&&row.userTurnId===inputId)) for(const item of turn.items||[]) {
    const permission=item.permissionRequest;
    if(!permission||permission.outcome||relayRejections.has(permission.requestId))continue;
    const reject=permission.options?.find(option=>option.kind==='reject_once');
    if(!reject||relayRejections.size>=3)throw Error('Live commander did not continue within its text-only tool boundary');
    await request('chatPermission',{sessionId:run.sessionId,requestId:permission.requestId,optionId:reject.optionId});
    relayRejections.add(permission.requestId);
    console.log(JSON.stringify({phase:'text-only-permission-rejected',taskState:run.state}));
   }
  }
  if(run.error && (run.state==='planning' || run.state==='paused'&&!allowPaused)) {
   throw Error(`Live commander stopped in ${run.state}`);
  }
  await delay(250);
 }
 throw Error(`Live commander deadline: ${label}`);
}
async function waitForChat(sessionId, turnId, allowRead) {
 const end=Date.now()+180000;
 const answered=new Set();
 while(Date.now()<end) {
  const page=await request('chatRead',{sessionId});
  const input=page.turns.find(turn=>turn.id===turnId);
  if(['failed','canceled','delivery_unknown'].includes(input?.status)){
   const notice=page.turns.slice(page.turns.indexOf(input)+1).flatMap(turn=>turn.items||[]).find(item=>item.type==='system_notice'&&item.name==='chat_failed');
   const code=notice?.meta?.reason;
   throw Object.assign(Error('Live conversation input did not complete'),{action:'chatRead',inputStatus:input.status,
    ...(typeof code==='string'&&/^[a-z_]{1,64}$/.test(code)?{failureCode:code}:{}),
    ...(typeof notice?.meta?.message==='string'?{category:failureCategory(notice.meta.message)}:{})});
  }
  const reply=page.turns.find(turn=>turn.userTurnId===turnId&&turn.role==='assistant'&&turn.finished);
  if(reply&&page.meta.status?.type==='idle')return {page,reply};
  if(page.meta.status?.type==='requestPermission') {
   if(!allowRead)throw Error('Live handoff requested tools on a text-only task');
   for(const item of page.turns.flatMap(turn=>turn.items||[])){
    const permission=item.permissionRequest;
    if(!permission||permission.outcome||answered.has(permission.requestId))continue;
    const scope=permission._meta?.lodyPermissionScope;
    if(scope?.kind!=='read'||await livePermissionScope(item,allowRead)!=='workspace-file')throw Error('Live move requested a tool outside the destination file');
    const option=permission.options?.find(row=>row.kind==='allow_once');
    if(!option)throw Error('Live move file read lacked a one-time permission');
    await request('chatPermission',{sessionId,requestId:permission.requestId,optionId:option.optionId});
    answered.add(permission.requestId);
   }
  }
  await delay(250);
 }
 throw Error('Live handoff conversation deadline');
}
try{
 await request('start');const projects=await request('addProject',{path:projectPath}),project=projects.find((row)=>row.name==='project');assert.ok(project,'live project registration');
 const choices=[];
 for(const preset of moving?['codex']:forking||leading||handingOff?['qoder','codex']:['codex','qoder','zcode','deepseek']){
  try{
   const config=await request('chatConnectAgent',{preset});
   let probe;
   try{probe=await request('chatRefresh',{configId:config.id});}
   catch(error){
    const category=failureCategory(error.message);
    if(category==='authentication'||category==='access_denied')throw error;
    console.log(JSON.stringify({phase:'probe-retry',agent:preset,category}));
    await delay(1000);
    probe=await request('chatRefresh',{configId:config.id,force:true});
   }
   const current=probe.controls?.options?.find((option)=>option.category==='model')?.currentValue;
   const routes=preset==='deepseek'?(probe.models||[]).filter((row)=>row.id.startsWith('dsh-route:')&&JSON.parse(Buffer.from(row.id.slice(10),'base64url').toString('utf8'))[0].startsWith('magpie')):[];
   const model=routes.find((row)=>/minimax.*flash/i.test(row.name))||routes.find((row)=>/deepseek.*flash/i.test(row.name))||routes[0]||probe.models?.find((row)=>/auto\/minimax.*flash/i.test(row.id))||probe.models?.find((row)=>/deepseek.*flash|mini/i.test(row.id))||probe.models?.find((row)=>row.id===current)||probe.models?.[0];
   const available=!probe.error&&!probe.authRequired&&Boolean(model);probes.push({agent:preset,available,authRequired:Boolean(probe.authRequired),models:probe.models?.length||0,selectedModel:model?.id,...(['zcode','deepseek'].includes(preset)?{explicitGatewayModels:(probe.models||[]).filter((row)=>gatewayModel(preset,row)).length,otherModels:(probe.models||[]).filter((row)=>!gatewayModel(preset,row)).length}:{} )});
   if(available)choices.push({configId:config.id,model:model.id});console.log(JSON.stringify({phase:'probe',...probes.at(-1)}));
  }catch(error){
   const probeFailure=/timeout|timed out|deadline|超时/i.test(error.message)?'probe_timeout':'probe_failed';
   probes.push({agent:preset,available:false,probeFailure,category:failureCategory(error.message)});
   console.log(JSON.stringify({phase:'probe',...probes.at(-1)}));
  }
 }
 if(inspecting){ok=choices.length===4;reason='capabilities_only';checks.push('capability catalogs inspected in a new private owner; no prompt or inference dispatched');}
 else if(moving) {
  if(choices.length!==1){reason='authenticated_codex_required';throw Error(reason);}
  const [config]=choices, firstTurn=randomUUID(), nextTurn=randomUUID(), targetSessionId=randomUUID();
  const destination=path.join(data,'destination'), filename='workspace-move-marker.txt';
  const marker=`MOVE_CONTEXT_${randomUUID().slice(0,8)}`;
  const expected=`DESTINATION_${randomUUID().slice(0,8)}`;
  const wrong=`ORIGINAL_${randomUUID().slice(0,8)}`;
  await mkdir(destination);
  await writeFile(path.join(projectPath,filename),wrong);
  await writeFile(path.join(destination,filename),expected);
  const target=(await request('addProject',{path:destination})).find(row=>row.name==='destination');
  assert.ok(target);
  runId=randomUUID();
  await request('chatSend',{...config,sessionId:runId,projectId:project.id,turnId:firstTurn,text:`隔离验收。只回复 ${marker}，不用工具。`});
  const first=await waitForChat(runId,firstTurn);
  assert.ok(first.reply.items.some(item=>item.type==='text'&&item.text.includes(marker)));
  await request('stop');await request('start');
  const move={sessionId:runId,expectedSegmentId:runId,projectId:target.id,targetSessionId};
  assert.deepEqual(await request('chatMove',move),{sessionId:runId,projectId:target.id});
  await request('stop');await request('start');
  const bound=await request('chatRead',{sessionId:runId});
  assert.equal(bound.meta.activeSegmentId,targetSessionId);
  assert.deepEqual(bound.turns,[]);
  const historical=await request('chatRead',{sessionId:runId,cursor:bound.cursor});
  assert.ok(historical.turns.some(turn=>turn.id===first.reply.id&&turn.desktopProjectId===project.id));
  await request('chatSend',{...config,sessionId:runId,projectId:target.id,turnId:nextTurn,text:`只读当前工作目录下的相对文件 ${filename}。仅回复之前的 MOVE_CONTEXT 标记及该文件内容，不修改文件，不访问其他目录。`});
  const next=await waitForChat(runId,nextTurn,{root:destination,files:[filename]});
  const reply=next.reply.items.filter(item=>item.type==='text').map(item=>item.text).join('\n');
  assert.ok(reply.includes(marker)&&reply.includes(expected)&&!reply.includes(wrong),'Codex must recall the previous context and read only the destination marker');
  assert.equal(await readFile(path.join(projectPath,filename),'utf8'),wrong);
  assert.equal(await readFile(path.join(destination,filename),'utf8'),expected);
  checks.push('real Codex preserves conversation context and reads the destination-only relative file after moving and restarting');
  ok=true;reason='verified';
 }
 else if(forking){
  if(choices.length!==2){reason='authenticated_qoder_and_codex_required';throw Error(reason);}
  const [initial,config]=choices, firstTurn=randomUUID(), handoffTurn=randomUUID(), sourceSegmentId=randomUUID(),
   targetSessionId=randomUUID(), continuation=randomUUID();
  runId=randomUUID();
  const marker=`ZETTRA_FORK_${randomUUID().slice(0,8)}`;
  const priorMarker=`QODER_PRIOR_${randomUUID().slice(0,8)}`;
  await request('chatSend',{...initial,sessionId:runId,projectId:project.id,turnId:firstTurn,text:`这是隔离文本测试。只回复 ${priorMarker}，请勿使用工具。`});
  const original=await waitForChat(runId,firstTurn);
  assert.ok(original.reply.items.some(item=>item.type==='text'&&item.text.includes(priorMarker)));
  const handoff={...config,sessionId:runId,targetSessionId:sourceSegmentId,turnId:handoffTurn,
   expectedLastTurnId:original.page.turns.at(-1).id,context:`隔离测试已批准共享的标签为 ${marker}。下一条用户消息询问时再复述这个标签，不调用工具。`};
  for(let retry=0;;retry++) {
   try{await request('chatHandoff',handoff);break;}
   catch(error){if(retry>=5||!/仍在执行|请先停止当前回合/.test(error.message))throw error;await delay(500);}
  }
  const accepted=await waitForChat(runId,handoffTurn);
  const input={sessionId:runId,sourceSegmentId,sourceTurnId:accepted.reply.id,targetSessionId};
  let fork;
  for(let retry=0;;retry++) {
   try{fork=await request('chatFork',input);break;}
   catch(error){if(retry>=5||!/仍在执行|请先停止当前回合/.test(error.message))throw error;await delay(500);}
  }
  if(!fork.success)throw Error('Live Codex fork failed: '+fork.message);
  assert.equal(fork.sessionId,targetSessionId);
  await request('stop');await request('start');
  const branch=await request('chatRead',{sessionId:targetSessionId});
  assert.equal(branch.meta.projectId,project.id);
  assert.ok(branch.turns.some(turn=>turn.items.some(item=>item.name==='session_fork_origin'&&item.meta.sourceSessionId===sourceSegmentId&&item.meta.sourceTurnId===accepted.reply.id)));
  assert.ok(branch.cursor);
  const prior=await request('chatRead',{sessionId:targetSessionId,cursor:branch.cursor});
  assert.ok(prior.turns.some(turn=>turn.id===original.reply.id&&turn.agent.configId===initial.configId&&turn.items.some(item=>item.type==='text'&&item.text.includes(priorMarker))));
  assert.equal((await request('chatFork',input)).sessionId,targetSessionId);
  await request('chatSend',{...config,sessionId:targetSessionId,projectId:project.id,turnId:continuation,text:'只回复你从分叉前对话记得的 ZETTRA_FORK 测试标签，不调用工具。'});
  const result=await waitForChat(targetSessionId,continuation);
  assert.ok(result.reply.items.some(item=>item.type==='text'&&item.text.includes(marker)));
  assert.ok(!(await request('chatRead',{sessionId:runId})).turns.some(turn=>turn.id===continuation));
  checks.push('real Codex forks an owned reply, resumes the same independent target after restart and recalls the source marker without appending to the original');
  checks.push('a real Qoder-to-Codex handoff forks at the later native boundary and reopens the earlier Qoder reply with its original attribution');
  ok=true;reason='verified';
 }
 else if(handingOff) {
  if(choices.length!==2){reason='two_authenticated_agents_required';throw Error(reason);}
  const [source,target]=choices, firstTurn=randomUUID(), handoffTurn=randomUUID(), followup=randomUUID(), autoTurn=randomUUID();
  runId=randomUUID();
  const marker=`ZETTRA_HANDOFF_${randomUUID().slice(0,8)}`;
  const privateMarker=`ZETTRA_PRIVATE_${randomUUID().slice(0,8)}`;
  await request('chatSend',{...source,sessionId:runId,projectId:project.id,turnId:firstTurn,text:`这是隔离的纯文本验收。请只回复 ${privateMarker}，整个测试不使用工具。`});
  const first=await waitForChat(runId,firstTurn);
  const handoff={...target,sessionId:runId,targetSessionId:randomUUID(),turnId:handoffTurn,
   expectedLastTurnId:first.page.turns.at(-1).id,context:`这是用户已确认的交接。纯文本测试标签为 ${marker}，下一步等待用户询问时报告此标签。`};
  for(let retry=0;;retry++) {
   try{await request('chatHandoff',handoff);break;}
   catch(error){if(retry>=5||!/仍在执行|请先停止当前回合/.test(error.message))throw error;await delay(500);}
  }
  const acknowledged=await waitForChat(runId,handoffTurn);
  assert.equal(acknowledged.page.meta.configId,target.configId);
  assert.equal(acknowledged.page.meta.projectId,project.id);
  assert.equal(acknowledged.page.meta.pendingHandoff,undefined);
  await request('chatHandoff',handoff);
  assert.equal((await request('chatRead',{sessionId:runId})).count,acknowledged.page.count);
  await request('chatSend',{...target,sessionId:runId,projectId:project.id,turnId:followup,text:'仅用纯文本回复上一次交接记录中的 ZETTRA_HANDOFF 测试标签，不调用工具。'});
  const answered=await waitForChat(runId,followup);
  assert.ok(answered.reply.items.some(item=>item.type==='text'&&item.text.includes(marker)));
  assert.equal((await request('chatList')).filter(row=>row.id===runId).length,1);
  checks.push('two real providers share one conversation and project after confirmed handoff, repeat confirmation is inert, and the target recalls the approved context');
  await request('stop');await request('start');
  await request('chatSend',{...source,sessionId:runId,projectId:project.id,turnId:autoTurn,text:'请从接手摘要中找出 ZETTRA_HANDOFF 标签，只回复标签，不调用工具。'});
  const automatic=await waitForChat(runId,autoTurn);
  assert.ok(automatic.reply.items.some(item=>item.type==='text'&&item.text.includes(marker)));
  const frozen=automatic.page.turns.find(turn=>turn.id===autoTurn).inputConfig.prompt;
  const evidence=/<shared_sources>\n([\s\S]*?)\n<\/shared_sources>/.exec(frozen)?.[1].split('\n').map(JSON.parse);
  assert.ok(evidence?.some(row=>row.source?.turnId===answered.reply.id&&row.source.inputId===followup&&
    row.source.projectId===project.id&&row.source.agentConfigId===target.configId&&row.excerpt.includes(marker)));
  assert.ok(!frozen.includes(privateMarker));
  checks.push('a real downstream Qoder uses the sourced Codex reply after restart while the unapproved earlier input stays out of the frozen prompt');
  ok=true; reason='verified';
 }
 else if(leading) {
  if(choices.length!==2){reason='two_authenticated_agents_required';throw Error(reason);}
  runId=randomUUID();
  const goal='在两个不同 Agent 之间做一次纯文本接力。第一位独立选一个自己生成的六位数字作为本地测试标签，回复 FIRST_TAG=<六位数字> 并简述为什么可作为本地测试标签。第二位从第一位已完成的可见结果中读取同一数字，回复 FINAL_TAG=<相同六位数字> 并确认来源。请安排恰好两步。整个任务无需任何工具、文件、联网或权限，筹划中不要预填测试标签。';
  const {run:initial}=await request('collaboration',{action:'start',id:runId,projectId:project.id,goal,leadId:choices[0].configId});
  assert.equal(initial.state,'planning');
  assert.deepEqual(initial.steps,[]);
  console.log(JSON.stringify({phase:'lead-planning'}));
  const running=await waitForRelay(run=>run.steps[0]?.phase==='running','worker dispatch');
  assert.equal(running.steps.length,2);
  assert.deepEqual(new Set(running.steps.map(step=>step.configId)),new Set(choices.map(choice=>choice.configId)));
  checks.push('the real lead assigned two different connected providers from a goal with no manual assignments');
  const firstInput=running.steps[0].turnId, secondInput=running.steps[1].turnId;
  assert.equal((await request('chatCancel',{sessionId:running.sessionId})).success,true);
  const stopped=await waitForRelay(run=>run.state==='paused'&&run.steps[0]?.phase==='failed','observed cancellation',{allowPaused:true});
  assert.equal(stopped.steps[1].phase,'queued');
  let page=await request('chatRead',{sessionId:running.sessionId});
  assert.equal(page.turns.find(turn=>turn.id===firstInput)?.status,'canceled');
  checks.push('real worker cancellation was durable and did not dispatch the downstream worker');
  await request('stop');
  const receipt=JSON.parse(await readFile(path.join(data,'last-shutdown.json'),'utf8'));
  assert.equal(receipt.confirmed,true); assert.equal(receipt.exitCode,0);
  await request('start');
  const {run:restored}=await request('collaboration',{action:'list',id:runId});
  assert.equal(restored.state,'paused'); assert.equal(restored.sessionId,running.sessionId);
  assert.deepEqual(restored.steps.map(step=>step.turnId),[firstInput,secondInput]);
  const {run:retried}=await request('collaboration',{action:'resume',id:runId});
  assert.notEqual(retried.steps[0].turnId,firstInput); assert.equal(retried.steps[1].turnId,secondInput);
  await waitForRelay(run=>run.state==='completed','relay results');
  const result=await request('collaboration',{action:'results',id:runId});
  const marker=/FIRST_TAG\s*=\s*(\d{6})\b/.exec(result.steps[0].text)?.[1];
  assert.ok(marker,'First real worker did not produce a tag');
  assert.equal(/FINAL_TAG\s*=\s*(\d{6})\b/.exec(result.steps[1].text)?.[1],marker);
  page=await request('chatRead',{sessionId:running.sessionId});
  const turns=[...page.turns], cursors=new Set();
  while(page.cursor) {
   assert.ok(!cursors.has(page.cursor)&&cursors.size<20,'Live commander history cursor did not advance');
   cursors.add(page.cursor);
   page=await request('chatRead',{sessionId:running.sessionId,cursor:page.cursor});
   turns.unshift(...page.turns);
  }
  for(const id of [initial.planTurnId,firstInput,retried.steps[0].turnId,secondInput]) {
   assert.equal(turns.filter(turn=>turn.role==='user'&&turn.id===id).length,1);
  }
  assert.equal(turns.find(turn=>turn.id===initial.planTurnId)?.status,'handled');
  checks.push('restart preserved the paused task and explicit retry carried real upstream output into the downstream response exactly once');
  ok=true; reason='verified';
 }
 else {
 if(choices.length!==4){reason='four_authenticated_agents_required';throw Error(reason);}
 runId=randomUUID();const marker=`AS_LIVE_${randomUUID()}`,outputs=['seed.json','left.json','right.json','final.json'];
 await request('parallel',{action:'start',id:runId,projectId:project.id,goal:'Complete a tiny four-Agent diamond dependency exercise. Read/edit only the named JSON files in your current independent worktree. Use relative file names for apply_patch or an exact absolute path from your working directory if a tool requires it. Never use an upstream directory or guess a path. No shell, network, install, git, user profile, other folders, or session tools. The literal marker is in the supplied upstream reply excerpts. The external harness verifies the JSON after review.',steps:[
 {...choices[0],dependsOn:[],instruction:'Write seed.json as {"value":3} using the exact current workspace, then read it back. Never guess or rewrite a task UUID in a file path. Reply with marker '+marker+' and the verified file value. This marker must appear in your final reply, not in seed.json. If the write fails, report failure and do not claim completion.'},
 {...choices[1],dependsOn:[0],instruction:'Read seed.json. Obtain the marker from the upstream visible reply. Write left.json with value=seed.value*2 and marker equal to that exact marker. Reply with the marker and result.'},
 {...choices[2],dependsOn:[0],instruction:'Read seed.json. Obtain the marker from the upstream visible reply. Write right.json with value=seed.value+5 and marker equal to that exact marker. Reply with the marker and result.'},
 {...choices[3],dependsOn:[1,2],instruction:'Read left.json and right.json; verify their markers agree with upstream visible replies. Write final.json with value=left.value+right.value and marker equal to that marker. Reply with the marker and result.'}],reviewer:{...choices[0],instruction:'Read the four JSON files. Verify seed=3, left=6, right=8, final=14 and shared marker equality. Inspect upstream visible replies. Report the marker and findings. Do not edit files or claim shell tests ran.'}});
 console.log(JSON.stringify({phase:'started',id:runId}));
 await new Promise((resolve,reject)=>{let reading=false,again=false,denied=0;const answered=new Set(),watcher=watch(data,{recursive:true},()=>void check()),timer=setTimeout(()=>{watcher.close();reject(Error('Live acceptance deadline'));},600000);
  const check=async()=>{if(reading){again=true;return;}reading=true;try{const value=JSON.parse(await readFile(path.join(data,'desktop-parallel.json'),'utf8')),run=value.runs.find((row)=>row.id===runId);
   if(!run)return;
   for(const [index,step] of [...run.steps,run.reviewer].entries())if(step.phase==='running'){
    const page=await request('chatRead',{sessionId:step.sessionId});const root=await realpath(index<run.steps.length?run.lanes[index].path:run.review.path);
    for(const turn of page.turns||[])for(const item of turn.items||[]){const permission=item.permissionRequest;if(!permission||permission.outcome||answered.has(permission.requestId))continue;
     const scope=await livePermissionScope(item,{root,files:outputs,writeFiles:outputs.slice(index,index+1),zcodeFiles:index===2}),allowed=Boolean(scope);
     const option=permission.options?.find((row)=>row.kind===(allowed?'allow_once':'reject_once'));if(!option)throw Error('Live task requested an operation without a scoped approval/rejection option');
     await request('chatPermission',{sessionId:step.sessionId,requestId:permission.requestId,optionId:option.optionId});answered.add(permission.requestId);console.log(JSON.stringify({phase:allowed?'scoped-permission':'out-of-scope-operation-rejected',kind:item.kind,currentKind:permission._meta?.lodyPermissionScope?.kind,toolName:permission._meta?.lodyPermissionScope?.toolName,scope}));if(!allowed&&++denied>3)throw Error('Live task repeatedly requested operations outside its scope');
    }
   }
   if(!pausedForRestart&&run.steps[0].phase==='running'&&run.state==='running'){
    const paused=await request('parallel',{action:'pause',id:runId});assert.ok(paused.run.steps.slice(1).every(step=>step.phase==='queued'),'restart boundary requires all downstream inputs still queued');pausedForRestart=true;console.log(JSON.stringify({phase:'root-running-future-dispatch-paused'}));
   }
   if(pausedForRestart&&!restarted){
    const page=await request('chatRead',{sessionId:run.steps[0].sessionId}),input=page.turns.find(turn=>turn.id===run.steps[0].turnId),answer=page.turns.find(turn=>turn.role==='assistant'&&turn.userTurnId===run.steps[0].turnId);
    if(['failed','canceled','delivery_unknown'].includes(input?.status))throw Error('Live root did not settle successfully before restart');
    if(input?.status!=='handled'||!answer?.finished||page.meta.status?.type!=='idle')return;
    let seed;try{seed=JSON.parse(await readFile(path.join(run.lanes[0].path,'seed.json'),'utf8'));}catch{throw Error('Live root completed without a valid seed.json; downstream acceptance is unproven');}assert.deepEqual(seed,{value:3});
    restarted=true;initialTurns=run.steps.map((step)=>step.turnId);await request('stop');
    const receipt=JSON.parse(await readFile(path.join(data,'last-shutdown.json'),'utf8'));assert.equal(receipt.confirmed,true);assert.equal(receipt.exitCode,0);
    await request('start');const restored=await request('parallel',{action:'list',id:runId});assert.equal(restored.run.state,'paused');assert.deepEqual(restored.run.steps.map((step)=>step.turnId),initialTurns);await request('parallel',{action:'resume',id:runId});checks.push('clean restart retains all accepted input identities and resumes only after explicit confirmation');return;
   }
   if(run.state==='completed'){clearTimeout(timer);watcher.close();resolve();}else if(run.state==='paused'&&(!pausedForRestart||restarted)){
    if(run.error?.startsWith('本地 Magpie 网关不可用')) reason='magpie_gateway_unavailable';
    clearTimeout(timer);watcher.close();reject(Error('Live task paused; inspect private owner state'));
   }}catch(error){if(error.code!=='ENOENT'&&!(error instanceof SyntaxError)){clearTimeout(timer);watcher.close();reject(error);}}finally{reading=false;if(again){again=false;void check();}}};void check();});
 const {run}=await request('parallel',{action:'list',id:runId}),results=await request('parallel',{action:'results',id:runId});
 assert.ok(results.steps.every((step)=>step.complete&&step.text.includes(marker)));checks.push('four authenticated native Agents and reviewer preserved a marker supplied only to the root through upstream visible context');assert.equal(restarted,true);
 const files=await Promise.all(['seed','left','right','final'].map(async(name)=>JSON.parse(await readFile(path.join(run.review.path,name+'.json'),'utf8'))));assert.deepEqual(files.map((row)=>row.value),[3,6,8,14]);assert.ok(files.slice(1).every((row)=>row.marker===marker));checks.push('external JSON verification proves ancestor file transfer and diamond result 14 with exact marker');
 for(const step of [...run.steps,run.reviewer]){const page=await request('chatRead',{sessionId:step.sessionId});assert.equal(page.turns.filter((turn)=>turn.role==='user'&&turn.id===step.turnId).length,1);}checks.push('each private session contains exactly one accepted input; restart did not duplicate root work');
 const audit=await request('parallel',{action:'review',id:runId});assert.equal(audit.review.unmerged.length,0);assert.deepEqual(await readFile(path.join(projectPath,'.git/index')),before);assert.equal((await git.command(projectPath,['rev-parse','HEAD'])).trim(),head);checks.push('original acceptance project index and HEAD remain unchanged; candidate has no unresolved Git conflict');
 await request('parallel',{action:'accept',id:runId,expectedTurnId:run.reviewer.turnId,tree:audit.review.tree});
 const deliveryRequest={action:'deliver',id:runId,expectedTurnId:run.reviewer.turnId,tree:audit.review.tree,deliveryId:randomUUID()},delivery=await request('parallel',deliveryRequest),manifest=JSON.parse(await readFile(path.join(delivery.folder,'manifest.json'),'utf8'));
 assert.equal(manifest.tree,audit.review.tree);assert.equal(manifest.sources.length,5);assert.ok(delivery.report.includes(marker));
 for(const file of manifest.files){const bytes=await readFile(path.join(delivery.folder,file.name));assert.equal(bytes.length,file.bytes);assert.equal(createHash('sha256').update(bytes).digest('hex'),file.sha256);}
 assert.deepEqual(await request('parallel',deliveryRequest),delivery);assert.deepEqual(await request('parallel',{action:'delivery',id:runId,deliveryId:delivery.deliveryId}),delivery);
 assert.deepEqual(await readFile(path.join(projectPath,'.git/index')),before);assert.equal((await git.command(projectPath,['rev-parse','HEAD'])).trim(),head);
 exportedDelivery={deliveryId:delivery.deliveryId,tree:manifest.tree,files:manifest.files};checks.push('explicit exact-tree acceptance exports checksum-verified visible results and binary patch; repeated delivery is identical and original project remains unchanged');
 ok=true;reason='verified';
 }
}catch(error){reason=reason==='not_started'?'live_acceptance_failed':reason;failure={errorKind:error.name,action:error.action,
 category:error.category||failureCategory(error.message),inputStatus:error.inputStatus,code:error.failureCode};
 console.log(JSON.stringify({phase:'result',ok:false,reason,failure,check:error instanceof assert.AssertionError?error.message:/^(Live |Timeout )/.test(error.message)?error.message:undefined}));}
finally{
 if(runId&&!handingOff&&!forking&&!moving)await request(taskAction,{action:'pause',id:runId}).catch(()=>{});
 let receipt,bridgeExitCode;
 try{await request('stop');receipt=JSON.parse(await readFile(path.join(data,'last-shutdown.json'),'utf8'));}
 catch{ok=false;reason='shutdown_unconfirmed';}
 finally{child.stdin.end();[bridgeExitCode]=await exited.catch(()=>[null]);}
 const shutdown={confirmed:receipt?.confirmed===true,exitCode:receipt?.exitCode??null,bridgeExitCode};
 if(!shutdown.confirmed||shutdown.exitCode!==0||bridgeExitCode!==0){ok=false;reason='shutdown_unconfirmed';}
 try{assert.deepEqual(await runtimeHashes(),runtimeSha256);}catch{ok=false;reason='runtime_assets_changed';}
 const report={ok,reason,testedAt:new Date().toISOString(),dataDirectory:data,runtimeSha256,shutdown,realAccounts:true,fullFourAgentAcceptance:!leading&&!handingOff&&!forking&&!moving&&!inspecting&&ok,commanderAcceptance:leading&&ok,handoffAcceptance:handingOff&&ok,forkAcceptance:forking&&ok,moveAcceptance:moving&&ok,liveModelCalls:inspecting?false:ok?true:null,modelDispatchAttempted:Boolean(runId),probes,checks,...(failure?{failure}:{}),...(exportedDelivery?{exportedDelivery}:{}),limits:['Small live test; not a sustained concurrency or resource benchmark.','Uses existing product account bindings; no credentials or full transcripts exported.','Private working directories are not an OS sandbox.']};
 const directory=path.join(desktop,'runtime/state',inspecting?'live-connections':leading?'live-commander':handingOff?'live-handoff':forking?'live-fork':moving?'live-workspace-move':'live-graph');
 await mkdir(directory,{recursive:true});
 const json=JSON.stringify(report,null,2);
 await writeFile(path.join(directory,`report-${path.basename(data)}.json`),json,{flag:'wx'});
 await writeFile(path.join(directory,'report.json'),json);
 if(ok&&!inspecting)await writeFile(path.join(directory,'verified-report.json'),json);
 console.log(JSON.stringify({phase:'complete',ok,reason,checks}));
}
if(!ok)process.exitCode=1;
