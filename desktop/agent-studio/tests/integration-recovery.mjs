// Real private Lody/ACP/Git boundary, interrupted through its acquired stdin owner.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { mkdtemp, mkdir, writeFile, readFile, unlink, realpath } from 'node:fs/promises';
import { watch } from 'node:fs';
import { randomUUID, createHash } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { ProjectReview } from '../runtime/project-review.mjs';
const desktop=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),runtime=path.join(desktop,'runtime-dist');
const fixture=await realpath(await mkdtemp(path.join(os.tmpdir(),'studio-context-graph-merge-'))),data=path.join(fixture,'data'),native=path.join(fixture,'native'),projectPath=path.join(fixture,'project'),capture=path.join(fixture,'prompts.jsonl');
await Promise.all([data,native,projectPath].map((folder)=>mkdir(folder)));await writeFile(capture,'');
const git=new ProjectReview({dataDir:data}),command=(...args)=>git.command(projectPath,args);
await command('init','--quiet');await command('config','user.name','Synthetic');await command('config','user.email','fixture@invalid.local');await command('config','core.autocrlf','false');
await writeFile(path.join(projectPath,'baseline.txt'),'BASELINE');await command('add','.');await command('commit','-qm','Synthetic baseline');await writeFile(path.join(projectPath,'personal.txt'),'ORIGINAL_DIRTY_PRESERVED');
const originalIndex=await readFile(path.join(projectPath,'.git/index')),originalHead=await command('rev-parse','HEAD'),originalStatus=await command('status','--porcelain=v1','-z');
const sentinels=[path.join(native,'.codex/sessions/preserved.jsonl'),path.join(native,'.dsh/sessions/preserved.jsonl'),path.join(fixture,'unrelated/preserved.txt')];for(const file of sentinels){await mkdir(path.dirname(file),{recursive:true});await writeFile(file,'PRESERVED');}
function open(){
  const child=spawn(path.join(runtime,'node.exe'),[path.join(runtime,'bridge.mjs')],{env:{...process.env,LODY_DATA_DIR:data,AGENT_STUDIO_NATIVE_HOME:native},windowsHide:true,stdio:['pipe','pipe','inherit']}),exited=once(child,'exit'),pending=new Map();let sequence=0;
  createInterface({input:child.stdout}).on('line',(line)=>{const row=JSON.parse(line),entry=pending.get(row.id);if(!entry)return;pending.delete(row.id);clearTimeout(entry.timer);row.ok?entry.resolve(row.result):entry.reject(Error(row.error));});
  child.on('exit',()=>{for(const entry of pending.values()){clearTimeout(entry.timer);entry.reject(Error('Owned bridge exited'));}pending.clear();});
  const request=(action,payload)=>new Promise((resolve,reject)=>{const id=++sequence,timer=setTimeout(()=>{pending.delete(id);reject(Error('Timeout '+action));},90000);pending.set(id,{resolve,reject,timer});child.stdin.write(JSON.stringify({id,action,payload})+'\n');});
  return {child,exited,request};
}
const until=async(check)=>{const end=Date.now()+120000;while(Date.now()<end){const result=await check();if(result)return result;await delay(100);}throw Error('Private integration recovery deadline');};
const prompts=async()=>(await readFile(capture,'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse);
let owner=open(),watcher;const checks=[];
try {
  await owner.request('start');const project=(await owner.request('addProject',{path:projectPath})).find((row)=>row.name==='project');assert.ok(project);
  const roles=['a','b','c','d','review'],configs=[];for(const role of roles)configs.push(await owner.request('chatAddAgent',{name:'Synthetic '+role,agentType:'codex',cliType:'custom',customAcp:{command:path.join(runtime,'node.exe'),args:[path.join(desktop,'tests/fixtures/context-graph-acp.mjs'),role,capture]}}));
  const id=randomUUID();let intercepted;
  const interrupted=new Promise((resolve,reject)=>{let reading=false;const timer=setTimeout(()=>{watcher.close();reject(Error('Did not observe acquired final integration'));},120000);
    const inspect=async()=>{if(reading)return;reading=true;try{const run=JSON.parse(await readFile(path.join(data,'desktop-parallel.json'),'utf8')).runs.find((row)=>row.id===id);if(run?.state==='merging'&&!intercepted){intercepted=structuredClone(run);watcher.close();clearTimeout(timer);owner.child.stdin.end();resolve();}}catch(error){if(error.code!=='ENOENT'&&!(error instanceof SyntaxError)){clearTimeout(timer);watcher.close();reject(error);}}finally{reading=false;}};
    watcher=watch(data,(_event,file)=>{if(String(file)==='desktop-parallel.json')void inspect();});});
  await owner.request('parallel',{action:'start',id,projectId:project.id,goal:'Synthetic interrupted final integration',steps:configs.slice(0,4).map((config,index)=>({configId:config.id,instruction:'Create the assigned artifact and verify inherited context',dependsOn:[[],[0],[0],[1,2]][index]})),reviewer:{configId:configs[4].id,instruction:'Validate all inherited files and visible source results'}});
  await interrupted;assert.equal((await owner.exited)[0],0);const stopped=JSON.parse(await readFile(path.join(data,'last-shutdown.json'),'utf8'));assert.equal(stopped.confirmed,true);assert.equal(stopped.exitCode,0);
  assert.equal((await prompts()).length,4);checks.push('stdin ownership loss during acquired final integration drains the real private engine without dispatching its reviewer');
  owner=open();await owner.request('start');let run=(await owner.request('parallel',{action:'list',id})).run;assert.equal(run.state,'paused');assert.equal(run.resumeState,'merging');assert.deepEqual(run.steps.map((step)=>step.turnId),intercepted.steps.map((step)=>step.turnId));assert.equal(run.reviewer.turnId,intercepted.reviewer.turnId);
  await assert.rejects(owner.request('parallel',{action:'resume',id}));const payload={id,expectedTurnId:run.reviewer.turnId},old=await owner.request('parallel',{action:'mergeRecoveryPlan',...payload});assert.equal(old.plan.canContinue,true);
  const extra=path.join(run.review.path,'synthetic-later.txt');await writeFile(extra,'LATER_PRESERVED');await assert.rejects(owner.request('parallel',{action:'recoverMerge',...payload,expectedDigest:old.expectedDigest,mode:'continue'}),/已变化/);assert.equal(await readFile(extra,'utf8'),'LATER_PRESERVED');await unlink(extra);
  checks.push('restart retains completed input identities; stale final integration previews preserve later edits');
  const preview=await owner.request('parallel',{action:'mergeRecoveryPlan',...payload});run=(await owner.request('parallel',{action:'recoverMerge',...payload,expectedDigest:preview.expectedDigest,mode:'continue'})).run;assert.equal(run.state,'paused');assert.equal(run.resumeState,'reviewing');assert.ok(run.mergeContextDigest);assert.equal((await prompts()).length,4);
  for(const role of roles.slice(0,4))assert.equal(await readFile(path.join(run.review.path,role+'.txt'),'utf8'),'FILE_'+role);
  const recoveredContext=await readFile(path.join(data,'desktop-worktrees',id,run.mergeContextDigest+'.integration-context.md'),'utf8');for(const role of roles.slice(0,4))assert.ok(recoveredContext.includes('VISIBLE_'+role));
  checks.push('verified prefix recovery preserves every source result, prepares immutable reviewer context and remains paused without model dispatch');
  await owner.request('parallel',{action:'resume',id});run=await until(async()=>{const row=(await owner.request('parallel',{action:'list',id})).run;if(row.state==='paused')throw Error(row.error);return row.state==='completed'?row:undefined;});
  const recorded=await prompts();assert.equal(recorded.length,5);assert.deepEqual(recorded.map((row)=>row.role).sort(),roles.toSorted());assert.ok(recorded.find((row)=>row.role==='review').prompt.includes(run.mergeContextDigest+'.integration-context.md'));assert.equal(await readFile(path.join(run.review.path,'review.txt'),'utf8'),'FILE_review');
  checks.push('only explicit resume submits the original queued reviewer input once through the actual Lody/ACP owner');
  assert.deepEqual(await readFile(path.join(projectPath,'.git/index')),originalIndex);assert.equal(await command('rev-parse','HEAD'),originalHead);assert.equal(await command('status','--porcelain=v1','-z'),originalStatus);for(const file of sentinels)assert.equal(await readFile(file,'utf8'),'PRESERVED');
  await owner.request('stop');const finalReceipt=JSON.parse(await readFile(path.join(data,'last-shutdown.json'),'utf8'));assert.equal(finalReceipt.confirmed,true);assert.equal(finalReceipt.exitCode,0);checks.push('original dirty worktree, index, HEAD, synthetic native histories and unrelated sentinels survive recovery and confirmed shutdown');
  const runtimeSha256=Object.fromEntries(await Promise.all(['parallel.mjs','project-review.mjs','cli/agent-studio-client.js','bridge.mjs'].map(async(file)=>[file,createHash('sha256').update(await readFile(path.join(runtime,file))).digest('hex')]))),directory=path.join(desktop,'runtime/state/integration-recovery');await mkdir(directory,{recursive:true});await writeFile(path.join(directory,'report.json'),JSON.stringify({ok:true,syntheticOnly:true,fixture,checks,prefix:preview.plan.prefix,total:preview.plan.total,runtimeSha256,shutdown:finalReceipt,testedAt:new Date().toISOString()},null,2));console.log(JSON.stringify({ok:true,checks,fixture,prefix:preview.plan.prefix}));
} finally {watcher?.close();if(owner.child.exitCode===null){await owner.request('stop').catch(()=>{});owner.child.stdin.end();}await owner.exited;}
