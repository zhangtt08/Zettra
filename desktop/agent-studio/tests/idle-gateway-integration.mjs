// Exercise the real private owner/author with synthetic ACP and loopback gateway.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { mkdtemp, mkdir, readFile, writeFile, realpath } from 'node:fs/promises';
import { randomUUID, createHash } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { request as ownerRequest, socketPaths } from '../runtime/local-client.mjs';
import { ProjectReview } from '../runtime/project-review.mjs';
const desktop=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'), runtime=path.join(desktop,'runtime-dist');
const fixture=await realpath(await mkdtemp(path.join(os.tmpdir(),'studio-idle-'))), data=path.join(fixture,'data'), native=path.join(fixture,'native'), project=path.join(fixture,'project'), capture=path.join(fixture,'prompts.jsonl');
await Promise.all([data,native,project,path.join(native,'.zcode/v2')].map((file)=>mkdir(file,{recursive:true})));await writeFile(capture,'');
let gatewayRequests=0;
const server=http.createServer((req,res)=>{gatewayRequests++;res.setHeader('content-type','application/json');res.end(JSON.stringify(req.url==='/api/hello'?{name:'magpie'}:{data:[{id:'synthetic/model',name:'Synthetic'}]}));});
const listen=(port)=>new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',()=>{server.removeListener('error',reject);resolve();});});
const close=()=>new Promise((resolve)=>server.close(resolve));await listen(0);const port=server.address().port;await close();
const configFile=path.join(native,'.zcode/v2/config.json'), configBytes=JSON.stringify({provider:{magpie:{options:{baseURL:'http://127.0.0.1:'+port+'/v1'}}}});await writeFile(configFile,configBytes);
const child=spawn(path.join(runtime,'node.exe'),[path.join(runtime,'bridge.mjs')],{env:{...process.env,LODY_DATA_DIR:data,AGENT_STUDIO_NATIVE_HOME:native},windowsHide:true,stdio:['pipe','pipe','inherit']});
const exited=once(child,'exit'),pending=new Map();let next=0;
createInterface({input:child.stdout}).on('line',(line)=>{const row=JSON.parse(line),entry=pending.get(row.id);if(!entry)return;pending.delete(row.id);clearTimeout(entry.timer);row.ok?entry.resolve(row.result):entry.reject(Error(row.error));});
child.on('exit',()=>{for(const entry of pending.values()){clearTimeout(entry.timer);entry.reject(Error('Bridge exited'));}pending.clear();});
const request=(action,payload)=>new Promise((resolve,reject)=>{const id=++next,timer=setTimeout(()=>{pending.delete(id);reject(Error('Timeout '+action));},90000);pending.set(id,{resolve,reject,timer});child.stdin.write(JSON.stringify({id,action,payload})+'\n');});
const until=async(check,timeout=45000)=>{const end=Date.now()+timeout;while(Date.now()<end){const value=await check();if(value)return value;await delay(80);}throw Error('Idle/gateway acceptance deadline');};
const settled=async(input)=>until(async()=>{const page=await request('chatRead',{sessionId:input.sessionId});return page.turns.some((row)=>row.role==='assistant'&&row.userTurnId===input.turnId&&row.finished)&&page.meta.status.type==='idle'?page:undefined;});
const prompts=async()=>(await readFile(capture,'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse);
const checks=[];
try {
  await request('start');assert.equal((await request('idleStatus')).idle,true);
  const projectId=(await request('addProject',{path:project})).find((row)=>path.resolve(row.path).toLowerCase()===project.toLowerCase()).id;
  const add=(name,agentType,env={})=>request('chatAddAgent',{name,agentType,cliType:'custom',env,customAcp:{command:path.join(runtime,'node.exe'),args:[path.join(desktop,'tests/fixtures/idle-acp.mjs'),capture]}});
  const zcode=await add('Synthetic gateway','zcode',{ZCODE_BIN:path.join(fixture,'synthetic-zcode')}),codex=await add('Synthetic ordinary','codex');
  await request('chatRefresh',{configId:zcode.id});await request('chatRefresh',{configId:codex.id});
  const first={sessionId:randomUUID(),turnId:randomUUID(),projectId,configId:zcode.id,model:'magpie\\synthetic/model',text:'GATEWAY_FIRST'};
  await assert.rejects(request('chatSend',first),/提交前检测未通过/);assert.equal((await request('chatList')).length,0);assert.equal((await prompts()).length,0);
  checks.push('offline selected local gateway rejects before session creation or ACP dispatch');
  await listen(port);await request('chatSend',first);await settled(first);await until(async()=>(await request('idleStatus')).idle);assert.equal((await prompts()).length,1);assert.ok(gatewayRequests>=2);
  await close();assert.equal((await request('chatSend',first)).alreadyAccepted,true);assert.equal((await prompts()).length,1);
  checks.push('same stable input retries once after gateway recovery; accepted receipt remains readable offline');
  const ordinary={...first,sessionId:randomUUID(),turnId:randomUUID(),configId:codex.id,model:'native/synthetic',text:'ORDINARY'};await request('chatSend',ordinary);const before=await settled(ordinary);await until(async()=>(await request('idleStatus')).idle);
  await assert.rejects(request('chatHandoff',{sessionId:ordinary.sessionId,targetSessionId:randomUUID(),turnId:randomUUID(),configId:zcode.id,model:first.model,expectedLastTurnId:before.turns.at(-1).id,context:'Synthetic approved handoff'}),/提交前检测未通过/);
  assert.deepEqual((await request('chatRead',{sessionId:ordinary.sessionId})).meta,before.meta);assert.equal((await prompts()).length,2);
  checks.push('offline handoff preserves the current conversation and dispatches no context');
  const held={...ordinary,turnId:randomUUID(),text:'IDLE_HOLD'};await request('chatSend',held);await until(async()=>(await prompts()).some((row)=>row.prompt.includes('IDLE_HOLD')));assert.equal((await request('idleStatus')).idle,false);await writeFile(path.join(fixture,'release'),'ok');await settled(held);await until(async()=>(await request('idleStatus')).idle);
  checks.push('live invocation blocks sleep; release restores eligibility');
  const permission={...ordinary,turnId:randomUUID(),text:'IDLE_PERMISSION'};await request('chatSend',permission);
  const item=await until(async()=>(await request('chatRead',{sessionId:ordinary.sessionId})).turns.flatMap((row)=>row.items||[]).find((row)=>row.permissionRequest&&!row.permissionRequest.outcome));
  assert.equal((await request('idleStatus')).idle,false);await request('chatPermission',{sessionId:ordinary.sessionId,requestId:item.permissionRequest.requestId,optionId:'allow_once'});await settled(permission);await until(async()=>(await request('idleStatus')).idle);
  checks.push('unresolved real ACP permission blocks sleep until acknowledged and finished');
  const goal={...ordinary,turnId:randomUUID(),text:'IDLE_ACTIVE_GOAL'};await request('chatSend',goal);const goalPage=await settled(goal);assert.equal(goalPage.meta.latestGoal.status,'active');const blocked=await request('idleStatus');assert.equal(blocked.idle,false);
  const cleared={...ordinary,turnId:randomUUID(),text:'IDLE_CLEAR_GOAL'};await request('chatSend',cleared);await settled(cleared);await until(async()=>(await request('idleStatus')).idle);
  checks.push('active durable goal blocks sleep between prompts; a cleared goal permits it');
  for (const text of ['IDLE_NATIVE_BACKGROUND','IDLE_NATIVE_RUNNING']) {
    const nativeWork={...ordinary,turnId:randomUUID(),text};await request('chatSend',nativeWork);const page=await settled(nativeWork);
    const catalog=JSON.parse(await readFile(path.join(data,'workspace-catalog.json'),'utf8')),agentSessionId=page.turns.at(-1).agent.sessionId;
    await until(async()=>{const response=await ownerRequest(socketPaths(data).control,'/machine-rpc',{method:'session/get-active-invocation-context',machineId:catalog.machine.machineId,workspaceId:catalog.workspaces.find((row)=>row.state==='active').workspaceId,params:{sessionId:agentSessionId}});return response.ok&&response.result.active===false&&response.result.nativeWork===(text==='IDLE_NATIVE_RUNNING'?'running':'background');});
    assert.equal((await request('idleStatus')).idle,false);
    const clearNative={...ordinary,turnId:randomUUID(),text:'IDLE_CLEAR_BACKGROUND'};await request('chatSend',clearNative);await settled(clearNative);await until(async()=>(await request('idleStatus')).idle);
  }
  checks.push('Core native running and background tasks block sleep even after the visible prompt finishes');
  await request('stop');const receipt=JSON.parse(await readFile(path.join(data,'last-shutdown.json'),'utf8'));assert.equal(receipt.confirmed,true);assert.equal(receipt.exitCode,0);
  await request('start');assert.equal((await request('chatSend',first)).alreadyAccepted,true);assert.equal((await request('chatRead',{sessionId:ordinary.sessionId})).meta.latestGoal.status,'cleared');await until(async()=>(await request('idleStatus')).idle);
  assert.equal(await readFile(configFile,'utf8'),configBytes);checks.push('confirmed restart preserves accepted receipts, goal clearance and the synthetic native config');
  const git=new ProjectReview({dataDir:data});for(const args of [['init','--quiet'],['config','user.name','Synthetic'],['config','user.email','fixture@invalid.local'],['config','core.autocrlf','false']])await git.command(project,args);
  await writeFile(path.join(project,'baseline.txt'),'SYNTHETIC_BASELINE');await git.command(project,['add','.']);await git.command(project,['commit','-qm','Synthetic baseline']);
  const taskId=randomUUID();await request('parallel',{action:'start',id:taskId,projectId,goal:'Synthetic release guard',steps:[{configId:codex.id,model:'native/synthetic',instruction:'IDLE_NATIVE_BACKGROUND'},{configId:zcode.id,model:'native/synthetic',instruction:'Reply IDLE_OK'}],reviewer:{configId:codex.id,model:'native/synthetic',instruction:'Review only the synthetic visible results'}});
  const blockedRun=await until(async()=>{const run=(await request('parallel',{action:'list',id:taskId})).run;if(run.steps[0].phase==='completed')throw Error('Native background work was released before it ended');return run.steps[0].releaseChecks>0?run:undefined;});
  assert.equal(blockedRun.steps[0].phase,'running');await writeFile(path.join(fixture,'clear-native'),'BACKGROUND_FINISHED');
  await until(async()=>{const run=(await request('parallel',{action:'list',id:taskId})).run;if(run.state==='paused')throw Error(run.error);return run.state==='completed'?run:undefined;});
  checks.push('parallel release waits for Core native background work after visible completion and advances only when that work reports idle');
  const scheduleId=randomUUID();await request('schedules',{action:'create',scheduleId,requestId:randomUUID(),title:'Synthetic dormant schedule',prompt:'Synthetic only',configId:codex.id,model:'native/synthetic',rule:{kind:'manual'},missed:'skip'});
  await request('schedules',{action:'pause',scheduleId,requestId:randomUUID()});const scheduled=await request('idleStatus');assert.equal(scheduled.idle,false);assert.match(scheduled.reason,/定时任务/);checks.push('even a paused schedule keeps its background owner available');
  let agentGc;
  if (process.argv.includes('--agent-idle')) {
    const idle = { ...ordinary, sessionId: randomUUID(), turnId: randomUUID(), text: 'GC_IDLE_FIRST' };
    await request('chatSend',idle); await settled(idle);
    const parallelId = randomUUID();
    await request('parallel', {
      action:'start', id:parallelId, projectId, goal:'Synthetic Agent recycling check',
      steps:[{configId:zcode.id,model:'native/synthetic',instruction:'GC_ACTIVE_SECOND'},{configId:codex.id,model:'native/synthetic',instruction:'Reply IDLE_OK'}],
      reviewer:{configId:codex.id,model:'native/synthetic',instruction:'Review only the synthetic visible results'},
    });
    const pids = await until(async () => {
      const rows = await prompts();
      const idlePid = rows.find((row) => row.prompt.includes('GC_IDLE_FIRST'))?.pid;
      const activePid = rows.find((row) => row.prompt.includes('GC_ACTIVE_SECOND'))?.pid;
      return idlePid && activePid ? { idlePid, activePid } : undefined;
    });
    const alive = (pid) => {
      try { process.kill(pid, 0); return true; }
      catch (error) { if (error.code !== 'ESRCH') throw error; return false; }
    };
    assert.notEqual(pids.idlePid, pids.activePid);
    assert.ok(alive(pids.idlePid) && alive(pids.activePid));
    const started = Date.now();
    await until(() => !alive(pids.idlePid), 195000);
    const reclaimedAfterMs = Date.now()-started;
    assert.ok(alive(pids.activePid), 'garbage collection must leave the active Agent running');
    await writeFile(path.join(fixture,'release-gc'),'ok');
    await until(async()=>{const run=(await request('parallel',{action:'list',id:parallelId})).run;if(run.state==='paused')throw Error(run.error);return run.state==='completed';});
    const resumed = { ...idle, turnId:randomUUID(), text:'GC_RESUMED_FIRST' };
    await request('chatSend',resumed);
    const history = await settled(resumed);
    assert.ok(history.turns.some((turn) => turn.id===idle.turnId));
    const resumedPid = (await prompts()).find((row) => row.prompt.includes('GC_RESUMED_FIRST'))?.pid;
    assert.ok(resumedPid && resumedPid!==pids.idlePid);
    agentGc = { reclaimedAfterMs, activeAgentSurvived: true, resumedWithNewProcess: true, earlierTurnPreserved: true };
    checks.push('an idle Agent exits while a second Agent remains active, then restores the original conversation on a new process');
  }
  const runtimeSha256=Object.fromEntries(await Promise.all(['bridge.mjs','cli/agent-studio-client.js','cli/index.js'].map(async(file)=>[file,createHash('sha256').update(await readFile(path.join(runtime,file))).digest('hex')])));
  const reportRoot=path.join(desktop,'runtime/state/idle-gateway');await mkdir(reportRoot,{recursive:true});await writeFile(path.join(reportRoot,'report.json'),JSON.stringify({ok:true,syntheticOnly:true,fixture,checks,gatewayRequests,agentGc,runtimeSha256,testedAt:new Date().toISOString()},null,2));console.log(JSON.stringify({ok:true,checks,fixture,agentGc}));
} finally { if(process.argv.includes('--agent-idle'))await writeFile(path.join(fixture,'release-gc'),'ok');if(server.listening)await close();if(child.exitCode===null){await request('stop').catch(()=>{});child.stdin.end();}await exited; }
