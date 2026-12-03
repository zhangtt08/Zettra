import assert from 'node:assert/strict';
import {spawn,execFile} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {mkdir,mkdtemp,readFile,realpath,rename,writeFile} from 'node:fs/promises';
import {createHash,randomUUID} from 'node:crypto';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {promisify} from 'node:util';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {readBackupArchive,writeBackupArchive} from '../runtime/backup-archive.mjs';

// Source must be an earlier Zettra release runtime with known CLI digests.
const [old,next,parent]=process.argv.slice(2);
assert.ok([old,next,parent].every(value=>value&&path.isAbsolute(value)), 'Usage: node tests/profile-cross-version.mjs <released-runtime> <candidate-runtime> <isolated-fixture-parent>');
const desktop=fileURLToPath(new URL('..',import.meta.url));
await mkdir(parent,{recursive:true});
const maintenanceFiles=['bridge.mjs','profile-backup.mjs','profile-activation.mjs','cli/index.js','cli/agent-studio-client.js'];
const hashes=runtime=>Promise.all(maintenanceFiles.map(async file=>[file,createHash('sha256').update(await readFile(path.join(runtime,file))).digest('hex')])).then(Object.fromEntries);
const [sourceSha256,targetSha256]=await Promise.all([hashes(old),hashes(next)]);
const releases = {
  '1.13.30': ['06cf3bf05f9925dd99fba451949a1db8a5f947ed0f599348a6acf72d585057b7', '7269117c80abdb4c33637a3290fe4f2dc90de122a24e7326d62fc4a4bcd0ba06'],
  '1.13.31': ['2d15befbcf3d0ba87917c93e48acc423bd4cba9ca3a219b734c44c6b37f5a521', '9092dbb2d6d5a1c29eb2cf52444cb1a69372216c482930d3661440f0b4ace3b8'],
  '1.13.55': ['6dadc0e627f17fcf5e3158d4fbd310d7666d5502db344069aa9bd02edaaae625', '887f58e3b342f1484759c0f70a263ab5b1c2af88e1fdc6633888403b2c77ed6a', 'e00050ddd4d37c811621b94a5feee4068b8d4787dfba8ec7544409592a1cfe9c'],
  '1.13.71–73': ['5a0cf78437ac0b89d1fdbb49df9c0541052931f073be0d3dc55ed9f033bbc423', '64a0d901ddf28d2207c095b167a11c5c1e4795f13048a75a96631ea9bf925c87', 'dd04db296957655f3ab399f01a9587d8ec0c361b8a471cb74011474d5623de2d'],
  '1.13.74': ['e94df2abf57da68e61812b4cecaa257fafe90abf724c6bad3d12fe317e97a734', '48b97e1f56416c0afcc8210e27c2636f013dae6bac5130394396ac1339760c17', 'dd04db296957655f3ab399f01a9587d8ec0c361b8a471cb74011474d5623de2d'],
  '1.13.75': ['5ac250fa158cc4ab6fcb43d0bf0f716e3cedc13bd860b7d28db60b99c4257463', '0135552a6b8ad4e9e452dca93bad31986ba9edcb607614c94a1a2af0fc3e0bd9', 'dd04db296957655f3ab399f01a9587d8ec0c361b8a471cb74011474d5623de2d'],
  '1.13.76': ['d948f34fcee452cd736f9416e590be522a6591af6d9317a2f899e6e5cdb17ba6', '72690fe7e33867d51b30008bcdd0e6dccb241bde79e93ea355ad34599af58c59', 'dd04db296957655f3ab399f01a9587d8ec0c361b8a471cb74011474d5623de2d'],
  '1.13.79–80': ['8d992714f3e218477e60ce1ed479c39d8fb04c5951540166aa5c2de88f46afea', '5008f9b095bd1c7f73a2b6bfef56018c1dd021b3310cf795fd8c1fdccc0f870a', 'dd04db296957655f3ab399f01a9587d8ec0c361b8a471cb74011474d5623de2d', '392fe96b7035b23a70545c22e6dade907957c263e6cdc7f19eef32529c1f1af0'],
  '1.13.77–78': ['8d992714f3e218477e60ce1ed479c39d8fb04c5951540166aa5c2de88f46afea', '5008f9b095bd1c7f73a2b6bfef56018c1dd021b3310cf795fd8c1fdccc0f870a', 'dd04db296957655f3ab399f01a9587d8ec0c361b8a471cb74011474d5623de2d'],
};
const sourceVersion = Object.entries(releases).find(([, [cli, client, bridge, backup]]) =>
  cli === sourceSha256['cli/index.js'] && client === sourceSha256['cli/agent-studio-client.js'] &&
  (!bridge || bridge === sourceSha256['bridge.mjs']) &&
  (!backup || backup === sourceSha256['profile-backup.mjs']))?.[0];
assert.ok(sourceVersion, 'Source CLI and desktop SDK must match a recorded released build');
assert.notDeepEqual(targetSha256, sourceSha256, 'Use a distinct target runtime');
const fixture=await mkdtemp(path.join(parent,'studio-context-graph-'));
const profile=path.join(fixture,'data'),project=path.join(fixture,'project'),native=path.join(fixture,'native');
const capture=path.join(fixture,'prompts.jsonl'),archive=path.join(fixture,'released.asbackup');
for(const dir of [profile,project,native])await mkdir(dir);
const git=(...args)=>promisify(execFile)('git',args,{cwd:project,windowsHide:true});
await git('init','--quiet');await git('config','user.name','Synthetic restore');await git('config','user.email','restore@invalid.local');
await writeFile(path.join(project,'baseline.txt'),'MANAGED_RESTORE_BASELINE');
await git('add','.');await git('commit','-qm','Synthetic restore baseline');
const sessionId=randomUUID(),turnId=randomUUID(),parallelId=randomUUID(),checks=[];
const password='synthetic-migration-verification';
const sentinel=path.join(profile,'migration-sentinel.txt');
await writeFile(sentinel,'OLD_ARCHIVE_CONTENT');
const env={...process.env,LODY_DATA_DIR:profile,AGENT_STUDIO_NATIVE_HOME:native,LODY_SCHEDULES_DISABLED:'1'};
function open(runtime,active=profile) {
  const child=spawn(path.join(runtime,'node.exe'),[path.join(runtime,'bridge.mjs')],{env:{...env,LODY_DATA_DIR:active},windowsHide:true,stdio:['pipe','pipe','inherit']});
  const exited=once(child,'exit'), pending=new Map();let seq=0;
  child.stdin.on('error',()=>{});
  child.once('exit',()=>{for(const {reject} of pending.values())reject(Error('Owned bridge exited'));pending.clear();});
  createInterface({input:child.stdout}).on('line',(line)=>{
    const value=JSON.parse(line), request=pending.get(value.id);if(!request)return;
    pending.delete(value.id); if(value.ok)request.resolve(value.result);else request.reject(Error(value.error));
  });
  return {request(action,payload){
    return new Promise((resolve,reject)=>{
      const id=++seq;
      const timer=setTimeout(()=>{ pending.delete(id); reject(Error('Isolated bridge timed out on '+action)); },90000);
      pending.set(id,{resolve:(value)=>{clearTimeout(timer);resolve(value);},reject:(error)=>{clearTimeout(timer);reject(error);}});
      child.stdin.write(JSON.stringify({id,action,payload})+'\n');
    });
  },async close(){
    try{if(child.exitCode===null)await this.request('stop');}finally{child.stdin.end();}
    assert.equal((await exited)[0],0);
  }};
}
async function maintenance(runtime,request,active=profile){
  return new Promise((resolve,reject)=>{
    const child=execFile(path.join(runtime,'node.exe'),[path.join(runtime,'profile-backup.mjs')],{env:{...env,LODY_DATA_DIR:active},windowsHide:true,timeout:90000},(error,out,err)=>{
      if(error){reject(Error(err||error.message));return;}const data=JSON.parse(out);assert.equal(data.ok,true);resolve(data.result);
    });
    child.stdin.end(JSON.stringify(['activate','rollback'].includes(request.action)?request:{...request,password}));
  });
}
let original;
const oldOwner=open(old);
try{
  await oldOwner.request('start');
  const [{id:projectId}]=await oldOwner.request('addProject',{path:project});
  const connect=(role)=>oldOwner.request('chatAddAgent',{name:'Migration '+role,agentType:'codex',cliType:'custom',customAcp:{command:path.join(old,'node.exe'),args:[path.join(desktop,'tests/fixtures/context-graph-acp.mjs'),role,capture]}});
  const {id:configId}=await connect('chat-one'), {id:workerId}=await connect('chat-two');
  await oldOwner.request('chatSend',{sessionId,turnId,configId,projectId,text:'MIGRATION_ORIGINAL_INPUT'});
  for(let i=0;i<200;i++){
    const page=await oldOwner.request('chatRead',{sessionId});
    if(page.turns.some(turn=>turn.userTurnId===turnId&&turn.finished&&turn.role==='assistant')&&page.meta.status?.type==='idle'){original=page;break;}
    await delay(200);
  }
  assert.ok(original,'actual release did not produce a settled ACP turn');
  await oldOwner.request('parallel',{action:'start',id:parallelId,projectId,goal:'Preserve these managed worktrees',steps:[{configId,instruction:'Report from the first worker'},{configId:workerId,instruction:'Report from the second worker'}],reviewer:{configId,instruction:'Review both workers'}});
  let complete=false;
  for(let i=0;i<300;i++){
    const {run}=await oldOwner.request('parallel',{action:'list',id:parallelId});
    if(run.state==='paused')throw Error(run.error||'Released parallel task paused');
    if(run.state==='completed'){complete=true;break;}
    await delay(200);
  }
  assert.ok(complete,'actual release did not finish the managed parallel task');
}finally{await oldOwner.close();}
const prompts=await readFile(capture,'utf8');assert.equal(prompts.trim().split('\n').length,4);
const created=await maintenance(old,{action:'create',destination:archive});assert.equal(created.worktrees,3);
const decoded=await readBackupArchive({source:archive,password});
const sourceDataVersion=decoded.manifest.metadata.profileDataVersion;
await decoded.cleanup();
assert.equal(sourceDataVersion,process.argv.includes('--versioned')?1:undefined);
checks.push(`released v${sourceVersion} archived a local ACP conversation and a completed parallel task with three managed worktrees`);
await writeFile(sentinel,'CURRENT_LOCAL_CONTENT');
const preview=await maintenance(next,{action:'inspect',source:archive});
assert.equal(preview.sameRuntime,false);assert.equal(preview.sameProfile,true);assert.equal(preview.restoreCompatible,true);
const prepared=await maintenance(next,{action:'prepare-summary',source:archive});
assert.equal(prepared.review.verified,true);assert.equal(prepared.review.sessions,4);assert.equal(prepared.activationAllowed,false);
assert.equal(await readFile(sentinel,'utf8'),'CURRENT_LOCAL_CONTENT');checks.push('the current runtime prepares the historical backup at the same profile path without touching live data');
const {copyId,restorationId}=prepared;
const ready=path.join(fixture,copyId,'sessions-prepared.json'), held=ready+'.held';
await rename(ready,held);
try {
  await assert.rejects(maintenance(next,{action:'activate',copyId,restorationId}),/尚未完成会话准备/);
  assert.equal(await readFile(sentinel,'utf8'),'CURRENT_LOCAL_CONTENT');
} finally { await rename(held,ready); }
const activated=await maintenance(next,{action:'activate',copyId,restorationId});
assert.equal(activated.state,'live-activated');assert.equal(await readFile(sentinel,'utf8'),'OLD_ARCHIVE_CONTENT');
const owner=open(next);
try{
  await owner.request('start');const page=await owner.request('chatRead',{sessionId});
  const summarize=value=>value.turns.filter(turn=>turn.id===turnId||turn.userTurnId===turnId).map(({id,userTurnId,role,text})=>({id,userTurnId,role,text}));
  assert.deepEqual(summarize(page),summarize(original));assert.ok(JSON.stringify(page.turns).includes('VISIBLE_chat-one'));
  assert.equal(await readFile(capture,'utf8'),prompts);checks.push('the candidate activated the copy and reopened the archived conversation with identical input and reply identities and no replay');
  const {run}=await owner.request('parallel',{action:'list',id:parallelId});
  assert.equal(run.state,'completed');assert.equal(run.restorePending,restorationId);
  const projects=await owner.request('projects');
  const {ProjectReview}=await import(pathToFileURL(path.join(next,'project-review.mjs')));
  const canonical=await realpath(profile), review=new ProjectReview({dataDir:canonical});
  for(const lane of [...run.lanes,run.review]){
    const row=projects.find(project=>project.id===lane.projectId);
    assert.equal(await realpath(row.path),await realpath(lane.path));
    await review.workspace(lane.path);
  }
  checks.push('the activated candidate reopens the archived task and all Git registrations at their live paths without leaving restore mode');
}finally{await owner.close();}
const rollback=await maintenance(next,{action:'rollback',copyId});
assert.equal(rollback.state,'rolled-back');assert.equal(await readFile(sentinel,'utf8'),'CURRENT_LOCAL_CONTENT');
checks.push('rollback returned the previous profile and no ACP prompt was resent');
if(process.argv.includes('--migrate')){
  const receiver=path.join(fixture,'other user','data'),target=path.join(fixture,'relocated project');
  await mkdir(receiver,{recursive:true});await mkdir(target);
  const receiverSentinel=path.join(receiver,'migration-sentinel.txt');
  await writeFile(receiverSentinel,'RECEIVER_ORIGINAL_CONTENT');
  const checked=await maintenance(next,{action:'inspect',source:archive,migrate:true},receiver);
  assert.equal(checked.sameProfile,false);
  assert.equal(checked.restoreCompatible,true);
  assert.deepEqual(checked.externalProjects.map(p=>path.normalize(p).toLowerCase()),[path.normalize(project).toLowerCase()]);
  const migration={action:'prepare-summary',source:archive,migrate:true,archiveSha256:checked.archiveSha256,projectMappings:[]};
  await assert.rejects(maintenance(next,migration,receiver),/映射所有外部工作区/);
  migration.projectMappings=[{sourcePath:checked.externalProjects[0],targetPath:target}];
  const copied=await maintenance(next,migration,receiver);
  assert.equal(copied.review.verified,true);
  assert.equal(await readFile(receiverSentinel,'utf8'),'RECEIVER_ORIGINAL_CONTENT');
  const applied=await maintenance(next,{action:'activate',copyId:copied.copyId,restorationId:copied.restorationId},receiver);
  assert.equal(applied.state,'live-activated');
  const migrated=open(next,receiver);
  try{
    await migrated.request('start');
    const page=await migrated.request('chatRead',{sessionId});
    assert.ok(page.turns.some(turn=>turn.id===turnId));
    const projects=await migrated.request('projects');
    assert.equal(await realpath(projects.find(row=>row.id===page.meta.projectId).path),await realpath(target));
    const {run}=await migrated.request('parallel',{action:'list',id:parallelId});
    const live=await realpath(receiver);
    assert.equal(run.state,'completed');
    for(const lane of [...run.lanes,run.review]) assert.ok((await realpath(lane.path)).startsWith(path.join(live,'desktop-worktrees')+path.sep));
    const agents=await migrated.request('chatCatalog');
    assert.ok(!agents.some(row=>row.name==='Migration chat-one'||row.name==='Migration chat-two'));
    assert.equal(await readFile(capture,'utf8'),prompts);
  }finally{await migrated.close();}
  const reverted=await maintenance(next,{action:'rollback',copyId:copied.copyId},receiver);
  assert.equal(reverted.state,'rolled-back');
  assert.equal(await readFile(receiverSentinel,'utf8'),'RECEIVER_ORIGINAL_CONTENT');
  checks.push('explicit mappings restore external and managed projects to a separate profile, retire historical Agent bindings, and roll back without replay');
}
if(sourceDataVersion!==undefined){
  const fresh=path.join(fixture,'current.asbackup');
  await maintenance(next,{action:'create',destination:fresh});
  const verified=await readBackupArchive({source:fresh,password});
  try{
    const metadata=verified.manifest.metadata;
    assert.equal(metadata.profileDataVersion,1);
    for(const [name,fields,expectedSameRuntime] of [
      ['unknown-version',{profileDataVersion:2},true],
      ['invalid-version',{profileDataVersion:null},true],
      ['unknown-legacy',{profileDataVersion:undefined,runtimeDigest:'0'.repeat(64)},false],
    ]){
      const invalid=path.join(fixture,name+'.asbackup');
      await writeBackupArchive({destination:invalid,password,files:[{path:'data/migration-sentinel.txt',source:sentinel}],metadata:{...metadata,...fields,git:{repos:[],worktrees:[]}}});
      const inspection=await maintenance(next,{action:'inspect',source:invalid});
      assert.equal(inspection.sameRuntime,expectedSameRuntime);
      assert.equal(inspection.restoreCompatible,false);
      await assert.rejects(maintenance(next,{action:'prepare-summary',source:invalid}),/资料格式尚未支持恢复/);
      assert.equal(await readFile(sentinel,'utf8'),'CURRENT_LOCAL_CONTENT');
    }
  }finally{await verified.cleanup();}
  checks.push('authenticated unknown or null data versions and unverified legacy digests are rejected before staging; a matching runtime cannot override the data version');
}
assert.deepEqual(await hashes(old),sourceSha256);
assert.deepEqual(await hashes(next),targetSha256);
const report={ok:true,checks,fixture,sourceVersion,sourceDataVersion,sourceSha256,targetSha256,archiveSha256:created.sha256};
await writeFile(path.join(fixture,'verification.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report));
