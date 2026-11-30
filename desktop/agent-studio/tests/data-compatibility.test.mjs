import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, readdir, symlink } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { inspectWorkflowCompatibility } from '../scripts/check-data-compatibility.mjs';
import {Parallel} from '../runtime/parallel.mjs';
import {Collaboration} from '../runtime/collaboration.mjs';

const stage=(configId,phase)=>({configId,phase,instruction:'Synthetic',sessionId:randomUUID(),turnId:randomUUID()});
const run=()=>({id:randomUUID(),goal:'Synthetic',projectId:'original',state:'paused',resumeState:'reviewing',steps:[stage('one','completed'),stage('two','completed')],reviewer:stage('one','queued'),mergeContextDigest:'a'.repeat(64)});
test('a workflow created during minimum-reader inspection invalidates the observation',async()=>{
  const data=await mkdtemp(path.join(os.tmpdir(),'studio-compatibility-')),file=path.join(data,'desktop-parallel.json'),bytes=JSON.stringify({version:1,runs:[run()]}),load=Parallel.prototype.load;
  try {
    Parallel.prototype.load=async function(){await load.call(this);await writeFile(file,bytes);};
    await assert.rejects(inspectWorkflowCompatibility(data,'0.23.0'),/无法校验/);
    assert.equal(await readFile(file,'utf8'),bytes);
  } finally {Parallel.prototype.load=load;}
});
test('a parallel change during relay inspection invalidates the combined snapshot',async t=>{
  const data=await mkdtemp(path.join(os.tmpdir(),'studio-compatibility-')),file=path.join(data,'desktop-parallel.json'),row=run(),load=Collaboration.prototype.load;
  await writeFile(file,JSON.stringify({version:1,runs:[row]}));
  t.mock.method(Collaboration.prototype,'load',async function(){await load.call(this);await writeFile(file,JSON.stringify({version:1,runs:[{...row,goal:'NEWER_EDIT'}]}));});
  await assert.rejects(inspectWorkflowCompatibility(data,'0.25.0'),/无法校验/);
  assert.equal(JSON.parse(await readFile(file,'utf8')).runs[0].goal,'NEWER_EDIT');
});

test('workflow inspection refuses an older reader for recovered contexts and never changes source data',async()=>{
  const data=await mkdtemp(path.join(os.tmpdir(),'studio-compatibility-')),row=run(),file=path.join(data,'desktop-parallel.json'),bytes=JSON.stringify({version:1,runs:[row]});await writeFile(file,bytes);
  const old=await inspectWorkflowCompatibility(data,'0.23.0');assert.equal(old.satisfiesMinimumReader,false);assert.deepEqual(old.blockingWorkflows.map((entry)=>entry.id),[row.id]);
  const current=await inspectWorkflowCompatibility(data,'0.24.0');assert.equal(current.satisfiesMinimumReader,true);assert.equal(current.scope,'desktop-workflow-metadata-only');assert.equal(await readFile(file,'utf8'),bytes);assert.deepEqual(await readdir(data),['desktop-parallel.json']);
  await assert.rejects(inspectWorkflowCompatibility(data,'0.23.0 --run'),/版本格式/);
});
test('legacy workflow reads and empty profiles do not create a new writer or stronger compatibility claim',async()=>{
  const data=await mkdtemp(path.join(os.tmpdir(),'studio-compatibility-'));let value=await inspectWorkflowCompatibility(data,'0.23.0');assert.equal(value.workflowCount,0);assert.equal(value.fingerprint,null);assert.deepEqual(await readdir(data),[]);
  const row=run();delete row.mergeContextDigest;await writeFile(path.join(data,'desktop-parallel.json'),JSON.stringify({version:1,runs:[row]}));value=await inspectWorkflowCompatibility(data,'0.23.0');assert.equal(value.minimumReaderVersion,'0.23.0');assert.equal(value.satisfiesMinimumReader,true);
  row.resumeState='merging';await writeFile(path.join(data,'desktop-parallel.json'),JSON.stringify({version:1,runs:[row]}));assert.equal((await inspectWorkflowCompatibility(data,'0.23.0')).satisfiesMinimumReader,false);
});
test('restored relay and parallel constraints require the new reader while source bytes remain unchanged',async()=>{
  const data=await mkdtemp(path.join(os.tmpdir(),'studio-compatibility-')),restorePending=randomUUID(),parallel=run(),relay={id:randomUUID(),sessionId:randomUUID(),goal:'Synthetic',steps:['one','two'].map(configId=>({configId,instruction:'Synthetic',turnId:randomUUID(),phase:'queued'})),index:0,state:'paused',waiting:false,createdAt:1,restorePending};
  delete parallel.mergeContextDigest;parallel.restorePending=restorePending;
  const parallelFile=path.join(data,'desktop-parallel.json'),relayFile=path.join(data,'desktop-collaboration.json');
  await writeFile(relayFile,JSON.stringify({version:1,runs:[relay]}));
  assert.equal((await inspectWorkflowCompatibility(data,'0.24.0')).minimumReaderVersion,'0.25.0');
  await writeFile(parallelFile,JSON.stringify({version:1,runs:[parallel]}));
  const before=await Promise.all([parallelFile,relayFile].map(file=>readFile(file))),old=await inspectWorkflowCompatibility(data,'0.24.0'),current=await inspectWorkflowCompatibility(data,'0.25.0');
  assert.equal(old.satisfiesMinimumReader,false);assert.deepEqual(new Set(old.blockingWorkflows.map(row=>row.id)),new Set([parallel.id,relay.id]));assert.equal(current.satisfiesMinimumReader,true);assert.equal(current.workflowCount,2);assert.ok(current.fingerprint&&current.relayFingerprint);
  assert.deepEqual(await Promise.all([parallelFile,relayFile].map(file=>readFile(file))),before);
});

test('invalid, oversized and linked workflow files are preserved with content-free errors',async()=>{
  const data=await mkdtemp(path.join(os.tmpdir(),'studio-compatibility-')),file=path.join(data,'desktop-parallel.json');await writeFile(file,'SENSITIVE_SYNTHETIC');
  await assert.rejects(inspectWorkflowCompatibility(data,'0.24.0'),(error)=>!error.message.includes('SENSITIVE')&&error.message.includes('无法校验'));assert.equal(await readFile(file,'utf8'),'SENSITIVE_SYNTHETIC');
  await writeFile(file,Buffer.alloc(2*1024*1024+1));await assert.rejects(inspectWorkflowCompatibility(data,'0.24.0'),/无法校验/);
  const linked=await mkdtemp(path.join(os.tmpdir(),'studio-compatibility-')),outside=path.join(data,'outside.json');await writeFile(outside,'PRESERVED');await symlink(outside,path.join(linked,'desktop-parallel.json'),'file');await assert.rejects(inspectWorkflowCompatibility(linked,'0.24.0'),/无法校验/);assert.equal(await readFile(outside,'utf8'),'PRESERVED');
});
