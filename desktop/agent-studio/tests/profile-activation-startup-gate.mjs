// Opt-in native acceptance: an unresolved profile swap must keep the engine from starting at all.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {readFile,writeFile,mkdir,mkdtemp,rm,rename} from 'node:fs/promises';
import {randomUUID,createHash} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import path from 'node:path';
import os from 'node:os';
import {request,socketPaths} from '../runtime/local-client.mjs';
const [executable,reportPath]=process.argv.slice(2);assert.ok(executable&&reportPath);
const runtimeFiles=['profile-activation.mjs','profile-backup.mjs','bridge.mjs','local-client.mjs','cli/index.js','cli/agent-studio-client.js'];
const runtimeHashes=async()=>Object.fromEntries(await Promise.all(runtimeFiles.map(async file=>[file,createHash('sha256').update(await readFile(path.join(path.dirname(executable),'runtime',file))).digest('hex')])));
const runtimeSha256AtStart=await runtimeHashes();
const root=path.join(process.env.LOCALAPPDATA,'local.agentstudio.desktop.backup.verification'),data=path.join(root,'engine');
const journal=path.join(root,'profile-activation.json'),sockets=socketPaths(data);
const receipt=path.join(root,'start-verification.json');
const health=async()=>{try{return await request(sockets.probe,'/healthz',undefined,800);}catch{return undefined;}};
const read=async(file)=>{try{return JSON.parse(await readFile(file,'utf8'));}catch(error){if(error.code==='ENOENT'||error instanceof SyntaxError)return null;throw error;}};
const readText=async(file)=>{try{return await readFile(file,'utf8');}catch(error){if(error.code==='ENOENT')return null;throw error;}};
assert.equal(await health(),undefined,'the isolated verification profile must have no live engine');
assert.equal(await read(journal),null,'a previous measurement must not leave its activation journal behind');
const fixture=await mkdtemp(path.join(os.tmpdir(),'studio-activation-gate-')),marker=path.join(data,'owned-'+randomUUID()+'.txt');
await mkdir(data,{recursive:true});await writeFile(marker,'GATE_ORIGINAL',{flag:'wx'});
const checks=[],report={root,data,executableSha256:createHash('sha256').update(await readFile(executable)).digest('hex'),startedAt:new Date().toISOString()};
const child=spawn(executable,['--verification-stdio','--backup-verification'],{cwd:path.dirname(executable),windowsHide:true,stdio:['pipe','ignore','ignore']}),exited=once(child,'exit');child.stdin.on('error',()=>{});
const until=async(check,timeout=180000)=>{const end=Date.now()+timeout;while(Date.now()<end){assert.equal(child.exitCode,null,'verification app exited before its receipt');const value=await check();if(value)return value;await delay(150);}throw Error('Native start receipt deadline');};
try{
  const staged=path.join(fixture,'payload','data'),previous=path.join(fixture,'engine-previous');
  await mkdir(staged,{recursive:true});await writeFile(path.join(staged,path.basename(marker)),'GATE_RESTORED');
  await mkdir(previous,{recursive:true});await writeFile(path.join(previous,path.basename(marker)),'GATE_ORIGINAL');
  const entry={version:1,copyId:'agent-studio-archive-GATE01',restorationId:randomUUID(),livePath:data,stagedPath:staged,previousPath:previous,runtimeDigest:'a'.repeat(64),archiveSha256:'b'.repeat(64),phase:'live-moved',startedAt:new Date().toISOString()};
  await writeFile(journal,JSON.stringify(entry)+'\n');
  // This profile is shared with the activation measurement that runs in the same chain: a receipt left by
  // that run would satisfy the poll instantly and report the previous start instead of the refused one.
  const stopReceipt=path.join(root,'stop-verification.json');
  await rm(receipt,{force:true});await rm(stopReceipt,{force:true});
  assert.equal(await read(receipt),null,'the start receipt must be written by this measurement');
  assert.equal(await read(stopReceipt),null,'the stop receipt must be written by this measurement');
  child.stdin.write('agent-studio:start\n');
  const refused=await until(async()=>{const row=await read(receipt);return row&&row.receivedAt?row:undefined;});
  assert.match(String(refused.result.Err??''),/激活|回退/,'the host must name the unfinished swap it is refusing to run over, got '+JSON.stringify(refused.result));
  assert.equal(await health(),undefined,'a pending swap must keep the execution engine from starting');
  assert.equal(await readText(marker),'GATE_ORIGINAL','the refused start must not touch the half-swapped profile');
  checks.push('a pending activation journal refuses the engine start by name and leaves every profile position untouched');
  await rm(receipt,{force:true});
  await rename(data,path.join(root,'engine-restore-from-gate'));await rename(previous,data);
  entry.phase='reverted-after-swap';await writeFile(journal,JSON.stringify(entry)+'\n');
  child.stdin.write('agent-studio:start\n');
  const allowed=await until(async()=>{const row=await read(receipt);return row&&row.receivedAt?row:undefined;});
  assert.ok(allowed.result.Ok,JSON.stringify(allowed));
  assert.ok(await until(async()=>await health()));
  checks.push('once the journal is terminal the same host starts its engine normally');
  child.stdin.write('agent-studio:stop\n');
  await until(async()=>{const row=await read(path.join(root,'stop-verification.json'));return row?.result?.Ok?.state==='stopped'?row:undefined;});
  assert.equal(await health(),undefined);
}finally{
  await rm(journal,{force:true}).catch(()=>{});
  child.stdin.end('agent-studio:exit\n');
  const outcome=await Promise.race([exited,delay(60000).then(()=>[null])]);
  assert.equal(outcome[0],0,'the verification host must exit cleanly after the gate measurement');
  await rm(path.join(root,'engine-restore-from-gate'),{recursive:true,force:true}).catch(()=>{});
  await rm(receipt,{force:true}).catch(()=>{});
  await rm(path.join(root,'stop-verification.json'),{force:true}).catch(()=>{});
  await rm(fixture,{recursive:true,force:true}).catch(()=>{});
}
assert.equal(await read(journal),null,'the gate measurement leaves no journal');
const runtimeSha256=await runtimeHashes();
assert.deepEqual(runtimeSha256,runtimeSha256AtStart,'the runtime changed during the native activation gate measurement');
report.ok=true;report.checks=checks;report.runtimeSha256=runtimeSha256;report.testedAt=new Date().toISOString();
report.limits=['The injected journal is the exact shape the shipped worker writes, placed by the measurement instead of by a real host kill.',
  'One private verification profile; the daily profile and native histories are never touched.'];
await mkdir(path.dirname(reportPath),{recursive:true});await writeFile(reportPath,JSON.stringify(report,null,2)+'\n');
console.log(JSON.stringify({ok:true,checks:checks.length,data:report.data}));
