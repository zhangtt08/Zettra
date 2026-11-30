// Synthetic peer confined to a freshly created verification project/worktree.
import { createInterface } from 'node:readline';
import { appendFile, writeFile, readFile, copyFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import path from 'node:path';
const [role, capture, option] = process.argv.slice(2);
if (!['chat-one','chat-two','a','b','c','d','review'].includes(role) || !path.basename(path.dirname(capture)).startsWith('studio-context-graph-')) throw Error('Invalid synthetic fixture');
const sessions = new Map(), output = (value) => process.stdout.write(JSON.stringify({ jsonrpc:'2.0', ...value }) + '\n');
createInterface({ input:process.stdin }).on('line', (line) => { void (async () => {
  const { id, method, params } = JSON.parse(line); if (id === undefined) return;
  if (method === 'initialize') output({ id, result:{ protocolVersion:params.protocolVersion, agentCapabilities:{ loadSession:false }, agentInfo:{ name:'synthetic-' + role, version:'1.0.0' }, authMethods:[] } });
  else if (method === 'session/new') { const sessionId=randomUUID(); sessions.set(sessionId,params.cwd); output({ id,result:{sessionId} }); }
  else if (method === 'session/prompt') {
    const cwd=sessions.get(params.sessionId), prompt=params.prompt.filter((item)=>item.type==='text').map((item)=>item.text).join('\n');
    if (!cwd.includes('studio-context-graph-')) throw Error('Foreign working directory');
    await appendFile(capture, JSON.stringify({role,cwd,prompt}) + '\n');
    if (role === 'b' || role === 'c') {
      const sibling = role === 'b' ? 'c' : 'b';
      const deadline = Date.now() + 30000;
      // Each sibling keeps its prompt active until both ACP processes have entered.
      while (!(await readFile(capture, 'utf8')).split('\n').some(line => line.startsWith('{"role":"' + sibling + '"'))) {
        if (Date.now() >= deadline) throw Error('Independent sibling did not start concurrently: ' + sibling);
        await delay(25);
      }
    }
    if (['b','c','d','review'].includes(role)) {
      const dependencies={ b:['a'],c:['a'],d:['a','b','c'],review:['a','b','c','d'] }[role];
      for (const dep of dependencies) { if (await readFile(path.join(cwd,dep+'.txt'),'utf8') !== 'FILE_'+dep) throw Error('Missing inherited file '+dep); }
      for (const dep of role==='d'?['b','c']:role==='review'?['a','b','c','d']:['a']) if (!prompt.includes('VISIBLE_'+dep)) throw Error('Missing upstream visible result '+dep);
    }
    if (!role.startsWith('chat-')) await writeFile(path.join(cwd,role+'.txt'),'FILE_'+role);
    if (option==='--large-files' && ['b','c'].includes(role)) await copyFile(path.join(path.dirname(capture),role+'.bin'),path.join(cwd,role+'.bin'));
    output({ method:'session/update',params:{sessionId:params.sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'VISIBLE_'+role}}} });
    output({ id,result:{stopReason:'end_turn'} });
  } else if (method==='session/cancel') output({id,result:{}});
  else output({id,error:{code:-32601,message:'Synthetic unsupported method'}});
})().catch((error)=>{console.error(error);process.exit(1);}); });
