// Native admission only: hold synthetic maintenance in a private program copy.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {cp,copyFile,readFile,writeFile,mkdtemp,readdir,mkdir} from 'node:fs/promises';
import {createHash,randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import path from 'node:path';
import os from 'node:os';
import {request,socketPaths} from '../runtime/local-client.mjs';

const [sourceExe,reportPath]=process.argv.slice(2);assert.ok(sourceExe&&reportPath);
const sourceRoot=path.dirname(sourceExe),fixture=await mkdtemp(path.join(os.tmpdir(),'studio-backup-admission-'));
const executable=path.join(fixture,'Agent Studio.exe');await copyFile(sourceExe,executable);
await cp(path.join(sourceRoot,'runtime'),path.join(fixture,'runtime'),{recursive:true,errorOnExist:true,force:false});
for(const file of await readdir(sourceRoot))if(file.endsWith('.dll'))await copyFile(path.join(sourceRoot,file),path.join(fixture,file));
const originalWorker=await readFile(path.join(sourceRoot,'runtime/profile-backup.mjs'));
await writeFile(path.join(fixture,'runtime/profile-backup.mjs'),`
import {readFile,writeFile,access} from 'node:fs/promises';import {watch} from 'node:fs';import path from 'node:path';
let input='';for await(const chunk of process.stdin)input+=chunk;
const action=JSON.parse(input).action,root=${JSON.stringify(fixture)},release=path.join(root,action+'.release');
await writeFile(path.join(root,action+'.started'),JSON.stringify({action,pid:process.pid}));
await new Promise((resolve,reject)=>{const watcher=watch(root,()=>{void check();});watcher.on('error',reject);async function check(){try{await access(release);watcher.close();resolve();}catch(error){if(error.code!=='ENOENT'){watcher.close();reject(error);}}}void check();});
console.log(JSON.stringify({ok:true,result:{syntheticOnly:true,activationAllowed:false,heldAction:action}}));
`);
const root=path.join(process.env.LOCALAPPDATA,'local.agentstudio.desktop.backup.verification'),data=path.join(root,'engine'),sockets=socketPaths(data);
const health=async()=>{try{return await request(sockets.probe,'/healthz',undefined,800);}catch{return undefined;}};
assert.equal(await health(),undefined,'the private verification identity must be unused');
const child=spawn(executable,['--verification-stdio','--backup-verification'],{cwd:fixture,windowsHide:true,stdio:['pipe','ignore','ignore']}),exited=once(child,'exit');child.stdin.on('error',()=>{});
const until=async(check)=>{const end=Date.now()+60000;while(Date.now()<end){assert.equal(child.exitCode,null);const value=await check();if(value)return value;await delay(100);}throw Error('Native independent-maintenance admission deadline');};
const read=async file=>{try{return JSON.parse(await readFile(file,'utf8'));}catch(error){if(error.code==='ENOENT'||error instanceof SyntaxError)return;throw error;}};
const checks=[];
try{
  for(const action of ['inspect','prepare','decide']){
    const heldAction=action==='prepare'?'prepare-summary':action,id=randomUUID();
    const request=action==='decide'?{action,copyId:'agent-studio-archive-ABC123',restorationId:randomUUID(),sessionId:randomUUID(),inputIndex:0,target:'input',requestId:randomUUID(),expectedIndexSha256:'0'.repeat(64),expectedRecordSha256:'0'.repeat(64),expectedDecisionSha256:null,choice:'keep-paused'}:{action,source:path.join(fixture,'synthetic.asbackup'),password:'SYNTHETIC_ADMISSION_PASSWORD'};
    child.stdin.write('agent-studio:backup '+JSON.stringify({id,request})+'\n');
    const worker=await until(()=>read(path.join(fixture,heldAction+'.started')));assert.equal(worker.action,heldAction);
    assert.equal(await health(),undefined,'maintenance alone starts no execution engine');
    child.stdin.write('agent-studio:start\n');assert.ok(await until(health));
    const pending=await read(path.join(root,'backup-verification.json'));assert.notEqual(pending?.id,id,'maintenance must still be pending when the real source engine becomes ready');
    checks.push(action+' admits a real shipped source engine while its separate maintenance worker remains explicitly held');
    await writeFile(path.join(fixture,heldAction+'.release'),'release',{flag:'wx'});
    const result=await until(async()=>{const row=await read(path.join(root,'backup-verification.json'));return row?.id===id?row:undefined;});
    assert.equal(result.result.Ok?.heldAction,heldAction);assert.equal(result.result.Ok.activationAllowed,false);assert.ok(await health());
    checks.push(action+' completion retains the running source engine and creates no activation receipt');
    if(action==='inspect'){
      const swapId=randomUUID();child.stdin.write('agent-studio:backup '+JSON.stringify({id:swapId,request:{action:'activate',copyId:'agent-studio-archive-ABC123',restorationId:randomUUID()}})+'\n');
      const refused=await until(async()=>{const row=await read(path.join(root,'backup-verification.json'));return row?.id===swapId?row:undefined;});
      assert.match(String(refused.result.Err||''),/停止引擎/);assert.ok(await health(),'the live engine must stay untouched by a refused swap');
      checks.push('a profile swap requested while the engine holds its lease is refused by name before any maintenance worker starts');
    }
    const stopAt=Date.now();child.stdin.write('agent-studio:stop\n');await until(async()=>{const row=await read(path.join(root,'stop-verification.json'));return row?.receivedAt>=stopAt&&row?.result?.Ok?.state==='stopped'&&!await health();});
  }
  child.stdin.end('agent-studio:exit\n');assert.equal((await exited)[0],0);assert.equal(await health(),undefined);
  assert.deepEqual(await readFile(path.join(sourceRoot,'runtime/profile-backup.mjs')),originalWorker,'never replace the candidate maintenance worker');
  const report={ok:true,syntheticOnly:true,executableSha256:createHash('sha256').update(await readFile(sourceExe)).digest('hex'),fixture,checks,activationTested:false,limits:['The held maintenance worker is synthetic; archive authentication and preparation semantics are verified by the separate real native suite.','Native admission uses the real shipped source engine; UI ordering is covered by the real DOM suite. No model or daily profile is used.']};
  await mkdir(path.dirname(reportPath),{recursive:true});await writeFile(reportPath,JSON.stringify(report,null,2));console.log(JSON.stringify(report));
}finally{
  if(child.exitCode===null){child.stdin.end('agent-studio:exit\n');const ended=await Promise.race([exited.then(()=>true),delay(30000,undefined,{ref:false}).then(()=>false)]);if(!ended){child.kill();await exited;}}
}
