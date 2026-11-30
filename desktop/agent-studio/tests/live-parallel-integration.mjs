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
import { ProjectReview } from '../runtime/project-review.mjs';
import { livePermissionScope } from './live-permission-scope.mjs';
const desktop=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'), runtime=path.join(desktop,'runtime-dist');
if(!process.argv.includes('--live'))throw Error('真实并行验收须显式指定 --live。');
const parent=path.join(os.homedir(),'AppData/Local/AgentStudioVerification'); await mkdir(parent,{recursive:true});
const data=await mkdtemp(path.join(parent,'studio-live-parallel-')), projectPath=path.join(data,'project'); await mkdir(projectPath);
// Reuse verified program distributions only; account bindings belong to normal app startup.
for(const folder of ['agent-binaries']) await cp(path.join(desktop,'runtime/state/magpie-integration',folder),path.join(data,folder),{recursive:true}).catch((error)=>{if(error.code!=='ENOENT')throw error;});
const git=new ProjectReview({dataDir:data,projects:async()=>[],addProject:async()=>[]});
await git.command(projectPath,['init']); await git.command(projectPath,['config','user.name','Live acceptance']);await git.command(projectPath,['config','user.email','acceptance@invalid.local']);await git.command(projectPath,['config','core.autocrlf','false']);
await writeFile(path.join(projectPath,'package.json'),'{"private":true,"type":"module","scripts":{"test":"node --test"}}\n');
await writeFile(path.join(projectPath,'README.md'),'Small isolated collaboration acceptance project. No dependencies, commits, push, network or files outside this directory are needed.\n');
await git.command(projectPath,['add','.']);await git.command(projectPath,['commit','-m','Isolated acceptance baseline']);
const before=await readFile(path.join(projectPath,'.git/index')), head=(await git.command(projectPath,['rev-parse','HEAD'])).trim();
const child=spawn(path.join(runtime,'node.exe'),[path.join(runtime,'bridge.mjs')],{env:{...process.env,LODY_DATA_DIR:data,npm_config_cache:path.join(desktop,'runtime/state/magpie-integration/npm-cache')},windowsHide:true,stdio:['pipe','pipe','pipe']});
const exited=once(child,'exit'), pending=new Map();let seq=0;
child.stderr.resume();
createInterface({input:child.stdout}).on('line',(line)=>{let m;try{m=JSON.parse(line);}catch{return;}const item=pending.get(m.id);if(item){pending.delete(m.id);clearTimeout(item.timer);m.ok?item.resolve(m.result):item.reject(Error(m.error));}});
child.on('exit',()=>{for(const item of pending.values()){clearTimeout(item.timer);item.reject(Error('Live owner exited'));}pending.clear();});
const request=(action,payload)=>new Promise((resolve,reject)=>{const id=++seq,timer=setTimeout(()=>{pending.delete(id);reject(Error(`Timeout ${action}`));},120000);pending.set(id,{resolve,reject,timer});child.stdin.write(JSON.stringify({id,action,payload})+'\n');});
const probes=[],checks=[];let runId, ok=false, reason='not_started';
try{
 await request('start');const projects=await request('addProject',{path:projectPath}),project=projects.find((row)=>row.name==='project');assert.ok(project,'live project registration');
 const choices=[];
 for(const preset of ['qoder','codex','zcode']){
  try{const config=await request('chatConnectAgent',{preset}),probe=await request('chatRefresh',{configId:config.id});const current=probe.controls?.options?.find((option)=>option.category==='model')?.currentValue;
   const model=probe.models?.find((row)=>/deepseek.*flash|mini/i.test(row.id))||probe.models?.find((row)=>row.id===current)||probe.models?.[0];
   const available=!probe.error&&!probe.authRequired&&Boolean(model);probes.push({agent:preset,available,authRequired:Boolean(probe.authRequired),models:probe.models?.length||0});
   if(available)choices.push({configId:config.id,model:model.id});console.log(JSON.stringify({phase:'probe',...probes.at(-1)}));if(choices.length===2)break;
  }catch{probes.push({agent:preset,available:false,probeFailed:true});console.log(JSON.stringify({phase:'probe',...probes.at(-1)}));}
 }
 if(choices.length<2){reason='fewer_than_two_authenticated_agents';throw Error(reason);}
 runId=randomUUID();const marker=`AS_LIVE_${randomUUID()}`;
 await request('parallel',{action:'start',id:runId,projectId:project.id,goal:'Implement and independently verify a small bounded-concurrency map helper. Work only in your current worktree and use relative paths for all files. Do not guess absolute Windows/MSYS paths, inspect user profiles, run shell commands, install dependencies, commit or push. The external acceptance harness runs Node tests after all outputs are merged.',notes:`Contract ${marker}: export async function mapLimit(items, limit, fn) in map-limit.mjs; preserve output order, enforce positive integer limit, max concurrency limit, empty input returns []; reject invalid limit. Use node built-ins only.`,steps:[
  {...choices[0],instruction:'Implement map-limit.mjs only. Follow the shared contract; report the contract marker, changed file and checks. Do not write tests or README.'},
  {...choices[1],instruction:'Independently write map-limit.test.mjs using node:test and assert: order, explicit gates proving concurrency never exceeds limit, empty input, invalid limit. Import ./map-limit.mjs, which the other branch supplies after merge; do not implement it. Report the contract marker and assumptions.'}],reviewer:{...choices[0],instruction:'Inspect both branch outputs and project files using relative paths. Report the contract marker, review findings and any defect. Do not run shell commands or claim tests ran: the external harness runs them after your reply. Keep changes in this review worktree.'}});
 console.log(JSON.stringify({phase:'started',id:runId}));
 await new Promise((resolve,reject)=>{let reading=false,again=false,denied=0;const answered=new Set(),watcher=watch(data,{recursive:true},()=>void check()),timer=setTimeout(()=>{watcher.close();reject(Error('Live acceptance deadline'));},360000);
  const check=async()=>{if(reading){again=true;return;}reading=true;try{const value=JSON.parse(await readFile(path.join(data,'desktop-parallel.json'),'utf8')),run=value.runs.find((row)=>row.id===runId);
   for(const [index,step] of [...run.steps,run.reviewer].entries())if(step.phase==='running'){
    const page=await request('chatRead',{sessionId:step.sessionId});const root=await realpath(index<run.steps.length?run.lanes[index].path:run.review.path);
    for(const turn of page.turns||[])for(const item of turn.items||[]){const permission=item.permissionRequest;if(!permission||permission.outcome||answered.has(permission.requestId))continue;
     const sessions=[step.sessionId,...(index<run.steps.length?[]:run.steps.map(source=>source.sessionId))],scope=await livePermissionScope(item,{root,files:['map-limit.mjs','map-limit.test.mjs','package.json','README.md'],sessions}),allowed=Boolean(scope);
     const option=permission.options?.find((row)=>row.kind===(allowed?'allow_once':'reject_once'));if(!option)throw Error('Live task requested an operation without a scoped approval/rejection option');
     await request('chatPermission',{sessionId:step.sessionId,requestId:permission.requestId,optionId:option.optionId});answered.add(permission.requestId);console.log(JSON.stringify({phase:allowed?'scoped-permission':'out-of-scope-operation-rejected',kind:item.kind,scope}));if(!allowed&&++denied>3)throw Error('Live task repeatedly requested operations outside its scope');
    }
   }
   if(run?.state==='completed'){clearTimeout(timer);watcher.close();resolve();}else if(run?.state==='paused'){clearTimeout(timer);watcher.close();reject(Error('Live task paused; inspect private owner state'));}}catch(error){if(error.code!=='ENOENT'&&!(error instanceof SyntaxError)){clearTimeout(timer);watcher.close();reject(error);}}finally{reading=false;if(again){again=false;void check();}}};void check();});
 const {run}=await request('parallel',{action:'list',id:runId}),results=await request('parallel',{action:'results',id:runId});
 assert.ok(results.steps.every((step)=>step.complete&&step.text.includes(marker)));checks.push('two authenticated native Agents and their reviewer used the same frozen shared contract marker');
 const test=spawn(path.join(runtime,'node.exe'),['--test','--test-isolation=none','map-limit.test.mjs'],{cwd:run.review.path,windowsHide:true,timeout:30000,stdio:['ignore','pipe','pipe']});let output='';test.stdout.on('data',(chunk)=>output+=chunk);test.stderr.resume();const [code]=await once(test,'exit');assert.equal(code,0);assert.match(output,/pass [1-9]/);checks.push('real peer implementation and independently authored tests pass under an external Node invocation after merge');
 const audit=await request('parallel',{action:'review',id:runId});assert.equal(audit.review.unmerged.length,0);assert.deepEqual(await readFile(path.join(projectPath,'.git/index')),before);assert.equal((await git.command(projectPath,['rev-parse','HEAD'])).trim(),head);checks.push('original acceptance project index and HEAD remain unchanged; candidate has no unresolved Git conflict');
 ok=true;reason='verified';
}catch(error){reason=reason==='not_started'?'live_acceptance_failed':reason;console.log(JSON.stringify({phase:'result',ok:false,reason,errorKind:error.name,check:error instanceof assert.AssertionError?error.message:/^(Live |Timeout )/.test(error.message)?error.message:undefined}));}
finally{
 if(runId)await request('parallel',{action:'pause',id:runId}).catch(()=>{});
 await request('stop').catch(()=>{});child.stdin.end();await exited;
 const report={ok,reason,testedAt:new Date().toISOString(),dataDirectory:data,realAccounts:true,liveModelCalls:probes.filter((row)=>row.available).length>=2,probes,checks,limits:['Small live test; not a sustained concurrency or resource benchmark.','Uses existing product account bindings; no credentials or full transcripts exported.','Private working directories are not an OS sandbox.']};
 const directory=path.join(desktop,'runtime/state/live-parallel');await mkdir(directory,{recursive:true});await writeFile(path.join(directory,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify({phase:'complete',ok,reason,checks}));
}
if(!ok)process.exitCode=1;
