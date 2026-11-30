// Compare an immutable shipped reader with the current reader using synthetic data only.
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { randomUUID, createHash } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { Parallel } from '../runtime-dist/parallel.mjs';
import { inspectWorkflowCompatibility } from '../scripts/check-data-compatibility.mjs';
const desktop=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),runtime=path.join(desktop,'runtime-dist');
const hash=async file=>createHash('sha256').update(await readFile(file)).digest('hex');
const runtimeSha256=Object.fromEntries(await Promise.all(['node.exe','parallel.mjs','collaboration.mjs','project-review.mjs','project-context.mjs','task-graph.mjs','atomic-state.mjs'].map(async name=>[name,await hash(path.join(runtime,name))])));
assert.equal(await hash(process.execPath),runtimeSha256['node.exe'],'Use the staged production Node');
// The read-only diagnostic imports source modules; require those bytes to be the staged reader too.
for(const [name,expected]of Object.entries(runtimeSha256))if(name!=='node.exe')assert.equal(await hash(path.join(desktop,'runtime',name)),expected,'Diagnostic source differs from staged runtime: '+name);
const toolSha256={'scripts/check-data-compatibility.mjs':await hash(path.join(desktop,'scripts/check-data-compatibility.mjs'))};
const previous=process.argv[2];assert.ok(previous&&path.isAbsolute(previous),'Provide a verified previous release directory');
const receipt=JSON.parse(await readFile(path.join(previous,'agent-studio-release.json'),'utf8'));assert.equal(receipt.version,'0.23.0');assert.equal(receipt.normalBuild,true);
const previousRuntimeSha256={};
for(const [file,key]of [['parallel.mjs','parallelSha256'],['project-review.mjs','reviewSha256'],['project-context.mjs','projectContextSha256'],['task-graph.mjs','taskGraphSha256'],['atomic-state.mjs','atomicSha256']]){const digest=await hash(path.join(previous,'runtime',file));assert.equal(digest,receipt[key].toLowerCase());previousRuntimeSha256[file]=digest;}
const {Parallel:PreviousParallel}=await import(pathToFileURL(path.join(previous,'runtime/parallel.mjs')).href);
const data=await mkdtemp(path.join(os.tmpdir(),'studio-reader-upgrade-')),id=randomUUID(),directory=path.join(data,'desktop-worktrees',id);await mkdir(directory,{recursive:true});
const stage=(configId,phase)=>({configId,phase,instruction:'Synthetic',sessionId:randomUUID(),turnId:randomUUID()}),context='VERIFIED_RECOVERED_CONTEXT',mergeContextDigest=createHash('sha256').update(context).digest('hex');
const run={id,goal:'Reader compatibility',projectId:'original',state:'paused',resumeState:'reviewing',base:'a'.repeat(40),steps:[stage('one','completed'),stage('two','completed')],reviewer:stage('one','queued'),lanes:[1,2].map((n)=>({projectId:'lane-'+n,path:path.join(directory,'worker-'+n)})),review:{projectId:'review',path:path.join(directory,'review')},mergeContextDigest};
await writeFile(path.join(data,'desktop-parallel.json'),JSON.stringify({version:1,runs:[run]}));const contextFile=path.join(directory,mergeContextDigest+'.integration-context.md');await writeFile(contextFile,context);
let received;const review={directory:path.dirname(directory),resolve:async(root,file)=>path.join(root,file)},client=async()=>({send:async(input)=>{received=input;}}),checks=[];
const old=new PreviousParallel({dataDir:data,review,client});await old.start();
try{await old.request({action:'resume',id});await old.tick();assert.equal(old.snapshot(id).run.state,'paused');assert.match(old.snapshot(id).run.error,/ENOENT/);assert.equal(received,undefined);assert.equal(await readFile(contextFile,'utf8'),context);checks.push('the actual SHA-verified v0.23.0 reader cannot prepare a recovered-context input and sends nothing');}finally{await old.stop();}
const diagnosis=await inspectWorkflowCompatibility(data,'0.23.0');assert.equal(diagnosis.satisfiesMinimumReader,false);assert.equal(diagnosis.blockingWorkflows[0].id,id);checks.push('read-only minimum-reader diagnosis identifies that observed incompatibility without claiming full migration support');
const current=new Parallel({dataDir:data,review,client});await current.start();
try{await current.request({action:'resume',id});await current.tick();assert.equal(current.snapshot(id).run.reviewer.phase,'running');assert.equal(received.turnId,run.reviewer.turnId);assert.ok(received.text.includes(context));assert.ok(received.text.includes(contextFile));assert.equal(await readFile(contextFile,'utf8'),context);await assert.rejects(readFile(path.join(directory,'context.md')),{code:'ENOENT'});checks.push('the current reader prepares the original queued input from the verified context while preserving its immutable source');}finally{await current.stop();}
for(const [name,expected]of Object.entries(runtimeSha256))assert.equal(await hash(path.join(runtime,name)),expected);
for(const [name,expected]of Object.entries(previousRuntimeSha256))assert.equal(await hash(path.join(previous,'runtime',name)),expected);
assert.equal(await hash(path.join(desktop,'scripts/check-data-compatibility.mjs')),toolSha256['scripts/check-data-compatibility.mjs']);
const reportRoot=path.join(desktop,'runtime/state/data-compatibility');await mkdir(reportRoot,{recursive:true});
await writeFile(path.join(reportRoot,'report.json'),JSON.stringify({ok:true,syntheticOnly:true,realModelCalls:false,previousVersion:'0.23.0',previousReaderHash:receipt.parallelSha256.toLowerCase(),previousRuntimeSha256,runtimeSha256,toolSha256,scope:'minimum-reader-only',data,checks,limits:['No daily profile, real model, actual version activation, database migration or backup restoration was used.'],testedAt:new Date().toISOString()},null,2));console.log(JSON.stringify({ok:true,checks,data}));
