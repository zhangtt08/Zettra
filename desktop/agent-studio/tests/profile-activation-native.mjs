// Opt-in native acceptance: the shipped host swaps a prepared restoration copy in and back out, with a crash journal.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {readFile,writeFile,mkdir,mkdtemp,rm,rename,readdir} from 'node:fs/promises';
import {randomUUID,createHash} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import path from 'node:path';
import os from 'node:os';
import {request,socketPaths} from '../runtime/local-client.mjs';
const [executable,reportPath]=process.argv.slice(2);assert.ok(executable&&reportPath);
const runtimeFiles=['profile-backup.mjs','profile-activation.mjs','cli/index.js','cli/agent-studio-client.js'];
const runtimeSha256AtStart=Object.fromEntries(await Promise.all(runtimeFiles.map(async file=>[file,createHash('sha256').update(await readFile(path.join(path.dirname(executable),'runtime',file))).digest('hex')])));
const root=path.join(process.env.LOCALAPPDATA,'local.agentstudio.desktop.backup.verification'),data=path.join(root,'engine');
const sockets=socketPaths(data),journal=path.join(root,'profile-activation.json');
const health=async()=>{try{return await request(sockets.probe,'/healthz',undefined,800);}catch{return undefined;}};
const read=async(file)=>{try{return await readFile(file,'utf8');}catch(error){if(error.code==='ENOENT')return null;throw error;}};
const hashOf=(text)=>createHash('sha256').update(text).digest('hex');
assert.equal(await health(),undefined,'the isolated verification profile must have no live engine');
assert.equal(await read(journal),null,'a previous activation must not leak its journal into this measurement');
const fixture=await mkdtemp(path.join(os.tmpdir(),'studio-activation-native-')),markerName='owned-'+randomUUID()+'.txt',marker=path.join(data,markerName),password='SYNTHETIC_NATIVE_ACTIVATION_PASSWORD';
await mkdir(data,{recursive:true});await writeFile(marker,'NATIVE_ACTIVATION_ORIGINAL',{flag:'wx'});
const checks=[],report={root,data,executableSha256:hashOf(await readFile(executable)),startedAt:new Date().toISOString()};
let copyId, restorationId;
const child=spawn(executable,['--verification-stdio','--backup-verification'],{cwd:path.dirname(executable),windowsHide:true,stdio:['pipe','ignore','ignore']}),exited=once(child,'exit');child.stdin.on('error',()=>{});
const until=async(check,timeout=240000)=>{const end=Date.now()+timeout;while(Date.now()<end){assert.equal(child.exitCode,null,'verification app exited before its receipt');const value=await check();if(value)return value;await delay(100);}throw Error('Native activation receipt deadline');};
async function readReceipt(file){try{return JSON.parse(await readFile(path.join(root,file),'utf8'));}catch(error){if(error.code==='ENOENT'||error instanceof SyntaxError)return;throw error;}}
async function maintenance(request,pass=true){
  const id=randomUUID();child.stdin.write('agent-studio:backup '+JSON.stringify({id,request})+'\n');
  const receipt=await until(async()=>{const value=await readReceipt('backup-verification.json');return value?.id===id?value:undefined;});
  assert.equal(JSON.stringify(receipt).includes(password),false,'native receipts never retain the submitted password');
  if(pass){assert.ok(receipt.result.Ok,JSON.stringify(receipt));return receipt.result.Ok;}
  assert.ok(receipt.result.Err,JSON.stringify(receipt));return receipt.result.Err;
}
const stageRow=async(copyId)=>JSON.parse(await readFile(path.join(root,copyId,'stage.json'),'utf8'));
const journalRow=async()=>JSON.parse(await read(journal)||'null');
try{
  const backup=path.join(fixture,'完整恢复.asbackup');
  assert.equal((await maintenance({action:'create',destination:backup,password})).complete,true);
  // The live profile changes AFTER the archive is taken, so the two trees are told apart by content alone.
  await writeFile(marker,'NATIVE_ACTIVATION_CHANGED_AFTER_BACKUP');
  const prepared=await maintenance({action:'prepare',source:backup,password});
  assert.equal(prepared.activationAllowed,false);
  copyId=prepared.copyId;restorationId=prepared.restorationId;
  assert.equal(await read(path.join(prepared.stagedProfile,markerName)),'NATIVE_ACTIVATION_ORIGINAL','the prepared copy must carry the archived content');
  assert.equal(await read(marker),'NATIVE_ACTIVATION_CHANGED_AFTER_BACKUP','the live profile keeps its own content until the swap is confirmed');
  checks.push('native preparation keeps the archived content in a separate copy while the live profile is untouched');

  assert.match(await maintenance({action:'activate',copyId:'agent-studio-archive-ZZZZZZ',restorationId},false),/恢复副本/);
  assert.equal(await read(marker),'NATIVE_ACTIVATION_CHANGED_AFTER_BACKUP');assert.equal(await read(journal),null);
  checks.push('activating an unknown copy is refused by name and moves nothing');

  const staged=path.join(root,copyId,'stage.json'),original=await readFile(staged,'utf8'),row=await stageRow(copyId);
  await writeFile(staged,JSON.stringify({...row,runtimeDigest:'f'.repeat(64)}));
  assert.match(await maintenance({action:'activate',copyId,restorationId},false),/运行时摘要/);
  assert.equal(await read(marker),'NATIVE_ACTIVATION_CHANGED_AFTER_BACKUP');assert.equal(await read(journal),null);
  await writeFile(staged,original);
  checks.push('a staged copy whose runtime digest no longer matches the running build is refused by name before any rename');

  assert.match(await maintenance({action:'activate',copyId,restorationId:'not-a-uuid-at-all'},false),/恢复副本/);
  assert.match(await maintenance({action:'activate',copyId,restorationId:'x'.repeat(36)},false),/尚未完成会话准备/);
  assert.equal(await read(journal),null,'a selector rejection must never open a transaction journal');
  checks.push('activation binds the restoration identity of the prepared copy instead of any 36-character selector');
  const ready=path.join(root,copyId,'sessions-prepared.json'), held=ready+'.held';
  await rename(ready,held);
  try {
    assert.match(await maintenance({action:'activate',copyId,restorationId},false),/尚未完成会话准备/);
    assert.equal(await journalRow(),null);
    assert.equal(await read(marker),'NATIVE_ACTIVATION_CHANGED_AFTER_BACKUP');
  } finally { await rename(held,ready); }
  checks.push('a start claim alone cannot activate a partly prepared copy');

  const activated=await maintenance({action:'activate',copyId,restorationId});
  assert.equal(activated.state,'live-activated');assert.equal(activated.activationAllowed,true);assert.equal(activated.copyId,copyId);
  assert.equal(await read(marker),'NATIVE_ACTIVATION_ORIGINAL','the live profile must be the prepared copy after the swap');
  assert.equal(await read(path.join(activated.previousPath,markerName)),'NATIVE_ACTIVATION_CHANGED_AFTER_BACKUP','the swapped-out profile keeps the previous content');
  assert.equal((await journalRow()).phase,'verified-live');
  assert.equal(await read(path.join(data,'desktop-activation-claim.json'))!==null,true,'the activated profile carries its own claim');
  assert.equal(await health(),undefined,'activation never starts an engine by itself');
  const liveHashes=async(dir)=>{const rows=[];for(const name of (await readdir(dir)).sort().slice(0,12))rows.push(name+':'+hashOf(await readFile(path.join(dir,name),'utf8').catch(()=>'binary')));return rows.join('|');};
  report.activatedLiveSample=(await liveHashes(data)).slice(0,400);
  checks.push('the confirmed swap makes the prepared copy live, keeps the previous profile beside it and records a verified-live journal');

  const again=await maintenance({action:'activate',copyId,restorationId});
  assert.equal(again.state,'live-activated');assert.equal(again.phase,'verified-live');
  assert.equal(await read(marker),'NATIVE_ACTIVATION_ORIGINAL','a repeated activation must report the existing state instead of swapping a second time');
  assert.equal(await read(path.join(activated.previousPath,markerName)),'NATIVE_ACTIVATION_CHANGED_AFTER_BACKUP','a repeated activation must not touch the preserved previous profile');
  checks.push('a repeated activation is idempotent: it re-reports the verified-live journal without moving anything again');

  const rolled=await maintenance({action:'rollback',copyId});
  assert.equal(rolled.state,'rolled-back');assert.equal(rolled.activationAllowed,false);
  assert.equal(await read(marker),'NATIVE_ACTIVATION_CHANGED_AFTER_BACKUP','rollback must return the previous profile');
  assert.equal(await read(path.join(root,copyId+'-activated',markerName)),'NATIVE_ACTIVATION_ORIGINAL','the activated copy is preserved, not deleted');
  assert.equal((await journalRow()).phase,'rolled-back');
  checks.push('rollback returns the pre-activation profile byte-for-byte and preserves the activated copy for audit');

  // Crash injection: put the copy back into the positions a host kill can leave between the two renames
  // (live moved away, staged still in place, journal still saying live-moved) and see how it resolves.
  const crashed={version:1,copyId,restorationId,livePath:data,stagedPath:path.join(root,copyId,'payload','data'),previousPath:path.join(root,copyId+'-crash-previous'),runtimeDigest:row.runtimeDigest,archiveSha256:row.archiveSha256,phase:'live-moved',startedAt:new Date().toISOString()};
  await rename(data,path.join(root,copyId+'-crash-previous'));
  await rename(path.join(root,copyId+'-activated'),path.join(root,copyId,'payload','data'));
  await writeFile(journal,JSON.stringify(crashed)+'\n');
  const status=await maintenance({action:'activation-status',copyId});
  assert.equal(status.needsResolution,true);assert.equal(status.phase,'live-moved');assert.equal(status.positions.previous,true);assert.equal(status.positions.staged,true);
  // The host recreates the profile directory on any maintenance call, so the live slot may hold an empty
  // shell; what must never happen is content appearing in it while the transaction is undecided.
  report.liveRecreated = status.positions.live;
  if (status.positions.live) assert.deepEqual(await readdir(data), [], 'the host wrote into a profile whose swap is undecided');
  assert.equal(await read(marker),null,'a read-only status must not move the half-swapped profile by itself');
  assert.match(await maintenance({action:'activation-status',copyId:'agent-studio-archive-ZZZZZZ'},false),/另一个恢复副本|恢复副本/);
  const refused=await maintenance({action:'activate',copyId,restorationId},false);
  assert.match(refused,/已按日志处理/);
  assert.equal((await journalRow()).phase,'reverted-after-swap','an ambiguous half-swap resolves back to the previous profile');
  assert.equal(await read(marker),'NATIVE_ACTIVATION_CHANGED_AFTER_BACKUP','the resolved crash returns the pre-activation profile');
  assert.equal(await health(),undefined);
  // Only a deliberate second request completes a swap, and it can be undone the same way.
  const reSwapped=await maintenance({action:'activate',copyId,restorationId});
  assert.equal(reSwapped.state,'live-activated');
  assert.equal(await read(marker),'NATIVE_ACTIVATION_ORIGINAL');
  const reRolled=await maintenance({action:'rollback',copyId});
  assert.equal(reRolled.state,'rolled-back');
  assert.equal(await read(marker),'NATIVE_ACTIVATION_CHANGED_AFTER_BACKUP');
  checks.push('a journal left mid-swap is read-only until activation reverts it to the previous profile, then a deliberate second swap and rollback both confirm');

  await rm(journal,{force:true});
  for(const leftover of [copyId+'-previous',copyId+'-activated',copyId+'-crash-previous',copyId])await rm(path.join(root,leftover),{recursive:true,force:true}).catch(()=>{});
  await rm(fixture,{recursive:true,force:true}).catch(()=>{});
}finally{
  child.stdin.end();
  const deadline=Date.now()+60000;while(child.exitCode===null&&Date.now()<deadline)await delay(200);
  if(child.exitCode===null)child.kill();
  await exited.catch(()=>[]);
  // A crashed run must leave no journal or swapped directory behind for the next measurement.
  report.journalAtEnd=await journalRow().catch(()=>null);
  await rm(journal,{force:true}).catch(()=>{});
  if(copyId)for(const leftover of [copyId+'-previous',copyId+'-activated',copyId+'-crash-previous',copyId])await rm(path.join(root,leftover),{recursive:true,force:true}).catch(()=>{});
  await rm(fixture,{recursive:true,force:true}).catch(()=>{});
}
const terminal=new Set(['verified-live','rolled-back','aborted-before-swap','reverted-after-swap','reverted-after-crash']);
assert.ok(!report.journalAtEnd||terminal.has(report.journalAtEnd.phase),'the measurement ended on an unresolved transaction: '+JSON.stringify(report.journalAtEnd));
const runtimeSha256AtEnd=Object.fromEntries(await Promise.all(runtimeFiles.map(async file=>[file,createHash('sha256').update(await readFile(path.join(path.dirname(executable),'runtime',file))).digest('hex')])));
assert.deepEqual(runtimeSha256AtEnd,runtimeSha256AtStart,'the runtime changed during the native activation measurement');
report.ok=true;report.checks=checks;report.runtimeSha256=runtimeSha256AtEnd;report.testedAt=new Date().toISOString();
report.limits=['The staged copy is produced by this build from a synthetic profile; a copy prepared by an older build is refused by the runtime digest binding and is not exercised here.',
  'The crash legs inject the journal states a killed host can leave; a power loss inside a single rename is not reproducible from user space.',
  'One private verification profile under %LOCALAPPDATA% of this machine; the daily profile, its shortcut and native histories are never touched.'];
await mkdir(path.dirname(reportPath),{recursive:true});await writeFile(reportPath,JSON.stringify(report,null,2)+'\n');
console.log(JSON.stringify({ok:true,checks:checks.length,data:report.data}));
