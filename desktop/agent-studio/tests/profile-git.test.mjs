import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,cp,realpath,rename} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {ProjectReview} from '../runtime/project-review.mjs';
import {snapshotManagedGit,restoreManagedGit,safeProfilePath} from '../runtime/profile-git.mjs';

test('managed Git snapshots restore exact files/index/refs into a private object store without unrelated objects',async()=>{
  const fixture=await realpath(await mkdtemp(path.join(os.tmpdir(),'studio-backup-git-'))),data=path.join(fixture,'data'),source=path.join(fixture,'original'),extra=path.join(fixture,'extra'),restored=path.join(fixture,'恢复资料'.repeat(14));await Promise.all([data,source,extra].map(folder=>mkdir(folder)));
  const review=new ProjectReview({dataDir:data,projects:async()=>[{id:'original',path:source}],addProject:async({path:directory})=>[{id:directory,path:directory}]});
  const git=(directory,...args)=>review.command(directory,args);await git(source,'init','--quiet');await git(source,'config','user.name','Synthetic');await git(source,'config','user.email','fixture@invalid.local');await writeFile(path.join(source,'base.txt'),'BASE');await git(source,'add','.');await git(source,'commit','-qm','Synthetic base');
  await writeFile(path.join(source,'personal.txt'),'ORIGINAL_UNTRACKED');const originalIndex=await readFile(path.join(source,'.git/index')),originalHead=(await git(source,'rev-parse','HEAD')).trim();
  const id=randomUUID(),prepared=await review.prepare('original',id,2);await writeFile(path.join(prepared.lanes[0].path,'staged.bin'),Buffer.from([0,255,13,10,128]));await git(prepared.lanes[0].path,'add','staged.bin');const stagedTree=(await git(prepared.lanes[0].path,'write-tree')).trim(),resultTree=(await git(source,'rev-parse','HEAD^{tree}')).trim();await git(prepared.lanes[0].path,'update-ref',`refs/agent-studio/${id}/frozen`,resultTree);
  await writeFile(path.join(prepared.lanes[1].path,'result.txt'),'WORKER');await git(prepared.lanes[1].path,'add','result.txt');await git(prepared.lanes[1].path,'commit','-qm','Private worker');await writeFile(path.join(prepared.review.path,'untracked.txt'),'PRESERVED_CANDIDATE');
  await writeFile(path.join(source,'not-in-backup.txt'),'UNRELATED_'+randomUUID());const unrelated=(await git(source,'hash-object','-w','not-in-backup.txt')).trim();
  await writeFile(path.join(data,'desktop-parallel.json'),JSON.stringify({version:1,runs:[{id,base:prepared.base,lanes:[{resultTree}]}]}));
  const indexes=await Promise.all([...prepared.lanes,prepared.review].map(async lane=>readFile(path.join((await git(lane.path,'rev-parse','--absolute-git-dir')).trim(),'index'))));
  const snapshot=await snapshotManagedGit(data,extra);assert.equal(snapshot.repos.length,1);assert.equal(snapshot.worktrees.length,3);
  await cp(data,restored,{recursive:true,filter:file=>path.basename(file)!=='.git'});await restoreManagedGit(restored,extra,snapshot);
  const restoredReview=new ProjectReview({dataDir:restored});
  const lane=path.join(restored,snapshot.worktrees[0].path);
  const store=await realpath((await restoredReview.command(lane,['rev-parse','--path-format=absolute','--git-common-dir'])).trim());
  assert.equal(path.dirname(store),path.join(restored,'desktop-backup-git'));
  const objects=(await restoredReview.command(store,['--git-dir=.','cat-file','--batch-all-objects','--batch-check=%(objectname)'])).trim().split('\n');assert.equal(objects.includes(unrelated),false);assert.equal(objects.includes(stagedTree),true);
  assert.equal((await restoredReview.command(store,['--git-dir=.','rev-parse',`refs/agent-studio/${id}/frozen`])).trim(),resultTree);
  await restoredReview.command(store,['--git-dir=.','cat-file','-e',stagedTree]);
  for(const [index,workspace]of snapshot.worktrees.entries()){const directory=path.join(restored,workspace.path);await restoredReview.workspace(directory);const admin=(await restoredReview.command(directory,['rev-parse','--absolute-git-dir'])).trim();const originalWorkspace=[...prepared.lanes,prepared.review].findIndex(row=>row.path.endsWith(path.basename(directory)));assert.deepEqual(await readFile(path.join(admin,'index')),indexes[originalWorkspace]);}
  assert.deepEqual(await readFile(path.join(restored,'desktop-worktrees',id,'worker-1/staged.bin')),Buffer.from([0,255,13,10,128]));assert.equal(await readFile(path.join(restored,'desktop-worktrees',id,'review/untracked.txt'),'utf8'),'PRESERVED_CANDIDATE');
  const moved=path.join(fixture,'整体移动后的恢复资料');assert.ok(moved.startsWith(fixture+path.sep));await rename(restored,moved);
  const relocated=new ProjectReview({dataDir:moved});
  for(const workspace of snapshot.worktrees){
    const directory=path.join(moved,workspace.path);await relocated.workspace(directory);
    const admin=(await relocated.command(directory,['rev-parse','--absolute-git-dir'])).trim();
    const backFile=path.join(admin,'gitdir'),back=await readFile(backFile,'utf8');assert.equal(path.isAbsolute(back.trim()),false);
    try{await writeFile(backFile,path.relative(admin,path.join(source,'.git'))+'\n');await assert.rejects(relocated.workspace(directory),/Git 工作区|工作区登记/);}
    finally{await writeFile(backFile,back);}
    const originalWorkspace=[...prepared.lanes,prepared.review].findIndex(row=>row.path.endsWith(path.basename(directory)));
    assert.deepEqual(await readFile(path.join(admin,'index')),indexes[originalWorkspace]);
    assert.equal((await relocated.command(directory,['rev-parse','HEAD'])).trim(),workspace.head);
  }
  assert.deepEqual(await readFile(path.join(moved,'desktop-worktrees',id,'worker-1/staged.bin')),Buffer.from([0,255,13,10,128]));
  assert.deepEqual(await readFile(path.join(source,'.git/index')),originalIndex);assert.equal((await git(source,'rev-parse','HEAD')).trim(),originalHead);assert.equal(await readFile(path.join(source,'personal.txt'),'utf8'),'ORIGINAL_UNTRACKED');
});

test('archive paths reject traversal, Windows devices, drive roots and alternate streams',()=>{
  for(const value of ['../native/auth.json','C:/outside','a/../../x','a/NUL.txt','COM1','a/file:secret','a/trailing.','a//b','a\nfile'])assert.equal(safeProfilePath(value),false,value);
  assert.equal(safeProfilePath('desktop-worktrees/普通目录/.gitignore'),true);
});

test('an unresolved merge retains every conflict stage, pseudo-ref and source index after private restore',async()=>{
  const fixture=await realpath(await mkdtemp(path.join(os.tmpdir(),'studio-backup-conflict-'))),data=path.join(fixture,'data'),source=path.join(fixture,'original'),extra=path.join(fixture,'extra'),restored=path.join(fixture,'restored');await Promise.all([data,source,extra].map(folder=>mkdir(folder)));
  const review=new ProjectReview({dataDir:data,projects:async()=>[{id:'source',path:source}],addProject:async({path:directory})=>[{id:directory,path:directory}]}),git=(directory,...args)=>review.command(directory,args);
  await git(source,'init','--quiet');await git(source,'config','user.name','Synthetic');await git(source,'config','user.email','fixture@invalid.local');await writeFile(path.join(source,'conflict.txt'),'BASE\n');await git(source,'add','.');await git(source,'commit','-qm','Base');
  const id=randomUUID(),prepared=await review.prepare('source',id,2),first=prepared.lanes[0].path,second=prepared.lanes[1].path;
  for(const [directory,text]of [[first,'FIRST\n'],[second,'SECOND\n']]){await writeFile(path.join(directory,'conflict.txt'),text);await git(directory,'add','.');await git(directory,'commit','-qm','Synthetic change');}
  const incoming=(await git(second,'rev-parse','HEAD')).trim();await assert.rejects(git(first,'merge','--no-commit',incoming));const admin=(await git(first,'rev-parse','--absolute-git-dir')).trim(),index=await readFile(path.join(admin,'index')),stages=await git(first,'ls-files','--unmerged','-z'),auto=(await readFile(path.join(admin,'AUTO_MERGE'),'utf8')).trim();assert.ok(stages);
  const snapshot=await snapshotManagedGit(data,extra);await cp(data,restored,{recursive:true,filter:file=>path.basename(file)!=='.git'});await restoreManagedGit(restored,extra,snapshot);
  const restoredReview=new ProjectReview({dataDir:restored}),directory=path.join(restored,'desktop-worktrees',id,'worker-1'),newAdmin=(await restoredReview.command(directory,['rev-parse','--absolute-git-dir'])).trim();
  assert.deepEqual(await readFile(path.join(newAdmin,'index')),index);assert.equal(await restoredReview.command(directory,['ls-files','--unmerged','-z']),stages);assert.equal((await readFile(path.join(newAdmin,'MERGE_HEAD'),'utf8')).trim(),incoming);await restoredReview.command(directory,['cat-file','-e',auto]);assert.deepEqual(await readFile(path.join(admin,'index')),index);assert.equal(await readFile(path.join(directory,'conflict.txt'),'utf8'),await readFile(path.join(first,'conflict.txt'),'utf8'));
});
