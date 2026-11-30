// Exercise only an authenticated fixture stage, never activate it.
import assert from 'node:assert/strict';
import {realpath,appendFile,access,readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
const data=await realpath(process.env.LODY_DATA_DIR),stage=path.dirname(path.dirname(data));
assert.equal(path.basename(data),'data');assert.equal(path.basename(path.dirname(data)),'payload');assert.match(path.basename(stage),/^agent-studio-archive-/);assert.match(path.basename(path.dirname(stage)),/^studio-parallel-acp-/);
const mode=process.argv[2],expected={machine:/未登记机器/,main:/主文件缺失/,owner:/workspace is unknown/,catalog:/项目目录缺失/,'fork-owner':/fork marker ownership/,'fork-corrupt':/JSON/,'review-record':/恢复输入记录已变化/,'review-body':/恢复输入记录已变化/}[mode];assert.ok(expected);
const {prepareAgentStudioRestoredSessions}=await import(new URL('../../runtime-dist/cli/agent-studio-client.js',import.meta.url));
if(mode==='review-record'||mode==='review-body'){
  const {prepareRestoredDesktopWorkflows}=await import(new URL('../../runtime-dist/restored-workflows.mjs',import.meta.url));
  let records;
  await assert.rejects(prepareAgentStudioRestoredSessions(async(saved,context)=>{
    records=saved;assert.ok(context.sessions.length);
    const workflows=await prepareRestoredDesktopWorkflows({dataDir:data,records:saved,context});
    if(mode==='review-body'){
      let changed=false;
      for(const session of context.sessions){const file=path.join(saved,session.sessionId+'.json'),record=JSON.parse(await readFile(file,'utf8'));if(!record.pendingInputs?.length)continue;assert.equal(typeof record.pendingInputs[0].inputConfig.prompt,'string');record.pendingInputs[0].inputConfig.prompt+='SYNTHETIC_LATE_BODY_CHANGE';await writeFile(file,JSON.stringify(record));changed=true;break;}
      assert.equal(changed,true,'the body fault must target an actual preserved pending input');
    }else await appendFile(path.join(saved,context.sessions[0].sessionId+'.json'),'\n');
    return {workflows,nativeHistories:[]};
  }),expected);
  assert.ok(records);await assert.rejects(access(path.join(records,'execution-review.json')),{code:'ENOENT'});
  await assert.rejects(access(path.join(stage,'sessions-prepared.json')),{code:'ENOENT'});
}else await assert.rejects(prepareAgentStudioRestoredSessions(async()=>{throw Error('Preflight admitted unknown work');}),expected);
console.log(JSON.stringify({rejected:true,mode}));
