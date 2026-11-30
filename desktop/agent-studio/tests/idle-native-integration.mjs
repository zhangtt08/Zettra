// Normal binary, fixed private verification identity; no daily instance or credentials.
import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { once } from 'node:events';
import { readFile, writeFile, mkdir, mkdtemp, realpath } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { request, socketPaths, projectRows } from '../runtime/local-client.mjs';
const [executable,reportPath]=process.argv.slice(2);assert.ok(executable&&reportPath);
const runtimeRoot=path.join(path.dirname(executable),'runtime'),runtimeFiles=['bridge.mjs','local-client.mjs','cli/index.js','cli/agent-studio-client.js'];
const runtimeSha256=Object.fromEntries(await Promise.all(runtimeFiles.map(async file=>[file,createHash('sha256').update(await readFile(path.join(runtimeRoot,file))).digest('hex')])));
const data=path.join(process.env.LOCALAPPDATA,'local.agentstudio.desktop.idle.verification/engine'), sockets=socketPaths(data), execute=promisify(execFile);
await mkdir(data,{recursive:true});
const project=await realpath(await mkdtemp(path.join(os.tmpdir(),'studio-idle-native-'))), marker=path.join(project,'preserved.txt');await writeFile(marker,'PRESERVED_IDLE_NATIVE');
const child=spawn(executable,['--verification-stdio','--idle-verification'],{cwd:path.dirname(executable),windowsHide:true,stdio:['pipe','ignore','ignore']}),exited=once(child,'exit');child.stdin.on('error',()=>{});
const checks=[], samples=[], observed=new Set();
const until=async(check,timeout=45000)=>{const end=Date.now()+timeout;while(Date.now()<end){const value=await check();if(value)return value;await delay(250);}throw Error('Native idle acceptance deadline');};
async function sample(phase) {
  const {stdout}=await execute('powershell.exe',['-NoProfile','-Command','Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,WorkingSetSize,PrivatePageCount | ConvertTo-Json -Compress'],{windowsHide:true});
  const rows=JSON.parse(stdout),owned=new Set([child.pid]);let added;
  do{added=false;for(const row of rows)if(owned.has(row.ParentProcessId)&&!owned.has(row.ProcessId)){owned.add(row.ProcessId);added=true;}}while(added);
  const selected=rows.filter((row)=>owned.has(row.ProcessId)),nodes=selected.filter((row)=>row.Name==='node.exe');for(const row of selected)observed.add(row.ProcessId);
  const value={phase,at:new Date().toISOString(),nodePids:nodes.map((row)=>row.ProcessId),nodeWorkingSetMiB:nodes.reduce((n,row)=>n+Number(row.WorkingSetSize),0)/1048576,totalWorkingSetMiB:selected.reduce((n,row)=>n+Number(row.WorkingSetSize),0)/1048576,totalPrivateMiB:selected.reduce((n,row)=>n+Number(row.PrivatePageCount),0)/1048576,processes:selected.length};samples.push(value);console.log(JSON.stringify(value));return value;
}
const health=async()=>{try{const value=await request(sockets.probe,'/healthz',undefined,800);return value.ok?value:undefined;}catch{return undefined;}};
async function recycleReceipt(){const after=Date.now();child.stdin.write('agent-studio:recycle\n');return until(async()=>{try{const row=JSON.parse(await readFile(path.join(data,'idle-verification.json'),'utf8'));if(row.receivedAt<after-100)return;const result=row.result.Ok;assert.ok(result);if(result.recycled===true){assert.ok(row.staleRead.Err);assert.equal(row.status.Ok.state,'stopped');}else{assert.equal(row.status.Ok.state,'ready');assert.equal(typeof result.idleBlocked,'string');}return result;}catch(error){if(error.code==='ENOENT'||error instanceof SyntaxError)return;throw error;}});}
try {
  await delay(2500);assert.equal((await sample('cold')).nodePids.length,0);assert.equal((await recycleReceipt()).recycled,true);assert.equal((await sample('cold-recycle')).nodePids.length,0);checks.push('cold release does not start a bridge or engine');
  child.stdin.write('agent-studio:ui-start\n');const first=await until(health);await delay(2000);const warm=await sample('first-ready');assert.ok(warm.nodePids.includes(first.pid));
  const catalog=JSON.parse(await readFile(path.join(data,'workspace-catalog.json'),'utf8'));
  const workspace=catalog.workspaces.find((row)=>row.state==='active').workspaceId;
  await request(sockets.control,'/project-control',{type:'local-project/add',machineId:catalog.machine.machineId,rootPath:project,workspace});
  checks.push('first UI intent starts its shipped private engine and admits an owned synthetic project');
  const began=Date.now();let recycled;
  while(Date.now()-began<100000){await delay(4000);const row=await sample('hidden-wait');if(!row.nodePids.length){recycled=row;break;}}
  assert.ok(recycled,'hidden idle policy did not recycle its engine');assert.equal(child.exitCode,null);const receipt=JSON.parse(await readFile(path.join(data,'last-shutdown.json'),'utf8'));assert.equal(receipt.confirmed,true);assert.equal(receipt.exitCode,0);assert.ok(Date.now()-began>=25000);const nativeVisibility=JSON.parse(await readFile(path.join(data,'idle-window.json'),'utf8'));assert.equal(nativeVisibility.visible,false);assert.ok(nativeVisibility.at>=began);checks.push('real hidden UI automatically releases every owned Node process after the idle window with confirmed persistence');
  child.stdin.write('agent-studio:ui-start\n');const second=await until(health);assert.notEqual(second.pid,first.pid);await delay(1500);await sample('second-ready');
  const nextCatalog=JSON.parse(await readFile(path.join(data,'workspace-catalog.json'),'utf8'));assert.equal(nextCatalog.machine.machineId,catalog.machine.machineId);const projects=await request(sockets.control,'/project-control',{type:'local-project/list',machineId:catalog.machine.machineId});assert.ok(projectRows(projects).some((row)=>path.resolve(row.path).toLowerCase()===project.toLowerCase()));assert.equal(await readFile(marker,'utf8'),'PRESERVED_IDLE_NATIVE');checks.push('next UI intent creates a fresh engine while preserving registered project and file data');
  const manual=await until(async()=>{const result=await recycleReceipt();return result.recycled===true?result:undefined;});assert.equal(manual.recycled,true);assert.equal(manual.warning,null);assert.equal((await sample('manual-recycled')).nodePids.length,0);checks.push('explicit idle release also drains its owned process job');
  child.stdin.end('agent-studio:exit\n');assert.equal((await exited)[0],0);
  const {stdout}=await execute('powershell.exe',['-NoProfile','-Command','Get-CimInstance Win32_Process | Select-Object -ExpandProperty ProcessId | ConvertTo-Json -Compress'],{windowsHide:true});assert.ok(!JSON.parse(stdout).some((pid)=>observed.has(pid)));checks.push('all observed verifier processes exit without signaling another application');
  const beforeRecycle=samples.findLast((row)=>row.nodePids.length&&new Date(row.at)<=new Date(recycled.at));
  for(const [file,digest]of Object.entries(runtimeSha256))assert.equal(createHash('sha256').update(await readFile(path.join(runtimeRoot,file))).digest('hex'),digest,'runtime changed during idle verification: '+file);
  const report={ok:true,verificationOnly:true,runtimeSha256,executable,exeSha256:createHash('sha256').update(await readFile(executable)).digest('hex'),data,project,checks,samples,nativeVisibility,autoRecycleElapsedMs:new Date(recycled.at)-new Date(warm.at),releasedNodeMiB:beforeRecycle.nodeWorkingSetMiB,testedAt:new Date().toISOString()};await mkdir(path.dirname(reportPath),{recursive:true});await writeFile(reportPath,JSON.stringify(report,null,2));console.log(JSON.stringify({ok:true,checks}));
} finally {if(child.exitCode===null){child.stdin.end('agent-studio:exit\n');const done=await Promise.race([exited.then(()=>true),delay(30000,undefined,{ref:false}).then(()=>false)]);if(!done){child.kill();await exited;}}}
