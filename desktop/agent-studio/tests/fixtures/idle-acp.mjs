// Synthetic ACP work stays inside this run's private verification fixture.
import { createInterface } from 'node:readline';
import { watch } from 'node:fs';
import { appendFile, access } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
const [capture] = process.argv.slice(2), root = path.dirname(capture);
if (!path.basename(root).startsWith('studio-idle-')) throw Error('Foreign fixture');
const sessions = new Set(), permissions = new Map();
const output = (value) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...value }) + '\n');
const update = (sessionId, value) => output({ method:'session/update', params:{ sessionId, update:value } });
createInterface({ input:process.stdin }).on('close', () => process.exit(0)).on('line', (line) => { void (async () => {
  const {id, method, params, result} = JSON.parse(line);
  if (!method) { permissions.get(id)?.(result); permissions.delete(id); return; }
  if (id === undefined) return;
  if (method === 'initialize') output({id,result:{protocolVersion:params.protocolVersion,agentCapabilities:{loadSession:false,_meta:{lody:{sessionActivity:{version:1}}}},agentInfo:{name:'synthetic-idle',version:'1.0.0'},authMethods:[]}});
  else if (method === 'session/new') {
    if (!path.resolve(params.cwd).startsWith(root + path.sep)) throw Error('Foreign cwd');
    const sessionId=randomUUID(); sessions.add(sessionId);
    output({id,result:{sessionId,models:{currentModelId:'native/synthetic',availableModels:[{modelId:'native/synthetic',name:'Synthetic'},{modelId:'magpie\\synthetic/model',name:'Synthetic gateway'}]}}});
  } else if (method === 'session/set_model') output({id,result:{}});
  else if (method === 'session/prompt') {
    if (!sessions.has(params.sessionId)) throw Error('Foreign session');
    const prompt=params.prompt.filter((item)=>item.type==='text').map((item)=>item.text).join('\n');
    await appendFile(capture,JSON.stringify({sessionId:params.sessionId,prompt,pid:process.pid})+'\n');
    if (prompt.includes('IDLE_HOLD')) { while (true) { try { await access(path.join(root,'release')); break; } catch { await delay(50); } } }
    if (prompt.includes('GC_ACTIVE_SECOND')) { while (true) { try { await access(path.join(root,'release-gc')); break; } catch { await delay(50); } } }
    if (prompt.includes('IDLE_PERMISSION')) {
      const toolCall={toolCallId:randomUUID(),title:'Synthetic permission',kind:'read',status:'pending'};
      update(params.sessionId,{sessionUpdate:'tool_call',...toolCall});
      const requestId='permission-'+randomUUID(), permission=new Promise((resolve)=>permissions.set(requestId,resolve));
      output({id:requestId,method:'session/request_permission',params:{sessionId:params.sessionId,toolCall,options:[{optionId:'allow_once',kind:'allow_once',name:'Allow'}]}});
      await permission;
      update(params.sessionId,{sessionUpdate:'tool_call_update',toolCallId:toolCall.toolCallId,status:'completed'});
    }
    if (prompt.includes('IDLE_ACTIVE_GOAL') || prompt.includes('IDLE_CLEAR_GOAL')) update(params.sessionId,{sessionUpdate:'session_info_update',_meta:{lody:{goal:prompt.includes('IDLE_CLEAR_GOAL')?null:{objective:'Synthetic unfinished objective',status:'active'}}}});
    if (['IDLE_NATIVE_BACKGROUND','IDLE_NATIVE_RUNNING','IDLE_CLEAR_BACKGROUND'].some((marker)=>prompt.includes(marker))) output({method:'_lody/session/activity_update',params:{version:1,sessionId:params.sessionId,state:prompt.includes('IDLE_NATIVE_RUNNING')?'running':'idle',backgroundTaskCount:prompt.includes('IDLE_NATIVE_BACKGROUND')?1:0}});
    if (prompt.includes('IDLE_NATIVE_BACKGROUND')) {
      const watcher=watch(root,(_event,file)=>{if(String(file)==='clear-native'){watcher.close();output({method:'_lody/session/activity_update',params:{version:1,sessionId:params.sessionId,state:'idle',backgroundTaskCount:0}});}});
    }
    update(params.sessionId,{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'IDLE_OK'}});
    output({id,result:{stopReason:'end_turn'}});
  } else if (method === 'session/cancel') output({id,result:{}});
  else output({id,error:{code:-32601,message:'Unsupported synthetic method'}});
})().catch((error)=>{console.error(error);process.exit(1);}); });
