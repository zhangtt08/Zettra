import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createReadStream,createWriteStream} from 'node:fs';
import {mkdir,readdir,readFile,copyFile,lstat,realpath,rename,rmdir} from 'node:fs/promises';
import {pipeline} from 'node:stream/promises';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {ProjectReview,uuid} from './project-review.mjs';

const oid=(value)=>typeof value==='string'&&/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(value)&&!/^(0)+$/.test(value);
export const safeProfilePath=(name)=>typeof name==='string'&&name.length<=2048&&!/[\x00-\x1f:*?"<>|]/.test(name)&&!path.isAbsolute(name)&&!path.win32.isAbsolute(name)&&!name.split(/[\\/]/).some(p=>!p||p==='.'||p==='..'||/[. ]$/.test(p)||/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p));
const safe=safeProfilePath;
async function regularTree(root,visit,prefix='') {
  for(const entry of await readdir(root,{withFileTypes:true})) {
    const relative=prefix?prefix+'/'+entry.name:entry.name,file=path.join(root,entry.name),stat=await lstat(file);
    if(!safe(relative)||stat.isSymbolicLink())throw Error('Git资料包含链接或不支持的文件名');
    if(stat.isDirectory())await regularTree(file,visit,relative);
    else if(stat.isFile()&&stat.nlink===1)await visit(file,relative,stat);
    else throw Error('Git资料不是独立普通文件');
  }
}
async function transfer(review,args,input,{output,indexFile,cwd}={}) {
  const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!key.toUpperCase().startsWith('GIT_')));
  const child=spawn(review.git,['--no-pager','-c','core.longpaths=true','-c',`core.hooksPath=${review.empty}`,'-c','core.fsmonitor=false','-c','gc.auto=0','-c','maintenance.auto=false',...args],{cwd,windowsHide:true,timeout:15*60*1000,stdio:['pipe','pipe','pipe'],env:{...env,GIT_TERMINAL_PROMPT:'0',GIT_NO_LAZY_FETCH:'1',GIT_OPTIONAL_LOCKS:'0',...(indexFile?{GIT_INDEX_FILE:indexFile}:{})}});
  child.stdin.on('error',()=>{});
  const exited=once(child,'exit');let error='';child.stderr.on('data',chunk=>{error=(error+chunk.toString()).slice(-800);});
  try {
    const sending=typeof input==='string'?(child.stdin.end(input),Promise.resolve()):pipeline(createReadStream(input.file),child.stdin);
    const receiving=output?pipeline(child.stdout,createWriteStream(output,{flags:'wx',mode:0o600})):(async()=>{for await(const _chunk of child.stdout){/* Drain bounded Git status output. */}})();
    const results=await Promise.allSettled([sending,receiving,exited]);
    if(results.some(result=>result.status==='rejected')||results[2].value?.[0]!==0)throw Error('Git对象归档未完成'+(error?'，原文件已保留':''));
  } finally {if(child.exitCode===null){child.kill();await exited;}}
}

// Capture only this application's worktrees and their reachable roots, never an entire original repository.
export async function snapshotManagedGit(dataDir,extraRoot) {
  const review=new ProjectReview({dataDir}),repos=new Map(),worktrees=[],files=[];
  let runs=[];
  try {const file=path.join(dataDir,'desktop-parallel.json');if((await lstat(file)).size>2*1024*1024)throw Error();const value=JSON.parse(await readFile(file,'utf8'));if(value.version!==1||!Array.isArray(value.runs))throw Error();runs=value.runs;}
  catch(error){if(error.code!=='ENOENT')throw Error('协作元数据无法校验，未制作Git快照');}
  let directories=[];try{directories=await readdir(review.directory,{withFileTypes:true});}catch(error){if(error.code!=='ENOENT')throw error;}
  for(const task of directories) {
    if(!task.isDirectory()||!uuid(task.name))continue;
    const taskRoot=await review.resolve(review.directory,task.name);
    for(const entry of await readdir(taskRoot,{withFileTypes:true})) {
      if(!entry.isDirectory()||!/^(review|worker-[1-6])$/.test(entry.name))continue;
      const directory=path.join(taskRoot,entry.name);await review.workspace(directory);
      const admin=await realpath((await review.command(directory,['rev-parse','--absolute-git-dir'])).trim()),common=await realpath(path.resolve(directory,(await review.command(directory,['rev-parse','--git-common-dir'])).trim()));
      let repo=repos.get(common);
      if(!repo){repo={id:randomUUID(),format:(await review.command(directory,['rev-parse','--show-object-format'])).trim(),roots:new Set(),refs:new Map(),directory};repos.set(common,repo);}
      const head=(await review.command(directory,['rev-parse','--verify','HEAD^{commit}'])).trim();if(!oid(head))throw Error('工作区HEAD无法校验');repo.roots.add(head);
      const rawHead=(await readFile(path.join(admin,'HEAD'),'utf8')).trim(),headRef=rawHead.startsWith('ref: ')?rawHead.slice(5):null;
      if(headRef){if(!headRef.startsWith('refs/heads/'))throw Error('暂不恢复该HEAD引用');await review.command(directory,['check-ref-format',headRef]);repo.refs.set(headRef,head);}
      const refs=await review.command(directory,['for-each-ref','--format=%(refname)%09%(objectname)',`refs/agent-studio/${task.name}/`]);
      for(const line of refs.trim().split('\n').filter(Boolean)){const [ref,value]=line.split('\t');if(!ref.startsWith(`refs/agent-studio/${task.name}/`)||!oid(value))throw Error('冻结引用无效');repo.refs.set(ref,value);repo.roots.add(value);}
      const staged=await review.command(directory,['ls-files','--stage','-z']),indexEntries=new Map();
      for(const line of staged.split('\0').filter(Boolean)) {
        const match=line.match(/^(\d{6}) ([a-f0-9]+) ([0-3])\t(.+)$/);if(!match||!oid(match[2])||!['100644','100755'].includes(match[1])||!safe(match[4]))throw Error('索引含无效路径、链接或子模块，未制作快照');repo.roots.add(match[2]);
        const priority=[4,1,3,2][Number(match[3])],previous=indexEntries.get(match[4]);if(!previous||priority>previous.priority)indexEntries.set(match[4],{priority,line:`${match[1]} ${match[2]} 0\t${match[4]}\0`});
      }
      // A copied index can reference uncommitted cache trees. Build their reachable tree in a separate index.
      const indexFile=path.join(extraRoot,randomUUID()+'.index');await mkdir(extraRoot,{recursive:true});await review.command(directory,['read-tree','--empty'],{env:{GIT_INDEX_FILE:indexFile}});
      await transfer(review,['-C',directory,'update-index','-z','--index-info'],[...indexEntries.values()].map(entry=>entry.line).join(''),{indexFile});
      repo.roots.add((await review.command(directory,['write-tree'],{env:{GIT_INDEX_FILE:indexFile}})).trim());
      const addTrees=(value)=>{if(!value||typeof value!=='object')return;for(const [key,item]of Object.entries(value)){if(['base','tree','baseTree','seedTree','resultTree'].includes(key)&&oid(item))repo.roots.add(item);else if(item&&typeof item==='object')addTrees(item);}};for(const run of runs.filter(row=>row.id===task.name))addTrees(run);
      const relative=path.relative(dataDir,directory).split(path.sep).join('/'),saved=[];
      await regularTree(admin,async(file,name)=>{
        if(['gitdir','commondir','HEAD'].includes(name))return;
        if(/^(rebase-merge|rebase-apply|sequencer)(\/|$)/.test(name))throw Error('Git操作未结束，请先完成或退出该操作');
        if(name==='logs/HEAD')for(const line of (await readFile(file,'utf8')).split('\n')){const match=line.match(/^([a-f0-9]{40,64}) ([a-f0-9]{40,64}) /);if(match)for(const value of match.slice(1))if(oid(value))repo.roots.add(value);}
        if(/^(ORIG_HEAD|MERGE_HEAD|AUTO_MERGE|CHERRY_PICK_HEAD|REVERT_HEAD|REBASE_HEAD|BISECT_HEAD)$/.test(name))for(const value of (await readFile(file,'utf8')).trim().split(/\s+/))if(oid(value))repo.roots.add(value);
        const archive=`git/${repo.id}/${task.name}-${entry.name}/${name}`,target=path.join(extraRoot,archive);await mkdir(path.dirname(target),{recursive:true});await copyFile(file,target);saved.push({name,archive});files.push({path:archive,source:target});
      });
      worktrees.push({layout:'desktop',path:relative,repoId:repo.id,head,headRef,admin:saved});
    }
  }
  const coreRoot=path.join(dataDir,'repos');let coreEntries=[];
  try{coreEntries=await readdir(coreRoot,{withFileTypes:true});}catch(error){if(error.code!=='ENOENT')throw error;}
  for(const entry of coreEntries){
    if(!entry.isDirectory())throw Error('Core Git 目录包含未登记的文件');
    const repoIdPath=entry.name;
    if(!/^(local---[a-f0-9]{12}|github---[a-z0-9._-]+---[a-z0-9._-]+)$/.test(repoIdPath))throw Error('Core Git 仓库目录无法登记');
    const bare=path.join(coreRoot,repoIdPath,'bare.git'),bareReal=await realpath(bare).catch(()=>undefined);
    if(!bareReal||bareReal!==path.resolve(bare))throw Error('Core Git 仓库缺少有效的 bare.git');
    const worktreesRoot=path.join(coreRoot,repoIdPath,'worktrees');let sessions=[];
    try{sessions=await readdir(worktreesRoot,{withFileTypes:true});}catch(error){if(error.code!=='ENOENT')throw error;}
    if(!sessions.length)throw Error('Core Git 仓库没有可登记的工作树');
    let coreRepo=repos.get(bareReal);
    if(!coreRepo){coreRepo={id:randomUUID(),layout:'core',repoIdPath,store:`repos/${repoIdPath}/bare.git`,format:(await review.command(bare,['--git-dir=.','rev-parse','--show-object-format'])).trim(),roots:new Set(),refs:new Map(),directory:bare};repos.set(bareReal,coreRepo);}
    const coreRefs=await review.command(bare,['--git-dir=.','for-each-ref','--format=%(refname)%09%(objectname)']);
    for(const line of coreRefs.trim().split('\n').filter(Boolean)){const [ref,value]=line.split('\t');if(!/^refs\/(heads|agent-studio)\//.test(ref)||!oid(value))continue;coreRepo.refs.set(ref,value);coreRepo.roots.add(value);}
    for(const session of sessions){
      if(!session.isDirectory()||!uuid(session.name))throw Error('Core Git 工作树目录无法登记');
      const directory=path.join(worktreesRoot,session.name),marker=await lstat(path.join(directory,'.git'));
      if(!marker.isFile()||marker.isSymbolicLink())throw Error('Core Git 工作树缺少登记标记');
      const admin=await realpath((await review.command(directory,['rev-parse','--absolute-git-dir'])).trim()),common=await realpath(path.resolve(directory,(await review.command(directory,['rev-parse','--git-common-dir'])).trim()));
      if(common!==bareReal||path.dirname(path.dirname(admin))!==bareReal||path.basename(path.dirname(admin))!=='worktrees')throw Error('Core Git 工作树归属不匹配');
      const head=(await review.command(directory,['rev-parse','--verify','HEAD^{commit}'])).trim();if(!oid(head))throw Error('Core Git 工作树HEAD无法校验');coreRepo.roots.add(head);
      const rawHead=(await readFile(path.join(admin,'HEAD'),'utf8')).trim(),headRef=rawHead.startsWith('ref: ')?rawHead.slice(5):null;
      if(headRef){if(!headRef.startsWith('refs/heads/'))throw Error('暂不恢复该HEAD引用');await review.command(directory,['check-ref-format',headRef]);coreRepo.refs.set(headRef,head);}
      const staged=await review.command(directory,['ls-files','--stage','-z']),indexEntries=new Map();
      for(const line of staged.split('\0').filter(Boolean)){const match=line.match(/^(\d{6}) ([a-f0-9]+) ([0-3])\t(.+)$/);if(!match||!oid(match[2])||!['100644','100755'].includes(match[1])||!safe(match[4]))throw Error('索引含无效路径、链接或子模块，未制作快照');coreRepo.roots.add(match[2]);const priority=[4,1,3,2][Number(match[3])],previous=indexEntries.get(match[4]);if(!previous||priority>previous.priority)indexEntries.set(match[4],{priority,line:`${match[1]} ${match[2]} 0\t${match[4]}\0`});}
      const indexFile=path.join(extraRoot,randomUUID()+'.index');await mkdir(extraRoot,{recursive:true});await review.command(directory,['read-tree','--empty'],{env:{GIT_INDEX_FILE:indexFile}});
      await transfer(review,['-C',directory,'update-index','-z','--index-info'],[...indexEntries.values()].map(entry=>entry.line).join(''),{indexFile});
      coreRepo.roots.add((await review.command(directory,['write-tree'],{env:{GIT_INDEX_FILE:indexFile}})).trim());
      const relative=path.relative(dataDir,directory).split(path.sep).join('/'),saved=[];
      await regularTree(admin,async(file,name)=>{
        if(['gitdir','commondir','HEAD'].includes(name))return;
        if(/^(rebase-merge|rebase-apply|sequencer)(\/|$)/.test(name))throw Error('Git操作未结束，请先完成或退出该操作');
        if(name==='logs/HEAD')for(const line of (await readFile(file,'utf8')).split('\n')){const match=line.match(/^([a-f0-9]{40,64}) ([a-f0-9]{40,64}) /);if(match)for(const value of match.slice(1))if(oid(value))coreRepo.roots.add(value);}
        if(/^(ORIG_HEAD|MERGE_HEAD|AUTO_MERGE|CHERRY_PICK_HEAD|REVERT_HEAD|REBASE_HEAD|BISECT_HEAD)$/.test(name))for(const value of (await readFile(file,'utf8')).trim().split(/\s+/))if(oid(value))coreRepo.roots.add(value);
        const archive=`git/${coreRepo.id}/${session.name}/${name}`,target=path.join(extraRoot,archive);await mkdir(path.dirname(target),{recursive:true});await copyFile(file,target);saved.push({name,archive});files.push({path:archive,source:target});
      });
      worktrees.push({layout:'core',path:relative,repoId:coreRepo.id,repoIdPath,head,headRef,admin:saved});
    }
  }
  const results=[];
  for(const repo of repos.values()) {
    if(!['sha1','sha256'].includes(repo.format))throw Error('Git对象格式不受支持');
    const pack=`git/${repo.id}/objects.pack`,target=path.join(extraRoot,pack);await mkdir(path.dirname(target),{recursive:true});
    const core=repo.layout==='core';
    await transfer(review,core?['--git-dir=.','pack-objects','--revs','--stdout','--threads=1']:['-C',repo.directory,'pack-objects','--revs','--stdout','--threads=1'],[...repo.roots].join('\n')+'\n',{output:target,...(core?{cwd:repo.directory}:{})});
    files.push({path:pack,source:target});results.push({id:repo.id,layout:core?'core':'desktop',...(core?{repoIdPath:repo.repoIdPath,store:repo.store}:{}),format:repo.format,roots:[...repo.roots],refs:[...repo.refs],pack});
  }
  return {repos:results,worktrees,files};
}

export async function restoreManagedGit(dataDir,extraRoot,snapshot) {
  if(!snapshot||!Array.isArray(snapshot.repos)||!Array.isArray(snapshot.worktrees)||snapshot.repos.length>10000||snapshot.worktrees.length>70000)throw Error('Git快照结构无效');
  await mkdir(dataDir,{recursive:true});if((await lstat(dataDir)).isSymbolicLink())throw Error('恢复根目录不能是链接');dataDir=await realpath(dataDir);
  const review=new ProjectReview({dataDir}),stores=new Map(),repoById=new Map();
  for(const repo of snapshot.repos) {
    const core=repo.layout==='core';
    if(!uuid(repo.id)||!['sha1','sha256'].includes(repo.format)||repo.pack!==`git/${repo.id}/objects.pack`||!Array.isArray(repo.roots)||!repo.roots.every(oid)||!Array.isArray(repo.refs)||stores.has(repo.id))throw Error('Git对象快照无效');
    let store;
    if(core){
      if(typeof repo.repoIdPath!=='string'||!/^(local---[a-f0-9]{12}|github---[a-z0-9._-]+---[a-z0-9._-]+)$/.test(repo.repoIdPath)||repo.store!==`repos/${repo.repoIdPath}/bare.git`)throw Error('Core Git对象快照无效');
      store=path.join(dataDir,repo.store);
      if(!store.toLowerCase().startsWith(dataDir.toLowerCase()+path.sep))throw Error('Core Git对象路径归属不匹配');
    } else {
      // Git for Windows cannot discover a worktree when its expanded Git directory exceeds MAX_PATH.
      store=path.join(dataDir,'desktop-backup-git',stores.size.toString(36));
    }
    await mkdir(store,{recursive:true});
    await review.command(store,['init','--bare','--template=','--object-format='+repo.format,'.']);
    // Git for Windows still bounds some absolute GIT_DIR inputs despite core.longpaths.
    await review.command(store,['--git-dir=.','config','core.longpaths','true']);
    await transfer(review,['--git-dir=.','index-pack','--stdin'],{file:path.join(extraRoot,repo.pack)},{cwd:store});
    for(const value of repo.roots)await review.command(store,['--git-dir=.','cat-file','-e',value]);
    for(const row of repo.refs){if(!Array.isArray(row)||row.length!==2||typeof row[0]!=='string'||!/^refs\/(agent-studio|heads)\//.test(row[0])||!oid(row[1]))throw Error('Git引用快照无效');await review.command(dataDir,['check-ref-format',row[0]]);await review.command(store,['--git-dir=.','update-ref',row[0],row[1]]);}
    stores.set(repo.id,store);repoById.set(repo.id,repo);
  }
  const seen=new Set();
  for(const workspace of snapshot.worktrees) {
    const core=workspace.layout==='core',repo=repoById.get(workspace.repoId),store=stores.get(workspace.repoId);
    if(!safe(workspace.path)||!oid(workspace.head)||!store||!Array.isArray(workspace.admin)||seen.has(workspace.path))throw Error('工作区快照无效');seen.add(workspace.path);
    let directory;
    if(core){
      const parts=workspace.path.split('/');
      if(parts.length!==4||parts[0]!=='repos'||parts[2]!=='worktrees'||!uuid(parts[3])||repo.layout!=='core'||repo.repoIdPath!==parts[1])throw Error('Core工作区快照无效');
      directory=path.join(dataDir,workspace.path);await mkdir(path.dirname(directory),{recursive:true});
      const parent=await realpath(path.dirname(directory));if(parent.toLowerCase()!==path.dirname(directory).toLowerCase()||!parent.toLowerCase().startsWith(dataDir.toLowerCase()+path.sep))throw Error('Core工作区路径归属不匹配');
    } else {
      if(!/^desktop-worktrees\/[a-f0-9-]+\/(review|worker-[1-6])$/i.test(workspace.path)||!uuid(workspace.path.split('/')[1])||repo.layout==='core')throw Error('工作区快照无效');
      directory=path.join(dataDir,workspace.path);await mkdir(directory,{recursive:true});await review.resolve(review.directory,path.relative(review.directory,directory));
    }
    if((await readdir(directory)).includes('.git'))throw Error('恢复目录已有Git归属，未覆盖');
    // Git requires an empty target; retain payload separately until it creates this owned worktree.
    const temporary=directory+'.payload-'+randomUUID();if((await realpath(directory)).toLowerCase()!==path.resolve(directory).toLowerCase()||!temporary.startsWith(dataDir+path.sep))throw Error('恢复移动路径归属不匹配');await rename(directory,temporary);
    await review.command(store,['--git-dir=.','worktree','add','--relative-paths','--detach','--no-checkout',directory,workspace.head]);
    const env=core?undefined:await review.restoreGitEnvironment(directory);
    const admin=await realpath((await review.command(directory,['rev-parse','--absolute-git-dir'],{env})).trim());
    if(workspace.headRef){if(!workspace.headRef.startsWith('refs/heads/'))throw Error('HEAD引用无效');await review.command(directory,['symbolic-ref','HEAD',workspace.headRef],{env});}
    const expectedArchive=(file)=>core?`git/${workspace.repoId}/${workspace.path.split('/')[3]}/${file}`:`git/${workspace.repoId}/${workspace.path.split('/')[1]}-${path.basename(workspace.path)}/${file}`;
    for(const file of workspace.admin){if(!safe(file.name)||['HEAD','gitdir','commondir'].includes(file.name)||file.archive!==expectedArchive(file.name))throw Error('Git管理文件路径无效');const target=path.join(admin,file.name);await mkdir(path.dirname(target),{recursive:true});await copyFile(path.join(extraRoot,file.archive),target);}
    for(const name of await readdir(temporary))await rename(path.join(temporary,name),path.join(directory,name));
    await rmdir(temporary);
    if(core){
      const top=await realpath((await review.command(directory,['rev-parse','--show-toplevel'])).trim()),common=await realpath(path.resolve(directory,(await review.command(directory,['rev-parse','--git-common-dir'])).trim()));
      if(top.toLowerCase()!==(await realpath(directory)).toLowerCase()||common.toLowerCase()!==(await realpath(store)).toLowerCase())throw Error('Core工作树归属校验失败');
    } else await review.workspace(directory);
  }
}
