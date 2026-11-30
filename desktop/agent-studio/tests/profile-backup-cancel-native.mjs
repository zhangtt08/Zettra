// Deterministically stalled maintenance worker in an owned program-only copy.
import assert from 'node:assert/strict';
import {spawn,execFile} from 'node:child_process';
import {once} from 'node:events';
import {promisify} from 'node:util';
import {mkdtemp,mkdir,copyFile,writeFile,readFile,readdir} from 'node:fs/promises';
import {randomUUID,createHash} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import path from 'node:path';
import os from 'node:os';
const [sourceExe,reportPath]=process.argv.slice(2);assert.ok(sourceExe&&reportPath);
const fixture=await mkdtemp(path.join(os.tmpdir(),'studio-backup-cancel-')),runtime=path.join(fixture,'runtime'),signal=path.join(fixture,'worker-started.json');
await mkdir(path.join(runtime,'cli'),{recursive:true});await writeFile(path.join(runtime,'cli/index.js'),'// Synthetic unused existence marker.');
const executable=path.join(fixture,'Agent Studio.exe');await copyFile(sourceExe,executable);await copyFile(path.join(path.dirname(sourceExe),'runtime/node.exe'),path.join(runtime,'node.exe'));
for(const file of await readdir(path.dirname(sourceExe)))if(file.endsWith('.dll'))await copyFile(path.join(path.dirname(sourceExe),file),path.join(fixture,file));
await writeFile(path.join(runtime,'profile-backup.mjs'),`import{writeFile}from'node:fs/promises';for await(const _ of process.stdin){};await writeFile(${JSON.stringify(signal)},JSON.stringify({pid:process.pid}));setInterval(()=>{},1000);`);
const root=path.join(process.env.LOCALAPPDATA,'local.agentstudio.desktop.backup.verification'),child=spawn(executable,['--verification-stdio','--backup-verification'],{cwd:fixture,windowsHide:true,stdio:['pipe','ignore','ignore']}),exited=once(child,'exit');child.stdin.on('error',()=>{});
const until=async(check,timeout=10000)=>{const end=Date.now()+timeout;while(Date.now()<end){const value=await check();if(value)return value;await delay(50);}throw Error('Native stalled-backup deadline');};
const read=async file=>{try{return JSON.parse(await readFile(file,'utf8'));}catch(error){if(error.code==='ENOENT'||error instanceof SyntaxError)return;throw error;}};
let worker;
try{
  child.stdin.write('agent-studio:backup '+JSON.stringify({id:randomUUID(),request:{action:'create',destination:path.join(fixture,'snapshot.asbackup'),password:'SYNTHETIC_STALLED_WORKER'}})+'\n');
  worker=await until(()=>read(signal));assert.ok(Number.isSafeInteger(worker.pid)&&worker.pid>0);
  console.log(JSON.stringify({fixture,workerPid:worker.pid,held:true}));
  const competingId=randomUUID();child.stdin.write('agent-studio:backup '+JSON.stringify({id:competingId,request:{action:'inspect',source:path.join(fixture,'snapshot.asbackup'),password:'SYNTHETIC_STALLED_WORKER'}})+'\n');
  const competing=await until(async()=>{const receipt=await read(path.join(root,'backup-verification.json'));return receipt?.id===competingId?receipt:undefined;});assert.match(competing.result.Err,/已有资料维护/);
  const stoppedAt=Date.now();child.stdin.write('agent-studio:exit\n');await until(()=>child.exitCode!==null);assert.equal((await exited)[0],0);
  const {stdout}=await promisify(execFile)('powershell.exe',['-NoProfile','-Command',`Get-CimInstance Win32_Process -Filter "ProcessId = ${worker.pid}" | Select-Object ProcessId,CommandLine | ConvertTo-Json -Compress`],{windowsHide:true});
  assert.equal(stdout.includes('profile-backup.mjs'),false,'the owned maintenance worker must exit with its app');
  const report={ok:true,syntheticOnly:true,executableSha256:createHash('sha256').update(await readFile(sourceExe)).digest('hex'),fixture,workerPid:worker.pid,exitMs:Date.now()-stoppedAt,checks:['a native maintenance worker reaches a deterministic held operation','concurrent maintenance is rejected without creating another worker','terminal app exit cancels and drains maintenance within its bounded deadline','the exact owned worker no longer exists after exit'],activationTested:false};
  await mkdir(path.dirname(reportPath),{recursive:true});await writeFile(reportPath,JSON.stringify(report,null,2));console.log(JSON.stringify(report));
}finally{if(child.exitCode===null){child.kill();await exited;}}
