// A smoke WebView drives the native host and kills only the process started by this fixture.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createHash,randomUUID} from 'node:crypto';
import {mkdir,mkdtemp,readFile,writeFile} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import net from 'node:net';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const [exe,parent,baseId='local.agentstudio.desktop.smoke']=process.argv.slice(2);
assert.ok([exe,parent].every(value=>value&&path.isAbsolute(value)), 'Usage: node tests/fault-appkill-native.mjs <smoke-exe> <isolated-fixture-root> [smoke-identifier]');
assert.match(baseId,/^local\.agentstudio\.desktop\.smoke(?:\.[a-z0-9-]+)*$/i);
const runtime=path.join(path.dirname(exe),'runtime');
const peer=fileURLToPath(new URL('./fixtures/fault-acp.mjs',import.meta.url));
const fixture=await mkdtemp(path.join(parent,'studio-fault-')), capture=path.join(fixture,'prompts.jsonl'), native=path.join(fixture,'native'), project=path.join(fixture,'project');
await Promise.all([mkdir(native),mkdir(project)]);
await writeFile(capture,'');
const port=18889, endpoint='http://127.0.0.1:'+port+'/json/list';
const appId=baseId+'.idle.backup.verification';
const sha=async file=>createHash('sha256').update(await readFile(file)).digest('hex');
const executableSha256=await sha(exe), assets=Object.fromEntries(await Promise.all(['bridge.mjs','cli/index.js','cli/agent-studio-client.js'].map(async name=>[name,await sha(path.join(runtime,name))])));
const report={ok:false,fixture,executableSha256,assets,checks:[]}; let phase="open";
const lines=async()=> (await readFile(capture,'utf8')).trim().split('\n').filter(Boolean).length;
const isLive=pid=>{try{process.kill(pid,0);return true;}catch(e){if(e.code==='ESRCH')return false;throw e;}};
const until=async(fn,ms=25000)=>{
 const until=Date.now()+ms;
 while(Date.now()<until){const value=await fn();if(value)return value;await delay(250);}
 throw Error('Owned native condition timed out');
};
const targets=async()=>{try{const res=await fetch(endpoint,{signal:AbortSignal.timeout(1500)});return res.ok?await res.json():null;}catch{return null;}};
const canBind=()=>new Promise(resolve=>{
 const server=net.createServer();
 server.once('error',()=>resolve(false));
 server.listen(port,'127.0.0.1',()=>server.close(()=>resolve(true)));
});
function cdp(socket){
 let serial=0;
 return (expression)=>new Promise((resolve,reject)=>{
  const id=++serial;
  const cleanup=()=>{
   socket.removeEventListener('message',onMessage);
   socket.removeEventListener('close',onClose);
   clearTimeout(timer);
  };
  const onClose=()=>{cleanup();reject(Error('Native WebView disconnected'));};
  const onMessage=({data})=>{
   const result=JSON.parse(data);if(result.id!==id)return;
   cleanup();
   if(result.error||result.result.exceptionDetails){reject(Error(result.error?.message||result.result.exceptionDetails?.exception?.description||result.result.exceptionDetails?.exception?.value||result.result.exceptionDetails?.text||'Native WebView evaluation failed'));return;}
   resolve(result.result.result.value);
  };
  const timer=setTimeout(()=>{cleanup();reject(Error('Native IPC deadline'));},90000);
  socket.addEventListener('message',onMessage);
  socket.addEventListener('close',onClose);
  socket.send(JSON.stringify({id,method:'Runtime.evaluate',params:{expression,awaitPromise:true,returnByValue:true}}));
 });
}
async function owner(){
 await until(canBind,35000);
 const child=spawn(exe,['--verification-stdio','--idle-verification','--backup-verification'],{cwd:path.dirname(exe),env:{...process.env,AGENT_STUDIO_SMOKE_PHASE:'inspect',AGENT_STUDIO_SMOKE_REPORT:path.join(fixture,'host-exit-'+randomUUID()+'.json'),AGENT_STUDIO_NATIVE_HOME:native},windowsHide:true,stdio:['ignore','ignore','ignore']});
 const exited=once(child,'exit');
 let socket;
 try{
  const page=await until(async()=>{assert.equal(child.exitCode,null);return (await targets())?.find(row=>row.type==='page'&&row.url.startsWith('http://tauri.localhost/'));});
  socket=new WebSocket(page.webSocketDebuggerUrl);await once(socket,'open');
  const evaluate=cdp(socket);
  await until(()=>evaluate('Boolean(window.__TAURI__?.core)'));
  const invoke=(command,args)=>evaluate("window.__TAURI__.core.invoke("+JSON.stringify(command)+","+JSON.stringify(args??{})+")");
  const probe=await invoke('smoke_probe');
  assert.equal(probe[6],appId);assert.equal(probe[7],child.pid);
  return {child,exited,invoke,request:(action,payload)=>invoke('runtime_request',{action,payload}),async close(hard=false){
    if(hard){if(child.exitCode===null)child.kill();}
    else if(child.exitCode===null)await invoke('desktop_action',{action:'exit'}).catch(()=>{});
    socket.close();
    if(await Promise.race([exited.then(()=>false),delay(12000,true)])&&child.exitCode===null){child.kill();await exited;throw Error('Native owner did not exit normally');}
  }};
 }catch(error){report.debugTargets=(await targets()??[]).map(({url,type})=>({url,type}));socket?.close();if(child.exitCode===null)child.kill();await exited;throw error;}
}
const [sessionId,turnId]=[randomUUID(),randomUUID()];
let first,second;
try{
 first=await owner();phase='start';await first.request('start');phase='addProject';
 const registered=await first.request('addProject',{path:project});
 const {id:projectId}=registered.find(row=>path.basename(row.path)==='project');
 const {id:configId}=await first.request('chatAddAgent',{name:'Native crash ACP '+path.basename(fixture),agentType:'codex',cliType:'custom',customAcp:{command:path.join(runtime,'node.exe'),args:[peer,capture]}});
 phase='send';
 const input={sessionId,turnId,configId,projectId,model:'native/synthetic',text:'FAULT_HANG test only'};
 await first.request('chatSend',input);
 await until(async()=>await lines()===1);
 const images=await first.invoke('smoke_job_process_images');
 const pids=images.map(row=>Number(row.split(':',1)[0])).filter(Number.isInteger);
 assert.ok(pids.length>=2);
 await first.close(true);first=undefined;
 await until(()=>pids.every(pid=>!isLive(pid)));
 report.checks.push('killing the isolated native host ended its verified Windows job process tree');
 phase='reopen';second=await owner();await second.request('start');phase='recovery';
 const begin=Date.now();
 await until(async()=>{
  const page=await second.request('chatRead',{sessionId});
  const user=page.turns.find(row=>row.id===turnId);
  return ['failed','canceled','delivery_unknown'].includes(user?.status)||page.turns.flatMap(row=>row.items||[]).some(row=>row.type==='system_notice'&&row.name==='chat_failed');
 },365000);
 report.recoveryMs=Date.now()-begin;
 assert.equal((await second.request('chatSend',input)).alreadyAccepted,true);
 assert.equal(await lines(),1);
 report.checks.push('reopening after native host termination preserved accepted input identity and made no duplicate request');
 const fresh={...input,turnId:randomUUID(),text:'Normal new input after owned process exit'};
 await second.request('chatSend',fresh);
 const handled=await until(async()=>{
  const page=await second.request('chatRead',{sessionId});
  const status=page.turns.find(row=>row.id===fresh.turnId)?.status;
  if(status==='failed'){report.freshStatus=status;throw Error('fresh input was rejected before completion after the owned job tree exited');}
  return status==='handled'&&page.turns.some(row=>row.userTurnId===fresh.turnId&&row.role==='assistant'&&row.finished);
 },45000);
 assert.ok(handled);assert.equal(await lines(),2);
 report.checks.push('a fresh input in the recovered conversation completed exactly once');
 report.ok=true;
}catch(error){report.error=error.message;report.phase=phase;process.exitCode=1;}
finally{
 if(first)await first.close().catch(()=>{});
 if(second)await second.close().catch(()=>{});
 await writeFile(path.join(fixture,'native-appkill.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report));
}

