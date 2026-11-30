// Synthetic permission requests only; never operate on files or invoke a model.
import {createInterface} from 'node:readline';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
const fixture=process.argv[2];
if(!fixture||!path.basename(fixture).startsWith('studio-permission-acp-'))throw Error('Invalid fixture');
const output=value=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',...value})+'\n'),pending=new Map();
let cwd;
createInterface({input:process.stdin}).on('line',line=>void(async()=>{
  const {id,method,params,result}=JSON.parse(line);
  if(!method){pending.get(id)?.(result);pending.delete(id);return;}
  if(id===undefined)return;
  if(method==='initialize')output({id,result:{protocolVersion:params.protocolVersion,agentCapabilities:{loadSession:false},agentInfo:{name:'synthetic-permission',version:'1'},authMethods:[]}});
  else if(method==='session/new'){cwd=params.cwd;if(path.resolve(cwd)!==path.join(fixture,'project'))throw Error('Foreign project');output({id,result:{sessionId:randomUUID()}});}
  else if(method==='session/prompt'){
    const options=[{optionId:'allow',kind:'allow_once',name:'Allow once'},{optionId:'deny',kind:'reject_once',name:'Deny'}];
    output({method:'session/update',params:{sessionId:params.sessionId,update:{sessionUpdate:'tool_call',toolCallId:'same',kind:'read',title:'OLD_DISPLAY',status:'pending',content:[{type:'content',content:{type:'text',text:'OLD_BODY'}}]}}});
    for(let index=0;index<2;index++){
      const answer=new Promise(resolve=>pending.set('permission-'+index,resolve));
      output({id:'permission-'+index,method:'session/request_permission',params:{sessionId:params.sessionId,options,
        _meta:{lodyPermissionScope:{version:1,requestId:'forged',title:'FORGED'}},
        toolCall:{toolCallId:'same',kind:index?'edit':'read',title:'CURRENT_'+index,_meta:{lody:{toolName:index?'write_file':'read_file'}},
          locations:[{path:path.join(cwd,index?'next.json':'first.json')}],rawInput:{token:'SYNTHETIC_SECRET'},content:[]}}});
      const result=await answer;if(result?.outcome?.optionId!=='allow')throw Error('Permission response identity mismatch');
    }
    output({method:'session/update',params:{sessionId:params.sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'TWO_CURRENT_PERMISSIONS_ANSWERED'}}}});
    output({id,result:{stopReason:'end_turn'}});
  }else output({id,result:{}});
})().catch(error=>{console.error(error);process.exit(1);}));
