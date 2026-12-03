// One private maintenance process; the host supplies its data directory, never the WebView.
import {readFile,writeFile,mkdir,readdir,lstat,realpath,rename} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {fileURLToPath,pathToFileURL} from 'node:url';
import path from 'node:path';
import {runtimeId} from './local-client.mjs';
import {writeBackupArchive,readBackupArchive,createOwnedTemporaryDirectory} from './backup-archive.mjs';
import {snapshotManagedGit,restoreManagedGit,safeProfilePath} from './profile-git.mjs';
import {prepareRestoredDesktopWorkflows} from './restored-workflows.mjs';

const runtime=path.dirname(fileURLToPath(import.meta.url)),data=process.env.LODY_DATA_DIR;
const machineFingerprint=process.env.ZETTRA_RESTORE_MACHINE;
const validDigest=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
// Bump this when persisted profile data changes incompatibly. Archive encryption
// and the receiving runtime's staged activation proof are versioned separately.
const profileDataVersion=1;
// Backups predating the data version carry only their build digest.
const supportedSourceRuntimes=new Set([
  'eaaeb9270ca6d867716ca9f8015390986a10da4521e8913d77169264cd7ee52b', // Zettra v1.13.30 Windows x64
  'a460a1e4268238c85dd6f1cc85fcaad1bfb95f8b36e53789e8bfa9640ca6991c', // Zettra v1.13.31 Windows x64
  '6b3bc18309bac0e63e08757288f88724aefdd64c13d3187068a7eff71c325b05', // Zettra v1.13.55 Windows x64
  'cc20d56537c0fe1ae248eb27741ffc6d3eeec2714fbf1505bc3824e67f69791d', // v1.13.71–73
  '9afd655c2eb487a5f0ce69d187b3816a87374c2950f60e40d32b1ac801a327e9', // v1.13.74
  '66eea3aff710d005529529e5de28986d1a085d3e508c4b124357fa0ab43758bd', // v1.13.75
  '153955b1a705ba8a6dea89a17604e9b36ecac02c037e2da88044bda732e6a013', // v1.13.76
  '0da8c0378b8c2b055ff644fce49d55a686ece72d5df951dabcf2269a518e193e', // v1.13.77–78
]);
const roots={codex:['sessions','archived_sessions'],'qoder-cn':['projects'],zcode:['.zcode/cli/rollout','.zcode/cli/db'],deepseek:['sessions']};
const excluded=new Set(['run','locks','logs','npm-cache','desktop-backup-git']);
const digest=async(file)=>{const hash=createHash('sha256');for await(const chunk of createReadStream(file))hash.update(chunk);return hash.digest('hex');};
const scope=(root,file)=>file===root||!path.relative(root,file).split(path.sep).includes('..')&&!path.isAbsolute(path.relative(root,file));
const signature=(stat)=>[stat.dev,stat.ino,stat.size,stat.mtimeMs,stat.ctimeMs];
const normalized=(name)=>name.replaceAll('\\','/').toLowerCase();
const pathKey=value=>process.platform==='win32'?path.normalize(value).toLowerCase():path.normalize(value);

function stagedSdk(profile){
  process.env.LODY_DATA_DIR=profile;
  process.env.LODY_PLATFORM='local';
  process.env.LODY_LOCAL_RUNTIME_ID=runtimeId(profile);
  process.env.LODY_LOCKS_DIR=path.join(profile,'locks');
  process.env.LODY_E2E='0';
  return import(pathToFileURL(path.join(runtime,'cli/agent-studio-client.js')).href);
}

async function externalDirectory(target,privateRoots){
  if(typeof target!=='string'||target.length>2048||!path.isAbsolute(target)||target.includes('\0'))throw Error('请输入新机器上的工作区完整路径');
  const stat=await lstat(target),resolved=await realpath(target);
  if(!stat.isDirectory()||stat.isSymbolicLink()||pathKey(resolved)!==pathKey(path.resolve(target))||
      privateRoots.some(root=>scope(root,resolved)||scope(resolved,root)))throw Error('映射目标必须是独立、现存且不经过链接的外部目录');
  return {targetPath:resolved,device:stat.dev,inode:stat.ino};
}

async function resolveExternalMappings(request,summary,privateRoots){
  if(request.archiveSha256!==summary.archiveSha256||!Array.isArray(request.projectMappings))throw Error('请先检查此备份，再确认换机和工作区映射');
  const required=new Set(summary.externalProjects.map(pathKey)),mapped=new Map(),targets=new Set(),destinations=[];
  for(const row of request.projectMappings){
    if(!row||Object.keys(row).length!==2||typeof row.sourcePath!=='string'||!required.delete(pathKey(row.sourcePath)))throw Error('存在未知或重复的旧工作区映射');
    const destination=await externalDirectory(row.targetPath,privateRoots),key=pathKey(destination.targetPath);
    if(targets.has(key))throw Error('不同的旧工作区不能映射到同一目录');
    targets.add(key);destinations.push(destination);mapped.set(pathKey(row.sourcePath),destination.targetPath);
  }
  if(required.size)throw Error('请映射所有外部工作区后再准备恢复副本');
  return {mapped,destinations};
}
function homeHistory(relative){const parts=relative.split('/');if(parts.length<=2)return true;const agent=parts[1],inside=parts.slice(2).join('/');if(!roots[agent])return false;if(agent==='codex'&&/^state[_-][^/]+\.sqlite(?:-(wal|shm))?$/.test(inside))return true;return roots[agent].some(root=>inside===root||inside.startsWith(root+'/')||root.startsWith(inside+'/'));}
async function inventory(root){
  const files=[],directories=[],observations=[];
  async function walk(folder,prefix=''){
    for(const entry of await readdir(folder,{withFileTypes:true})){
      const name=prefix?prefix+'/'+entry.name:entry.name,key=normalized(name);if(excluded.has(key.split('/')[0])||key==='desktop-worktrees/disabled-hooks'||key.startsWith('desktop-agent-homes/')&&!homeHistory(key)||/^repos\/[^/]+\/bare\.git(\/|$)/.test(key)||/^repos\/[^/]+\/cache(\/|$)/.test(key)||/^repos\/[^/]+\/worktrees\/[a-f0-9-]+\/\.git$/.test(key))continue;
      if(!safeProfilePath(name))throw Error('资料包含不支持的路径');
      if(/^desktop-worktrees\/[a-f0-9-]+\/(review|worker-[1-6])\/\.git$/.test(key))continue;
      if(entry.name.toLowerCase()==='.git')throw Error('发现未登记的Git资料，未假定归档完整');
      const source=path.join(root,name),stat=await lstat(source);if(stat.isSymbolicLink())throw Error('资料包含未允许的链接，未跟随读取');
      if(stat.isDirectory()){directories.push('data/'+name);await walk(source,name);}
      else if(stat.isFile()&&stat.nlink===1){files.push({path:'data/'+name,source});observations.push([name,signature(stat)]);}
      else throw Error('资料包含非独立普通文件');
      if(files.length>100000||directories.length>100000)throw Error('资料数量超过当前安全上限，未截断');
    }
  }
  await walk(root);return {files,directories,fingerprint:JSON.stringify({files:observations,directories})};
}
async function assertConversationOperationsSettled(files,source){
  for(const file of files){
    if(!/^data\/desktop-conversations\/[^/]+\.json$/i.test(normalized(file.path)))continue;
    const rows=JSON.parse(await readFile(source(file),'utf8'));
    if(Object.values(rows).some(segments=>Array.isArray(segments)&&segments.some(segment=>['reserved','prepared'].includes(segment?.handoff?.phase)))){
      throw Error('有尚待继续的 Agent 交接，请处理后再备份或暂存');
    }
    if(Object.values(rows).some(segments=>Array.isArray(segments)&&segments[0]?.pendingFork)){
      throw Error('有尚未确认的会话分叉，请重试核对后再备份或暂存');
    }
    if(Object.values(rows).some(segments=>Array.isArray(segments)&&segments.some(segment=>segment?.move?.phase==='reserved'))){
      throw Error('有尚未确认的工作区移动，请处理后再备份或暂存');
    }
  }
}
async function runtimeDigest(){const hash=createHash('sha256');for(const file of ['cli/index.js','cli/agent-studio-client.js','profile-backup.mjs','profile-activation.mjs','backup-archive.mjs','profile-git.mjs','restored-workflows.mjs','project-review.mjs','collaboration.mjs','parallel.mjs','project-context.mjs','task-context.mjs','task-graph.mjs','atomic-state.mjs'])hash.update(file+'\0'+await digest(path.join(runtime,file))+'\0');return hash.digest('hex');}
async function activation(request,sourceRoot){
  const allowed={activate:['action','copyId','restorationId'],rollback:['action','copyId'],'activation-status':['action','copyId']};
  const keys=Object.keys(request??{});
  if(!request||!allowed[request.action]||keys.some(key=>!allowed[request.action].includes(key))||typeof request.copyId!=='string'||!/^agent-studio-archive-[A-Za-z0-9]{6}$/.test(request.copyId))throw Error('事务激活需要本软件准备的副本标识');
  if(request.action==='activate'&&request.restorationId?.length!==36)throw Error('事务激活需要准备完成后的恢复标识');
  const parent=path.dirname(sourceRoot),stage=path.join(parent,request.copyId);
  for(const file of [stage,path.join(stage,'payload')]){const stat=await lstat(file).catch(error=>{if(error.code==='ENOENT')throw Error('恢复副本不存在或已被清理，未执行任何操作');throw error;});if(!stat.isDirectory()||stat.isSymbolicLink()||(await realpath(file)).toLowerCase()!==file.toLowerCase())throw Error('恢复副本归属变化，未跟随链接');}
  const sdk=await import(pathToFileURL(path.join(runtime,'profile-activation.mjs')).href);
  if(request.action==='activation-status')return {...await sdk.activationStatus({parent,sourceRoot,copyId:request.copyId}),copyId:request.copyId};
  const receipt=zStage(await readFile(path.join(stage,'stage.json'),'utf8').catch(()=>'null'));
  if(receipt.sourceDataPath!==sourceRoot)throw Error('暂存凭据的来源路径与当前资料不一致，未执行激活');
  process.env.LODY_PLATFORM='local';process.env.LODY_LOCAL_RUNTIME_ID=runtimeId(sourceRoot);process.env.LODY_E2E='0';process.env.LODY_LOCKS_DIR=path.join(sourceRoot,'locks');
  const {withAgentStudioProfileLease}=await import(pathToFileURL(path.join(runtime,'cli/agent-studio-client.js')).href);
  const currentRuntime=await runtimeDigest();
  if(request.action==='rollback')return withAgentStudioProfileLease(()=>sdk.rollback({parent,sourceRoot,copyId:request.copyId,stage}));
  if(receipt.archivedDataPath!==undefined){
    if(!Array.isArray(receipt.externalDestinations))throw Error('换机映射凭据缺失');
    for(const saved of receipt.externalDestinations){
      const current=await externalDirectory(saved.targetPath,[sourceRoot,receipt.archivedDataPath,stage]);
      if(current.device!==saved.device||current.inode!==saved.inode)throw Error('已映射的工作区目录发生变化，请重新准备恢复副本');
    }
  }
  return withAgentStudioProfileLease(()=>sdk.activate({parent,sourceRoot,stage,copyId:request.copyId,restorationId:request.restorationId,gitLayout:receipt.gitLayout,stageRuntimeDigest:receipt.runtimeDigest,currentRuntimeDigest:currentRuntime,archiveSha256:receipt.archiveSha256}));
}
function zStage(text){try{const row=JSON.parse(text);if(row?.version!==2||row?.gitLayout!=='relative-worktrees-v1'||typeof row.sourceDataPath!=='string'||typeof row.runtimeDigest!=='string'||typeof row.archiveSha256!=='string'||row.state!=='verified-not-active'||row.activationAllowed!==false)throw 0;return row;}catch{throw Error('暂存凭据不完整或已被改动，未执行激活');}}
async function retirePrivateHistories(profile,records){
  profile=await realpath(profile);records=await realpath(records);
  if(!scope(profile,records))throw Error('恢复记录归属变化，未移动历史');
  const candidates=[];
  for(const [agent,paths]of Object.entries(roots))for(const relative of paths)candidates.push([agent,relative]);
  const codex=path.join(profile,'desktop-agent-homes','codex');
  let names=[];try{names=await readdir(codex);}catch(error){if(error.code!=='ENOENT')throw error;}
  for(const name of names)if(/^state[_-][^/]+\.sqlite(?:-(wal|shm))?$/i.test(name))candidates.push(['codex',name]);
  const moved=[];
  for(const [agent,relative]of candidates){
    const from=path.join(profile,'desktop-agent-homes',agent,relative);let stat;
    try{stat=await lstat(from);}catch(error){if(error.code==='ENOENT')continue;throw error;}
    if(stat.isSymbolicLink()||(!stat.isDirectory()&&!stat.isFile())||stat.isFile()&&stat.nlink!==1||!scope(profile,await realpath(from)))throw Error('私有原生历史归属无效，未跟随链接');
    const target=path.join(records,'native-histories',agent,relative);await mkdir(path.dirname(target),{recursive:true,mode:0o700});
    if(!scope(records,await realpath(path.dirname(target))))throw Error('历史保留位置越界，未移动');
    try{await lstat(target);throw Error('历史保留位置已存在，未覆盖');}catch(error){if(error.code!=='ENOENT')throw error;}
    await rename(from,target);moved.push(path.relative(records,target).replaceAll('\\','/'));
  }
  return moved;
}
async function create(request,sourceRoot){
  if(typeof request.destination!=='string'||!path.isAbsolute(request.destination))throw Error('请选择绝对备份文件路径');
  const parent=await realpath(path.dirname(request.destination));if(scope(sourceRoot,parent))throw Error('备份不能写入正在备份的资料目录');
  const temporary=await createOwnedTemporaryDirectory(path.dirname(sourceRoot),'agent-studio-profile-');
  try{
    const git=await snapshotManagedGit(sourceRoot,temporary.root),before=await inventory(sourceRoot);
    await assertConversationOperationsSettled(before.files,file=>file.source);
    const metadata={format:'studio-profile/1',profileDataVersion,createdAt:new Date().toISOString(),sourceDataPath:sourceRoot,sourceDataRoots:[...new Set([sourceRoot,path.resolve(data)])],...(validDigest(machineFingerprint)?{sourceMachine:machineFingerprint}:{}),runtimeDigest:await runtimeDigest(),git:{repos:git.repos,worktrees:git.worktrees},excluded:['native configuration/authentication bindings','logs and downloadable npm cache']};
    const result=await writeBackupArchive({destination:request.destination,password:request.password,files:[...before.files,...git.files],directories:before.directories,metadata,confirmSource:async()=>{if((await inventory(sourceRoot)).fingerprint!==before.fingerprint)throw Error('备份期间资料目录变化，未确认此归档');}});
    return {...result,worktrees:git.worktrees.length,encrypted:true,complete:true};
  }finally{await temporary.cleanup();}
}
async function inspect(request,sourceRoot){
  const archive=await readBackupArchive({source:request.source,password:request.password});let retained=false;
  try{
    const meta=archive.manifest.metadata;if(meta?.format!=='studio-profile/1'||typeof meta.sourceDataPath!=='string'||!path.isAbsolute(meta.sourceDataPath)||!/^[a-f0-9]{64}$/.test(meta.runtimeDigest)||!Array.isArray(meta.git?.repos)||!Array.isArray(meta.git?.worktrees))throw Error('不是完整资料快照');
    const sourceDataRoots=meta.sourceDataRoots===undefined?[meta.sourceDataPath]:meta.sourceDataRoots;
    if(!Array.isArray(sourceDataRoots)||sourceDataRoots.length<1||sourceDataRoots.length>2||sourceDataRoots[0]!==meta.sourceDataPath||sourceDataRoots.some(root=>typeof root!=='string'||root.length>32768||!path.isAbsolute(root)||root.includes('\0')))throw Error('归档来源路径拼写无效');
    for(const file of archive.manifest.files){const key=normalized(file.path);if(key.startsWith('git/'))continue;if(!key.startsWith('data/'))throw Error('归档含未登记的资料类别');const name=key.slice(5);if(excluded.has(name.split('/')[0])||name==='desktop-worktrees/disabled-hooks'||name.startsWith('desktop-agent-homes/')&&!homeHistory(name)||/^repos\/[^/]+\/(bare\.git|cache)(\/|$)/.test(name)||path.posix.basename(name)==='.git')throw Error('归档包含原生绑定或不支持的资料');}
    if(meta.sourceMachine!==undefined&&!validDigest(meta.sourceMachine))throw Error('归档的机器标识无效');
    const currentRuntime=await runtimeDigest(),sameProfile=pathKey(path.resolve(meta.sourceDataPath))===pathKey(sourceRoot)&&(meta.sourceMachine===undefined||meta.sourceMachine===machineFingerprint),sameRuntime=meta.runtimeDigest===currentRuntime;
    const migrating=!sameProfile||request.migrate===true;
    const restoreCompatible=meta.profileDataVersion===undefined
      ? sameRuntime||supportedSourceRuntimes.has(meta.runtimeDigest)
      : meta.profileDataVersion===profileDataVersion;
    const stagedProfile=path.join(archive.root,'data'),stage=path.dirname(archive.root);
    const summary={createdAt:meta.createdAt,files:archive.manifest.files.length,bytes:archive.manifest.files.reduce((sum,file)=>sum+file.size,0),worktrees:meta.git.worktrees?.length,sameProfile,sameRuntime,restoreCompatible,archiveSha256:archive.sha256,activationAllowed:false};
    let migration;
    if(migrating&&restoreCompatible){
      const {readAgentStudioRestoredProjects}=await stagedSdk(stagedProfile);
      const projects=await readAgentStudioRestoredProjects();
      summary.externalProjects=[...new Map(projects.filter(row=>!sourceDataRoots.some(root=>scope(root,row.rootPath))).map(row=>[pathKey(row.rootPath),row.rootPath])).values()].sort();
      if(request.action!=='inspect')migration=await resolveExternalMappings(request,summary,[...sourceDataRoots,sourceRoot,stage]);
    }
    if(request.action==='inspect')return summary;
    if(!restoreCompatible)throw Error('此备份的资料格式尚未支持恢复，未替换现有资料');
    await assertConversationOperationsSettled(archive.manifest.files,file=>path.join(archive.root,file.path));
    await restoreManagedGit(path.join(archive.root,'data'),archive.root,meta.git);
    await writeFile(path.join(stage,'stage.json'),JSON.stringify({version:2,gitLayout:'relative-worktrees-v1',sourceDataPath:sourceRoot,sourceDataRoots,...(migration?{archivedDataPath:meta.sourceDataPath,externalDestinations:migration.destinations}:{}),registeredWorktrees:meta.git.worktrees.map(row=>row.path),runtimeDigest:currentRuntime,archiveSha256:summary.archiveSha256,state:'verified-not-active',activationAllowed:false}),{flag:'wx',mode:0o600});retained=true;
    if(['prepare','prepare-summary'].includes(request.action)){
      if(meta.git.worktrees.some(row=>row.layout==='core'))throw Error('Core Git 工作树已备份并暂存，但会话准备尚未支持该布局');
      const {prepareAgentStudioRestoredSessions}=await stagedSdk(stagedProfile);
      const preparation=await prepareAgentStudioRestoredSessions(async(records,context)=>({workflows:await prepareRestoredDesktopWorkflows({dataDir:stagedProfile,records,context,externalMappings:migration?.mapped}),nativeHistories:await retirePrivateHistories(stagedProfile,records)}),sourceRoot);
      if(request.action==='prepare-summary'){
        const review=preparation.executionReview,workflows=preparation.desktopWorkflows;
        return {...summary,gitLayout:'relative-worktrees-v1',stagedProfile,copyId:path.basename(stage),state:'session-controls-retired',restorationId:preparation.id,activationAllowed:false,executionPreparationComplete:false,
          review:{verified:review.verified,executionAllowed:false,sessions:review.sessions,pendingInputs:review.pendingInputs,queuedInputs:review.queuedInputs,goals:review.goals,pausedWorkflows:workflows.paused,unresolvedReferences:workflows.unresolved+workflows.orphans,pausedSchedules:preparation.schedules.reduce((sum,row)=>sum+row.paused,0),retiredOperations:preparation.operations.operations}};
      }
      return {...summary,gitLayout:'relative-worktrees-v1',stagedProfile,copyId:path.basename(stage),restorationId:preparation.id,state:'session-controls-retired',preparation,activationAllowed:false,executionPreparationComplete:false};
    }
    return {...summary,gitLayout:'relative-worktrees-v1',stagedProfile:path.join(archive.root,'data'),state:'verified-not-active'};
  }finally{if(!retained)await archive.cleanup();}
}
async function reviewPrepared(request,sourceRoot){
  const deciding=request?.action==='decide',allowed=deciding?['action','copyId','restorationId','sessionId','inputIndex','target','requestId','expectedIndexSha256','expectedRecordSha256','expectedDecisionSha256','choice','acknowledgeUnknownDelivery','tokenBudget']:['action','copyId','restorationId','sessionId','offset','inputIndex','textOffset','field'];
  if(!request||Object.keys(request).some(key=>!allowed.includes(key))||typeof request.copyId!=='string'||!/^agent-studio-archive-[A-Za-z0-9]{6}$/.test(request.copyId))throw Error('恢复审阅需要本软件准备的副本标识');
  const {action,copyId,...query}=request,stage=path.join(path.dirname(sourceRoot),copyId),stagedProfile=path.join(stage,'payload','data');
  for(const file of [stage,path.join(stage,'payload'),stagedProfile]){const stat=await lstat(file);if(!stat.isDirectory()||stat.isSymbolicLink()||(await realpath(file)).toLowerCase()!==file.toLowerCase())throw Error('恢复副本归属变化，未跟随链接');}
  const expected={sourceDataPath:sourceRoot,runtimeDigest:await runtimeDigest()};
  process.env.LODY_DATA_DIR=stagedProfile;process.env.LODY_PLATFORM='local';process.env.LODY_LOCAL_RUNTIME_ID=runtimeId(stagedProfile);process.env.LODY_LOCKS_DIR=path.join(stagedProfile,'locks');process.env.LODY_E2E='0';
  const sdk=await import(pathToFileURL(path.join(runtime,'cli/agent-studio-client.js')).href);
  return {...await (deciding?sdk.decideAgentStudioRestoredExecution(query,expected):sdk.reviewAgentStudioRestoredExecution(query,expected)),copyId};
}
async function main(){
  if(!data||!path.isAbsolute(data))throw Error('资料维护需要主机提供独立目录');
  const stat=await lstat(data);if(!stat.isDirectory()||stat.isSymbolicLink())throw Error('资料根目录无效');const sourceRoot=await realpath(data);process.env.AGENT_STUDIO_PRIVATE_TEMP=path.dirname(sourceRoot);
  let text='';for await(const chunk of process.stdin){text+=chunk.toString('utf8');if(Buffer.byteLength(text)>65536)throw Error('维护请求过大');}
  let request;try{request=JSON.parse(text);}catch{throw Error('维护请求格式无效');}
  if(['review','decide'].includes(request?.action))return reviewPrepared(request,sourceRoot);
  if(['activate','rollback','activation-status'].includes(request?.action))return activation(request,sourceRoot);
  const mappingFields=request?.action==='inspect'?['migrate']:['prepare','prepare-summary'].includes(request?.action)?['migrate','archiveSha256','projectMappings']:[];
  if(!request||!['create','inspect','stage','prepare','prepare-summary'].includes(request.action)||Object.keys(request).some(key=>!['action','source','destination','password',...mappingFields].includes(key))||typeof request.password!=='string'||request.password.length>1024||request.migrate!==undefined&&typeof request.migrate!=='boolean')throw Error('不支持的资料维护请求');
  if(request.action!=='create'&&(typeof request.source!=='string'||!path.isAbsolute(request.source)))throw Error('请选择绝对备份文件路径');
  if(request.action!=='create')return inspect(request,sourceRoot);
  process.env.LODY_PLATFORM='local';process.env.LODY_LOCAL_RUNTIME_ID=runtimeId(data);process.env.LODY_E2E='0';process.env.LODY_LOCKS_DIR=path.join(data,'locks');
  const {withAgentStudioProfileLease}=await import(pathToFileURL(path.join(runtime,'cli/agent-studio-client.js')).href);
  return withAgentStudioProfileLease(()=>create(request,sourceRoot));
}
try{const result=await main();process.stdout.write(JSON.stringify({ok:true,result})+'\n');}catch(error){process.stderr.write(JSON.stringify({ok:false,error:error.message})+'\n');process.exitCode=1;}
