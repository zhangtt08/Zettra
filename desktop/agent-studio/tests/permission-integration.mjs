// Actual private Lody owner and synthetic ACP, without accounts or real inference.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {mkdtemp,mkdir,readFile,writeFile,realpath} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import os from 'node:os';
import path from 'node:path';
const desktop=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),runtime=path.join(desktop,'runtime-dist');
const fixture=await realpath(await mkdtemp(path.join(os.tmpdir(),'studio-permission-acp-'))),data=path.join(fixture,'data'),native=path.join(fixture,'native'),projectPath=path.join(fixture,'project');
await Promise.all([data,native,projectPath].map(folder=>mkdir(folder)));
const sentinel=path.join(projectPath,'preserved.txt');await writeFile(sentinel,'PRESERVED');
const child=spawn(path.join(runtime,'node.exe'),[path.join(runtime,'bridge.mjs')],{env:{...process.env,LODY_DATA_DIR:data,AGENT_STUDIO_NATIVE_HOME:native},windowsHide:true,stdio:['pipe','pipe','inherit']}),exited=once(child,'exit'),pending=new Map();let next=0;
createInterface({input:child.stdout}).on('line',line=>{const row=JSON.parse(line),entry=pending.get(row.id);if(!entry)return;pending.delete(row.id);clearTimeout(entry.timer);row.ok?entry.resolve(row.result):entry.reject(Error(row.error));});
const request=(action,payload)=>new Promise((resolve,reject)=>{const id=++next,timer=setTimeout(()=>{pending.delete(id);reject(Error('Permission integration deadline'));},60000);pending.set(id,{resolve,reject,timer});child.stdin.write(JSON.stringify({id,action,payload})+'\n');});
const until=async check=>{const end=Date.now()+60000;while(Date.now()<end){const value=await check();if(value)return value;await delay(100);}throw Error('Permission observation deadline');};
const checks=[];
try{
  await request('start');const project=(await request('addProject',{path:projectPath})).find(row=>path.resolve(row.path)===projectPath);assert.ok(project);
  const config=await request('chatAddAgent',{name:'Synthetic permissions',agentType:'codex',cliType:'custom',customAcp:{command:path.join(runtime,'node.exe'),args:[path.join(desktop,'tests/fixtures/permission-acp.mjs'),fixture]}});
  const sessionId=randomUUID(),turnId=randomUUID();await request('chatSend',{sessionId,turnId,projectId:project.id,configId:config.id,text:'Synthetic permissions only'});
  const seen=new Set();
  for(let index=0;index<2;index++){
    const item=await until(async()=>{const page=await request('chatRead',{sessionId});return page.turns.flatMap(row=>row.items||[]).find(row=>row.permissionRequest&&!row.permissionRequest.outcome&&!seen.has(row.permissionRequest.requestId));});
    const permission=item.permissionRequest,scope=permission._meta.lodyPermissionScope;seen.add(permission.requestId);
    assert.equal(scope.requestId,permission.requestId);assert.notEqual(scope.requestId,'forged');assert.equal(scope.title,'CURRENT_'+index);assert.equal(scope.kind,index?'edit':'read');assert.equal(scope.toolName,index?'write_file':'read_file');assert.equal(scope.locations[0].path,path.join(projectPath,index?'next.json':'first.json'));
    assert.equal(item.title,'OLD_DISPLAY');assert.ok(!JSON.stringify(item).includes('SYNTHETIC_SECRET'));assert.ok(!JSON.stringify(item).includes('FORGED'));
    await request('chatPermission',{sessionId,requestId:permission.requestId,optionId:'allow'});
    checks.push('current permission '+index+' replaces evidence on the same tool, preserves old display and accepts its own response');
  }
  await until(async()=>{const page=await request('chatRead',{sessionId});return page.turns.some(row=>row.role==='assistant'&&row.finished&&row.items?.some(item=>item.text==='TWO_CURRENT_PERMISSIONS_ANSWERED'));});checks.push('both permission responses reach the actual ACP peer and finish the original turn');
  assert.equal(await readFile(sentinel,'utf8'),'PRESERVED');checks.push('the fixture does not edit project files or use model accounts');
}finally{
  try{await request('stop');}finally{child.stdin.end();assert.equal((await exited)[0],0);}
  const receipt=JSON.parse(await readFile(path.join(data,'last-shutdown.json'),'utf8'));assert.equal(receipt.confirmed,true);assert.equal(receipt.exitCode,0);
}
const folder=path.join(desktop,'runtime/state/permission-integration');await mkdir(folder,{recursive:true});await writeFile(path.join(folder,'report.json'),JSON.stringify({ok:true,syntheticOnly:true,fixture,checks,shutdownConfirmed:true,testedAt:new Date().toISOString()},null,2));console.log(JSON.stringify({ok:true,checks}));
