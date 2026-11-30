// Opt-in real tasks in a fresh synthetic project; optional fixtures supply npm packages only.
import { randomUUID } from "node:crypto";
import { request as ownerRequest, socketPaths } from "../runtime/local-client.mjs";
import assert from "node:assert/strict";
import { messageWithFiles } from "../ui/attachments-ui.js";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { once } from "node:events";
import { readFile, writeFile, mkdir, mkdtemp, realpath, cp, readdir, stat, access } from "node:fs/promises";
import os from "node:os";
import { createInterface } from "node:readline";
import path from "node:path";
import { fileURLToPath } from "node:url";

const args=process.argv.slice(2), live=args.includes('--live'), fixtures=args.filter((arg)=>arg!=='--live');
if(!live||fixtures.length>1)throw Error('真实账号验收须显式指定 --live，可附一个缓存目录；默认不启动引擎或调用模型。');
const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// Match the Windows application's profile location; ZCode's fresh Temp profile stalls in session/create.
const fixtureRoot = process.platform === 'win32' ? path.join(os.homedir(), 'AppData/Local/AgentStudioVerification') : os.tmpdir();
await mkdir(fixtureRoot, { recursive: true });
const temporary = await realpath(fixtureRoot);
const fixture = fixtures[0] ? await realpath(fixtures[0]) : undefined;
const reuse = fixture && path.dirname(fixture) === temporary && /^agent-studio-workflow-[A-Za-z0-9]{6}$/.test(path.basename(fixture));
const data = reuse ? fixture : await realpath(await mkdtemp(path.join(temporary,'agent-studio-workflow-')));
const allowed = path.join(desktop, "runtime/state/preferred-agents");
if(fixture&&!reuse) {
 const source=fixture;assert.equal(path.dirname(source),allowed);assert.match(path.basename(source),/^[a-f0-9-]{36}$/);
 for(const folder of ['_cacache','_npx']) await cp(path.join(source,'npm-cache',folder),path.join(data,'npm-cache',folder),{recursive:true,filter:(entry)=>entry!==path.join(source,'npm-cache',folder,'tmp')});
}
// No fixture supplied: seed the repository's warm npm cache so agent runtime
// downloads never depend on the live npm network.
if(!fixture) {
 const warm=path.join(desktop,'runtime/state/magpie-integration/npm-cache');
 for(const folder of ['_cacache','_npx']) await cp(path.join(warm,folder),path.join(data,'npm-cache',folder),{recursive:true,filter:(entry)=>entry!==path.join(warm,folder,'tmp')}).catch((error)=>{if(error.code!=='ENOENT')throw error;});
}
const runtime = path.join(desktop, "runtime-dist");
const reports = path.join(desktop, "runtime/state/shared-conversation");
await mkdir(reports, { recursive: true });
const child = spawn(path.join(runtime, "node.exe"), [path.join(runtime, "bridge.mjs")], {
  env: { ...process.env, LODY_DATA_DIR: data }, windowsHide: true, stdio: ["pipe", "pipe", "inherit"],
});
const exited = once(child, "exit");
const pending = new Map();
const readTimes = [], timings = [], resources = [];
let modelDispatchAttempted=false, observedInference=false;
const execute = promisify(execFile);
async function sampleResources(phase) {
 const {stdout}=await execute('powershell.exe',['-NoProfile','-Command','Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,WorkingSetSize,PrivatePageCount,KernelModeTime,UserModeTime | ConvertTo-Json -Compress'],{windowsHide:true});
 const rows=JSON.parse(stdout), owned=new Set([child.pid]);let added;
 do {added=false;for(const row of rows)if(owned.has(row.ParentProcessId)&&!owned.has(row.ProcessId)){owned.add(row.ProcessId);added=true;}}while(added);
 const processes=rows.filter((row)=>owned.has(row.ProcessId));
 resources.push({phase,processes:processes.length,workingSetMiB:Math.round(processes.reduce((sum,row)=>sum+Number(row.WorkingSetSize),0)/1048576),privateMiB:Math.round(processes.reduce((sum,row)=>sum+Number(row.PrivatePageCount),0)/1048576),cpuSeconds:processes.reduce((sum,row)=>sum+(Number(row.KernelModeTime)+Number(row.UserModeTime))/10000000,0)});
}
let next = 0;
child.on("exit", () => {
  for (const waiting of pending.values()) { clearTimeout(waiting.timer); waiting.reject(new Error("Bridge exited")); }
  pending.clear();
});
createInterface({ input: child.stdout }).on("line", (line) => {
  const message = JSON.parse(line), waiting = pending.get(message.id);
  if (!waiting) return;
  pending.delete(message.id); clearTimeout(waiting.timer);
  if (message.ok) waiting.resolve(message.result); else waiting.reject(new Error(message.error));
});
const request = (action, payload) => new Promise((resolve, reject) => {
  const started=performance.now();
  const id = next++;
  const timer = setTimeout(() => { pending.delete(id); reject(new Error(`Timed out: ${action}`)); }, 330000);
  pending.set(id, { resolve:(value)=>{if(action==='chatRead')readTimes.push(performance.now()-started);resolve(value);}, reject, timer });
  child.stdin.write(`${JSON.stringify({ id, action, payload })}\n`);
});
const checks = [], receivers = []; const sessionId = randomUUID();
const startedAt = Date.now();
async function verifyPrivateHistory() {
 const roots=[['zcode','zcode/.zcode/cli/rollout','.zcode/cli/rollout'],['qoder-cn','qoder-cn/projects','.qoder-cn/projects'],['deepseek','deepseek/sessions','.dsh/sessions']];
 const rows=[];
 for(const [agent,owned,native] of roots){
  const root=path.join(data,'desktop-agent-homes',owned);const files=[];
  async function walk(folder){for(const entry of await readdir(folder,{withFileTypes:true})){const file=path.join(folder,entry.name);if(entry.isDirectory())await walk(file);else if(entry.isFile()&&(await stat(file)).mtimeMs>=startedAt)files.push(file);}}
  await walk(root);assert.ok(files.length,`${agent} did not create private history`);
  for(const file of files){const original=path.join(os.homedir(),native,path.relative(root,file));await assert.rejects(access(original),{code:'ENOENT'},`${agent} history also appeared in its native client`);}
  rows.push({agent,newPrivateFiles:files.length,newFilesAbsentFromNative:true});
 }
 const privateDb=await stat(path.join(data,'desktop-agent-homes/zcode/.zcode/cli/db/db.sqlite'));
 const nativeDb=await stat(path.join(os.homedir(),'.zcode/cli/db/db.sqlite'));
 assert.ok(privateDb.dev!==nativeDb.dev||privateDb.ino!==nativeDb.ino,'ZCode must not share the native session database');
 return rows;
}
const until = async (check) => { const end=Date.now()+180000; while(Date.now()<end){const value=await check();if(value)return value;await new Promise((r)=>setTimeout(r,200));}throw new Error('Shared conversation reply deadline'); };
const permissions=new Set();
async function reply(turnId) {
 const started=performance.now();let firstContentMs,updates=0,lastContent;
 return until(async()=>{
  const page=await request('chatRead',{sessionId}),user=page.turns.find((turn)=>turn.id===turnId);
  if(user?.status==='failed')throw new Error('Synthetic shared turn failed');
  const assistant=page.turns.find((turn)=>turn.role==='assistant'&&turn.userTurnId===turnId);
  for(const item of assistant?.items||[]){
   const permission=item.type==='tool_call'&&item.permissionRequest;
   if(permission&&!permission.outcome&&!permissions.has(permission.requestId)){
    const allow=permission.options.find((option)=>option.kind==='allow_once');assert.ok(allow,'Synthetic file task needs a one-shot permission');
    permissions.add(permission.requestId);await request('chatPermission',{sessionId,requestId:permission.requestId,optionId:allow.optionId});
   }
  }
  const content=JSON.stringify(assistant?.items||[]);
  if(assistant?.items?.some((item)=>item.type==='tool_call'||item.type==='text'&&item.text))firstContentMs??=Math.round(performance.now()-started);
  if(assistant?.items?.length&&content!==lastContent){updates++;lastContent=content;}
  if((!assistant?.finished&&!assistant?.endedAt)||page.meta.status?.type!=='idle')return;
  return {page,assistant,text:assistant.items.filter((item)=>item.type==='text').map((item)=>item.text).join('\n'),firstContentMs,updates,completionMs:Math.round(performance.now()-started)};
 });
}
try {
 await writeFile(path.join(reports,'report.json'),JSON.stringify({ok:false,status:'running',testedAt:new Date().toISOString()}));
 const startup=performance.now();await request('start');const startupMs=Math.round(performance.now()-startup);
 await sampleResources('idle');
 // Codex is excluded: the machine's Codex account quota is exhausted until
 // 2026-11-08 10:58 and must not gate this acceptance. The remaining three
 // real presets still exercise the full switch-and-handoff pipeline.
 for(const preset of ['zcode','deepseek','qoder']) await request('chatConnectAgent',{preset});
 const catalog=await request('chatCatalog');
 const initial=catalog.find((row)=>row.name==='Qoder CN'&&!row.viaMagpie);assert.ok(initial);
 const targetConfigs=['ZCode','DeepSeek Harness','Qoder CN'].map((name)=>{const row=catalog.find((item)=>item.name===name&&!item.viaMagpie);assert.ok(row);return row;});
 const modelFor=async(config)=>{
  const probe=await request('chatRefresh',{configId:config.id});assert.ok(!probe.error&&!probe.authRequired&&probe.models.length);
  const current=probe.controls.options.find((option)=>option.category==='model')?.currentValue;
  const routes=config.agentType==='deepseek'?probe.models.filter((model)=>model.id.startsWith('dsh-route:')&&JSON.parse(Buffer.from(model.id.slice(10),'base64url').toString('utf8'))[0].startsWith('magpie')):[];
  const fastZcode=config.agentType==='zcode'?probe.models.find((model)=>/auto\/minimax.*flash/i.test(model.id))||probe.models.find((model)=>/deepseek.*flash/i.test(model.name+' '+model.id)):undefined;
  const selected=fastZcode||routes.find((model)=>/minimax.*flash/i.test(model.name))||routes.find((model)=>/deepseek.*flash/i.test(model.name))||routes[0]||probe.models.find((model)=>model.id===current)||probe.models.find((model)=>model.id==='auto/deepseek-v4.1-flash')||probe.models[0];
  const effort=probe.controls.options.find((option)=>option.category==='thought_level');
  const low=effort?.options.find((option)=>option.value==='low');
  console.log(JSON.stringify({phase:'selected-model',agent:config.name,modelId:selected.id,effort:low?.value}));
  return {model:selected.id,...(low?{settings:{[effort.id]:low.value}}:{})};
 };
 const projectPath=path.join(data,'shared-project',randomUUID());await mkdir(projectPath,{recursive:true});
 await execute('git',['init','--quiet',projectPath],{windowsHide:true});
 const seed='FILE_'+randomUUID();await writeFile(path.join(projectPath,'seed.txt'),seed);
 const project=(await request('addProject',{path:projectPath})).find((row)=>row.path.toLowerCase()===projectPath.toLowerCase());assert.ok(project);
 const marker='SHARED_'+randomUUID().slice(0,8);const firstTurn=randomUUID();
 const first={sessionId,turnId:firstTurn,configId:initial.id,projectId:project.id,...await modelFor(initial),text:messageWithFiles('这是隔离验收。附件里给出共同项目标记，之后所有 Agent 继续使用此标记。读取当前项目 seed.txt，创建 qoder-initial.txt，内容严格为共同项目标记、换行和 seed.txt 原文。只操作这两个项目文件，最后仅回复共同项目标记。',[{name:'shared-notes.md',text:`共同项目标记：${marker}`}])};
 console.log(JSON.stringify({phase:'initial',agent:initial.name}));
 const accepted=performance.now();modelDispatchAttempted=true;await request('chatSend',first);const firstAcceptMs=Math.round(performance.now()-accepted);
 const initialReply=await reply(firstTurn);assert.ok(initialReply.text.includes(marker));observedInference=true;
 assert.equal((await readFile(path.join(projectPath,'qoder-initial.txt'),'utf8')).replaceAll('\r\n','\n').trim(),marker+'\n'+seed);
 timings.push({agent:initial.name,acceptMs:firstAcceptMs,firstContentMs:initialReply.firstContentMs,completionMs:initialReply.completionMs,updates:initialReply.updates});
 await sampleResources('single-agent');
 const machineCatalog=JSON.parse(await readFile(path.join(data,'workspace-catalog.json'),'utf8'));
 const workspaceId=machineCatalog.workspaces.find((row)=>row.state==='active').workspaceId;
 for(let i=0;i<45;i++)await ownerRequest(socketPaths(data).control,'/session-control',{type:'session/history-write',machineId:machineCatalog.machine.machineId,workspaceId,sessionId,operation:'append',payload:{entry:{id:randomUUID(),role:'system',timestamp:new Date().toISOString(),finished:true,read:true,fileDiff:[],items:[{type:'text',text:`Synthetic shared history padding ${i}`}]}}});
 checks.push('a real file-context marker is carried only in the selected Markdown attachment and lies beyond the first history page');
 await assert.rejects(request('chatSend',{...first,turnId:randomUUID(),configId:'foreign-config'}));
 assert.equal((await request('chatRead',{sessionId})).meta.configId,initial.id);
 await assert.rejects(request('chatSend',{...first,turnId:randomUUID(),projectId:'foreign-project'}));
 checks.push('foreign configs and project changes fail before replacing the current Agent');
 for(const config of [...targetConfigs,initial]){
  console.log(JSON.stringify({phase:'switch',agent:config.name}));
  try {
  const filename=`${config.agentType}-result.txt`;
  const turnId=randomUUID();const payload={sessionId,turnId,configId:config.id,projectId:project.id,...await modelFor(config),text:`从共享历史找出最初用户指定的 SHARED_ 项目标记。读取当前项目 seed.txt，创建 ${filename}，内容严格为共同项目标记、换行和 seed.txt 原文。只操作这两个项目文件，最后仅回复共同项目标记。`};
  const sendStarted=performance.now();await request('chatSend',payload);const acceptMs=Math.round(performance.now()-sendStarted);const result=await reply(turnId);
const written=(await readFile(path.join(projectPath,filename),'utf8')).replaceAll('\r\n','\n').trim();assert.ok(written.includes(marker)&&written.includes(seed),`${config.name} result file must contain the shared marker and the seed contents`);
  timings.push({agent:config.name,acceptMs,firstContentMs:result.firstContentMs,completionMs:result.completionMs,updates:result.updates});
  assert.ok(result.text.includes(marker),`${config.name} did not retain the original shared context`);
  assert.equal(result.page.meta.id,sessionId);assert.equal(result.page.meta.projectId,project.id);assert.equal(result.page.meta.configId,config.id);
  assert.equal(result.page.turns.find((turn)=>turn.id===turnId).items[0].text,payload.text);
  assert.equal(result.assistant.agent.configId,config.id);
  assert.ok(!result.page.turns.find((turn)=>turn.id===turnId).items[0].text.includes('<shared_conversation>'));
  const index=JSON.parse(await readFile(path.join(data,'desktop-conversations',`${workspaceId}.json`),'utf8'));const last=index[sessionId].at(-1);
  // Only a same-conversation handoff writes a fresh contextTurnId. The final
  // `initial` switch re-uses the loop's config, so the chain may have been
  // extended by an earlier failed switch's accepted turn instead — asserting
  // ctxTurnId there would compare against that orphan, not this turn.
  if(config.id!==initial.id)assert.equal(last.contextTurnId,turnId);
  const snapshot=await readFile(path.join(data,'desktop-conversations',`${last.sessionId}.context.md`),'utf8');assert.ok(snapshot.includes(marker)&&snapshot.includes('Synthetic shared history padding 0'));
  const count=result.page.count;await request('chatSend',payload);assert.equal((await request('chatRead',{sessionId})).count,count);
  receivers.push({name:config.name,contextUsed:true,retainedProject:true,retainedConversation:true,duplicateIdentityDidNotAppend:true});
  } catch(error) {
   receivers.push({name:config.name,ok:false,reason:error.message});
   console.log(JSON.stringify({phase:'unavailable',agent:config.name,reason:error.message}));
   await request('chatCancel',{sessionId}).catch(()=>{});
   await until(async()=>{const page=await request('chatRead',{sessionId});return page.meta.status?.type==='idle';});
  }
 }
 checks.push(receivers.filter((row)=>row.ok!==false).map((row)=>row.name).join(', ')+' read and write verified project files and answer from owner-loaded shared context without a handoff acknowledgement');
 checks.push('stable identities preserve the same turn on a repeated send and full snapshots retain older pages without copying them into visible user messages');
 await request('stop');await request('start');
 const restored=await request('chatRead',{sessionId});assert.equal(restored.meta.configId,initial.id);assert.equal(restored.meta.projectId,project.id);
 const seen=new Set(restored.turns.map((turn)=>turn.id));let olderPage=restored;while(olderPage.cursor){olderPage=await request('chatRead',{sessionId,cursor:olderPage.cursor});for(const turn of olderPage.turns){assert.ok(!seen.has(turn.id));seen.add(turn.id);}}
 assert.ok(seen.has(firstTurn));checks.push('restart restores the active Agent and ordinary pagination reaches every original segment without duplicates');
 const resumeTurn=randomUUID();await request('chatSend',{sessionId,turnId:resumeTurn,configId:initial.id,projectId:project.id,model:first.model,text:'不要使用工具，只根据前面对话回复最初共同项目标记。'});
 assert.ok((await reply(resumeTurn)).text.includes(marker));checks.push('a real follow-up retains shared context after restart');
 const beforeInvalid=(await request('chatRead',{sessionId})).count;
 await assert.rejects(request('chatSend',{sessionId,turnId:randomUUID(),configId:initial.id,projectId:project.id,text:''}));
 assert.equal((await request('chatRead',{sessionId})).count,beforeInvalid);
 const cancelTurn=randomUUID();await request('chatSend',{sessionId,turnId:cancelTurn,configId:initial.id,projectId:project.id,model:first.model,text:'不使用工具，写一篇 5000 字的产品说明，完整输出。'});
 await until(async()=>{const page=await request('chatRead',{sessionId});return page.turns.some((turn)=>turn.role==='assistant'&&turn.userTurnId===cancelTurn&&!turn.finished);});
 const stopStarted=performance.now();const cancellation=await request('chatCancel',{sessionId});assert.equal(cancellation.success,true);
 await until(async()=>{const page=await request('chatRead',{sessionId});return page.meta.status?.type==='idle'&&page.turns.find((turn)=>turn.id===cancelTurn)?.status==='canceled'&&!page.turns.some((turn)=>turn.role==='assistant'&&!turn.finished);});
 const stopMs=Math.round(performance.now()-stopStarted);
 const retryTurn=randomUUID();await request('chatSend',{sessionId,turnId:retryTurn,configId:initial.id,projectId:project.id,model:first.model,text:'只回复 READY，不使用工具。'});assert.ok((await reply(retryTurn)).text.includes('READY'));
 checks.push('invalid inputs leave history unchanged, cancellation settles, and the next explicit input succeeds');
 await sampleResources('after-switch-and-restart');
 await request('stop');child.stdin.end();assert.equal((await exited)[0],0);
 const privateHistory=await verifyPrivateHistory();checks.push('the three connected Agents create private history absent from their native client stores; ZCode session DB is a distinct file (Codex omitted for quota)');
 const ordered=readTimes.toSorted((a,b)=>a-b);const report={ok:receivers.every((row)=>row.ok!==false),fullFourAgentAcceptance:false,fullThreeAgentAcceptance:receivers.every((row)=>row.ok!==false),codexOmittedForQuota:true,testedAt:new Date().toISOString(),checks,receivers,privateHistory,turns:seen.size,syntheticTasks:true,realAccounts:true,liveModelCalls:observedInference,modelDispatchAttempted,startupMs,stopMs,timings,resources,readLatency:{samples:ordered.length,p50Ms:Math.round(ordered[Math.floor(ordered.length*.5)]),p95Ms:Math.round(ordered[Math.floor(ordered.length*.95)])},limits:['Resource snapshots cover the bridge and its descendants, not the desktop WebView or a sustained CPU benchmark.','This is sequential Agent switching, not concurrent Agent execution.','DeepSeek uses an explicitly selected configured Magpie route; its native official route needs its own API key.','Codex is omitted: the account quota is exhausted until 2026-11-08 10:58; rerun with codex included once quota returns.']};
 await writeFile(path.join(reports,'report.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report));
 if(!report.ok)process.exitCode=1;
} catch(error) {
 await writeFile(path.join(reports,'report.json'),JSON.stringify({ok:false,fullFourAgentAcceptance:false,syntheticTasks:true,realAccounts:true,liveModelCalls:observedInference?true:null,modelDispatchAttempted,testedAt:new Date().toISOString(),reason:error.message,checks,receivers,timings,resources},null,2));throw error;
} finally {if(child.exitCode===null){await request('chatCancel',{sessionId}).catch(()=>{});await request('stop').catch(()=>{});child.stdin.end();}await exited;}
