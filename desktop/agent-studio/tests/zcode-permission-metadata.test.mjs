import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,writeFile,mkdtemp,realpath,rm} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import path from 'node:path';
import os from 'node:os';
import {zcodePermissionMetadata} from '../scripts/zcode-permission-metadata.mjs';

test('the pinned ZCode adapter publishes canonical identity without changing inputs or one-shot options',async()=>{
  const sourceFile=new URL('../runtime/node_modules/zcode-acp-server/dist/interaction/adapter.js',import.meta.url),source=await readFile(sourceFile,'utf8'),patched=zcodePermissionMetadata(source,'0.76.2');
  const parent=await realpath(os.tmpdir()),fixture=await realpath(await mkdtemp(path.join(parent,'studio-zcode-metadata-'))),file=path.join(fixture,'adapter.mjs');
  const previous=Object.fromEntries(['HOME','USERPROFILE','ZCODE_HOME','ZCODE_ACP_LANG'].map(name=>[name,process.env[name]]));
  try{
    process.env.HOME=fixture;process.env.USERPROFILE=fixture;process.env.ZCODE_HOME=fixture;process.env.ZCODE_ACP_LANG='en';
    const i18n=new URL('../runtime/node_modules/zcode-acp-server/dist/i18n.js',import.meta.url);
    await writeFile(file,patched.replace('from "../i18n.js";','from '+JSON.stringify(i18n.href)+';'),{flag:'wx'});
    const before=await import(sourceFile.href),after=await import(pathToFileURL(file).href);
    const params={toolCallId:'synthetic-call',toolName:'mcp__agentstudio__session_history',input:{sessionId:'upstream',limit:10},options:[{optionId:'allow_once',kind:'allow_once',name:'Allow once'},{optionId:'deny',kind:'reject_once',name:'Reject'}]};
    const original=before.zcodePermissionToAcp(params,'synthetic-session'),result=after.zcodePermissionToAcp(params,'synthetic-session');
    assert.deepEqual(result.toolCall._meta,{lody:{toolName:params.toolName}});
    const { _meta,...unchanged }=result.toolCall;assert.deepEqual(unchanged,original.toolCall);assert.deepEqual(result.options,original.options);
    assert.equal(after.zcodePermissionToAcp({...params,toolName:''},'synthetic-session').toolCall._meta,undefined);
    assert.equal(after.zcodePermissionToAcp({...params,toolName:'x'.repeat(201)},'synthetic-session').toolCall._meta,undefined);
    assert.equal(await readFile(sourceFile,'utf8'),source);
  }finally{
    for(const [name,value]of Object.entries(previous)){if(value===undefined)delete process.env[name];else process.env[name]=value;}
    assert.equal(path.dirname(await realpath(fixture)),parent);assert.ok(path.basename(fixture).startsWith('studio-zcode-metadata-'));await rm(fixture,{recursive:true,force:true});
  }
});

test('unknown adapter versions or bytes fail instead of applying a guessed patch',async()=>{
  const source=await readFile(new URL('../runtime/node_modules/zcode-acp-server/dist/interaction/adapter.js',import.meta.url),'utf8');
  assert.throws(()=>zcodePermissionMetadata(source,'0.76.3'),/Unsupported/);
  assert.throws(()=>zcodePermissionMetadata(source+'\n','0.76.2'),/Unsupported/);
});
