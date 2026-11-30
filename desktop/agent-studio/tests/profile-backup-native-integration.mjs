// Normal binary and a dedicated synthetic identity; never replace or activate a profile.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {readFile,writeFile,mkdir,mkdtemp,access} from 'node:fs/promises';
import {randomUUID,createHash} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import path from 'node:path';
import os from 'node:os';
import {request,socketPaths} from '../runtime/local-client.mjs';
import {readBackupArchive} from '../runtime/backup-archive.mjs';
const [executable,reportPath]=process.argv.slice(2);assert.ok(executable&&reportPath);
const runtimeFiles=['profile-backup.mjs','profile-activation.mjs','backup-archive.mjs','profile-git.mjs','restored-workflows.mjs','collaboration.mjs','parallel.mjs','project-review.mjs','cli/index.js','cli/agent-studio-client.js'];
const runtimeSha256AtStart=Object.fromEntries(await Promise.all(runtimeFiles.map(async file=>[file,createHash('sha256').update(await readFile(path.join(path.dirname(executable),'runtime',file))).digest('hex')])));
const root=path.join(process.env.LOCALAPPDATA,'local.agentstudio.desktop.backup.verification'),data=path.join(root,'engine'),sockets=socketPaths(data);
const health=async()=>{try{return await request(sockets.probe,'/healthz',undefined,800);}catch{return undefined;}};
assert.equal(await health(),undefined,'the isolated verification profile must have no live engine');
const fixture=await mkdtemp(path.join(os.tmpdir(),'studio-backup-native-')),marker=path.join(data,'owned-'+randomUUID()+'.txt'),password='SYNTHETIC_NATIVE_BACKUP_PASSWORD';
await mkdir(data,{recursive:true});await writeFile(marker,'NATIVE_BACKUP_PRESERVE',{flag:'wx'});
const sourceHash=createHash('sha256').update(await readFile(marker)).digest('hex'),checks=[];
const child=spawn(executable,['--verification-stdio','--backup-verification'],{cwd:path.dirname(executable),windowsHide:true,stdio:['pipe','ignore','ignore']}),exited=once(child,'exit');child.stdin.on('error',()=>{});
const until=async(check,timeout=60000)=>{const end=Date.now()+timeout;while(Date.now()<end){assert.equal(child.exitCode,null,'verification app exited before its receipt');const value=await check();if(value)return value;await delay(100);}throw Error('Native backup receipt deadline');};
async function readReceipt(file){try{return JSON.parse(await readFile(path.join(root,file),'utf8'));}catch(error){if(error.code==='ENOENT'||error instanceof SyntaxError)return;throw error;}}
async function maintenance(request,pass=true){
  const id=randomUUID();child.stdin.write('agent-studio:backup '+JSON.stringify({id,request})+'\n');
  const receipt=await until(async()=>{const value=await readReceipt('backup-verification.json');return value?.id===id?value:undefined;});
  assert.equal(JSON.stringify(receipt).includes(password),false,'native receipts never retain the submitted password');
  if(pass){assert.ok(receipt.result.Ok,JSON.stringify(receipt));return receipt.result.Ok;}
  assert.ok(receipt.result.Err,JSON.stringify(receipt));return receipt.result.Err;
}
try{
  const backup=path.join(fixture,'完整资料.asbackup');
  const created=await maintenance({action:'create',destination:backup,password});assert.equal(created.complete,true);assert.equal(created.encrypted,true);assert.equal(await health(),undefined);
  const archive=await readBackupArchive({source:backup,password});try{assert.equal(await readFile(path.join(archive.root,'data',path.basename(marker)),'utf8'),'NATIVE_BACKUP_PRESERVE');}finally{await archive.cleanup();}
  const archiveHash=createHash('sha256').update(await readFile(backup)).digest('hex');assert.equal(archiveHash,created.sha256);checks.push('the normal native command creates an authenticated encrypted backup of its own synthetic profile without starting an engine');
  await maintenance({action:'create',destination:backup,password},false);assert.equal(createHash('sha256').update(await readFile(backup)).digest('hex'),archiveHash);checks.push('an existing backup is rejected without overwriting any archive bytes');
  assert.match(await maintenance({action:'inspect',source:backup,password:'wrong-password'},false),/口令|认证|验证|authenticate|Unsupported/i);assert.equal(await readFile(marker,'utf8'),'NATIVE_BACKUP_PRESERVE');checks.push('wrong-password inspection preserves original data and archive');
  assert.match(await maintenance({action:'activate',source:backup,password},false),/恢复副本/);
  assert.match(await maintenance({action:'create',destination:backup+'.other',password,dataDir:fixture},false),/备份操作/);await assert.rejects(access(backup+'.other'),{code:'ENOENT'});checks.push('activation without a prepared copy selector and renderer-supplied profile overrides are both rejected before maintenance');
  const preparedCold=await maintenance({action:'prepare',source:backup,password});assert.equal(preparedCold.activationAllowed,false);assert.equal(preparedCold.executionPreparationComplete,false);assert.equal(preparedCold.review.verified,true);assert.equal(preparedCold.review.executionAllowed,false);assert.equal(Object.hasOwn(preparedCold,'preparation'),false);assert.equal(Buffer.byteLength(JSON.stringify(preparedCold))<65536,true);assert.equal(await readFile(path.join(preparedCold.stagedProfile,path.basename(marker)),'utf8'),'NATIVE_BACKUP_PRESERVE');assert.equal(await health(),undefined);
  assert.match(await maintenance({action:'prepare-summary',source:backup,password},false),/备份操作/);checks.push('native preparation forwards only its host-owned compact worker action, preserves full staged records and never starts a cold execution engine');
  const reviewed=await maintenance({action:'review',copyId:preparedCold.copyId,restorationId:preparedCold.restorationId});assert.equal(reviewed.executionAllowed,false);assert.equal(reviewed.activationAllowed,false);assert.equal(reviewed.total,0);assert.deepEqual(reviewed.sessions,[]);assert.equal(await health(),undefined);checks.push('native read-only review binds a prepared copy without a password, profile override or cold execution engine');
  assert.match(await maintenance({action:'review',copyId:preparedCold.copyId,restorationId:preparedCold.restorationId,dataDir:fixture},false),/恢复副本|审阅位置/);assert.match(await maintenance({action:'review',copyId:'../foreign',restorationId:preparedCold.restorationId},false),/恢复副本|审阅位置/);checks.push('native review rejects selected data paths and foreign copy selectors before reading');
  const invalidDecision={action:'decide',copyId:preparedCold.copyId,restorationId:preparedCold.restorationId,sessionId:randomUUID(),inputIndex:0,target:'input',requestId:randomUUID(),expectedIndexSha256:'0'.repeat(64),expectedRecordSha256:'0'.repeat(64),expectedDecisionSha256:null,choice:'keep-paused'};
  assert.match(await maintenance(invalidDecision,false),/不属于恢复副本|所选/);assert.equal(await health(),undefined);checks.push('native inactive arrangements reach the verified SDK and reject a missing source session without starting the engine');
  assert.match(await maintenance({...invalidDecision,dataDir:fixture},false),/恢复副本|审阅位置/);assert.match(await maintenance({...invalidDecision,tokenBudget:-1},false),/恢复副本|审阅位置/);checks.push('native arrangement rejects selected profile paths and invalid budgets before maintenance');
  child.stdin.write('agent-studio:start\n');await until(health);
  assert.match(await maintenance({action:'create',destination:backup+'.busy',password},false),/停止引擎/);await assert.rejects(access(backup+'.busy'),{code:'ENOENT'});
  const preview=await maintenance({action:'inspect',source:backup,password});assert.equal(preview.activationAllowed,false);assert.equal(preview.sameProfile,true);assert.equal(preview.sameRuntime,true);assert.ok(await health());checks.push('creating with a live engine is rejected while read-only inspection preserves the live engine');
  const staged=await maintenance({action:'stage',source:backup,password});assert.equal(staged.activationAllowed,false);assert.equal(staged.state,'verified-not-active');assert.equal(await readFile(path.join(staged.stagedProfile,path.basename(marker)),'utf8'),'NATIVE_BACKUP_PRESERVE');assert.ok(await health());checks.push('native staging creates a separate verified profile without activating old work or disrupting the live engine');
  const preparedWarm=await maintenance({action:'prepare',source:backup,password});assert.equal(preparedWarm.review.verified,true);assert.equal(preparedWarm.activationAllowed,false);assert.ok(await health());checks.push('preparing a separate paused copy leaves an already-ready original engine available');
  const stopAt=Date.now();child.stdin.write('agent-studio:stop\n');await until(async()=>{const receipt=await readReceipt('stop-verification.json');return receipt?.receivedAt>=stopAt&&receipt?.result?.Ok?.state==='stopped'&&!await health();});
  assert.equal(createHash('sha256').update(await readFile(marker)).digest('hex'),sourceHash);assert.equal(createHash('sha256').update(await readFile(backup)).digest('hex'),archiveHash);
  const receipt=await readFile(path.join(root,'backup-verification.json'),'utf8');assert.equal(receipt.includes(password),false);
  for(const file of ['bridge.log','desktop.log']){let value;try{value=await readFile(path.join(data,file),'utf8');}catch(error){if(error.code==='ENOENT')continue;throw error;}assert.equal(value.includes(password),false);}
  child.stdin.write('agent-studio:exit\n');assert.equal((await exited)[0],0);assert.equal(await health(),undefined);checks.push('shutdown completes, source/archive hashes remain exact, and native receipts/logs contain no backup password');
  const runtimeSha256=Object.fromEntries(await Promise.all(runtimeFiles.map(async name=>[name,createHash('sha256').update(await readFile(path.join(path.dirname(executable),'runtime',name))).digest('hex')])));
  assert.deepEqual(runtimeSha256,runtimeSha256AtStart,'native runtime changed during backup verification');
  const report={ok:true,syntheticOnly:true,executable,executableSha256:createHash('sha256').update(await readFile(executable)).digest('hex'),fixture,data,backup,stagedProfile:staged.stagedProfile,preparedProfile:preparedWarm.stagedProfile,preparationSummary:preparedWarm.review,checks,runtimeSha256,activationTested:false,limits:['Same-runtime staging only; transaction activation, version migration and rollback remain unfinished.','No daily profile, native credentials or actual model calls were used.']};
  await mkdir(path.dirname(reportPath),{recursive:true});
  await writeFile(reportPath,JSON.stringify(report,null,2));console.log(JSON.stringify(report));
}finally{if(child.exitCode===null){child.stdin.end('agent-studio:exit\n');await exited;}}
