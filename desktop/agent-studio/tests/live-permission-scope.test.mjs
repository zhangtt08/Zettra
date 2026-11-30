import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,link} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {livePermissionScope} from './live-permission-scope.mjs';

const bound=scope=>({permissionRequest:{requestId:'current',_meta:{lodyPermissionScope:{version:1,requestId:'current',...scope}}}});

test('fresh private delegation acceptance opts into two named MCP tools only',async()=>{
  const policy={root:os.tmpdir(),files:[],delegation:true},name='mcp__agentstudio__session_create_many';
  for(const toolName of [name,'mcp__agentstudio__session_create_options'])assert.equal(await livePermissionScope(bound({kind:'other',toolName}),policy),'private-delegation-tool');
  for(const scope of [{toolName:name,kind:'execute'},{toolName:'mcp__agentstudio__session_chat_many'},{toolName:'mcp__foreign__session_create_many'},{title:name},{toolName:name,requestId:'previous'},{toolName:name,version:2}])assert.equal(await livePermissionScope(bound(scope),policy),undefined);
  assert.equal(await livePermissionScope(bound({toolName:name}),{...policy,delegation:false}),undefined);
});

test('live file approval requires an exact ordinary file in the current worktree',async()=>{
  const fixture=await mkdtemp(path.join(os.tmpdir(),'studio-live-scope-')),root=path.join(fixture,'worker'),outside=path.join(fixture,'outside.json');await mkdir(root);await writeFile(outside,'OUTSIDE');await writeFile(path.join(root,'seed.json'),'SEED');await link(outside,path.join(root,'linked.json'));
  const policy={root,files:['seed.json','new.json','linked.json']},item=file=>bound({kind:'edit',locations:[{path:file}]});
  assert.equal(await livePermissionScope(item(path.join(root,'seed.json')),policy),'workspace-file');
  assert.equal(await livePermissionScope(item(path.join(root,'new.json')),policy),'workspace-file');
  for(const file of [outside,path.join(root,'linked.json'),'seed.json',path.join(root,'sub/seed.json')])assert.equal(await livePermissionScope(item(file),policy),undefined);
  assert.equal(await livePermissionScope(bound({kind:'execute',locations:[{path:path.join(root,'seed.json')}]}),policy),undefined);
  const zcodeWrite=bound({toolName:'Write',locations:[{path:path.join(root,'new.json')}]});
  assert.equal(await livePermissionScope(zcodeWrite,policy),undefined);
  assert.equal(await livePermissionScope(zcodeWrite,{...policy,zcodeFiles:true,writeFiles:['new.json']}),'workspace-file');
  assert.equal(await livePermissionScope(zcodeWrite,{...policy,zcodeFiles:true,writeFiles:[]}),undefined);
  assert.equal(await livePermissionScope(bound({toolName:'Write',locations:[{path:outside}]}),{...policy,zcodeFiles:true}),undefined);
  assert.equal(await readFile(outside,'utf8'),'OUTSIDE');assert.equal(await readFile(path.join(root,'seed.json'),'utf8'),'SEED');
});

test('read-only history approval uses only current request evidence, never retained display fields',async()=>{
  const policy={root:os.tmpdir(),files:[],sessions:['upstream']};
  const valid={kind:'other',toolName:'mcp__agentstudio__session_history',historyRead:{sessionId:'upstream',limit:10}};
  assert.equal(await livePermissionScope(bound(valid),policy),'task-history');
  for(const scope of [
    {...valid,toolName:undefined,title:valid.toolName},
    {...valid,toolName:'mcp__foreign__session_history'},
    {...valid,kind:'execute'},
    {...valid,historyRead:{sessionId:'foreign',limit:10}},
    {...valid,historyRead:{sessionId:'upstream',limit:21}},
    {...valid,historyRead:{sessionId:'upstream',action:'delete'}},
    {...valid,historyRead:undefined},
    {...valid,version:2},
    {...valid,requestId:'old'},
  ])assert.equal(await livePermissionScope({...valid,...bound(scope)},policy),undefined);
  assert.equal(await livePermissionScope(valid,policy),undefined);
});
