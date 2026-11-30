// Read-only workflow check; it is not a database migration or activation permit.
import { lstat, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Parallel } from '../runtime/parallel.mjs';
import { Collaboration } from '../runtime/collaboration.mjs';

const version = (value) => {
  if (typeof value !== 'string' || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(value)) throw Error('目标版本格式无效');
  const result=value.split('.').map(Number);if(!result.every(Number.isSafeInteger))throw Error('目标版本格式无效');return result;
};
const older = (left,right) => { for(let i=0;i<3;i++){if(left[i]!==right[i])return left[i]<right[i];}return false; };
export async function inspectWorkflowCompatibility(dataDir, readerVersion) {
  const target=version(readerVersion);if(!path.isAbsolute(dataDir))throw Error('需要明确的绝对数据目录');
  const owner=new Parallel({dataDir,review:{directory:path.join(dataDir,'desktop-worktrees')},client:async()=>{throw Error('只读校验不得打开执行客户端');}});
  const relay=new Collaboration({dataDir,client:async()=>{throw Error('只读校验不得打开执行客户端');}}),fingerprints=[],observed=[];
  for(const [name,reader]of [['desktop-parallel.json',owner],['desktop-collaboration.json',relay]]){
    const file=path.join(dataDir,name);let bytes;
    try {
      if(!(await lstat(dataDir)).isDirectory())throw Error('invalid root');
      try {const stat=await lstat(file);if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.size>2*1024*1024)throw Error('invalid workflow');bytes=await readFile(file);if(bytes.length>2*1024*1024)throw Error('oversized workflow');}
      catch(error){if(error.code==='ENOENT')bytes=null;else throw error;}
      await reader.load();
      const current=await readFile(file).catch((error)=>{if(error.code==='ENOENT')return null;throw error;});
      if(bytes===null?current!==null:current===null||!bytes.equals(current))throw Error('changed');
      observed.push({file,bytes});
      fingerprints.push(bytes?createHash('sha256').update(bytes).digest('hex'):null);
    }catch{throw Error('无法校验工作流数据，未进行版本切换');}
  }
  for(const {file,bytes}of observed){const current=await readFile(file).catch(error=>{if(error.code==='ENOENT')return null;throw error;});if(bytes===null?current!==null:current===null||!bytes.equals(current))throw Error('无法校验工作流数据，未进行版本切换');}
  const requiring=owner.runs.filter((run)=>run.mergeContextDigest!==undefined||run.state==='merging'||run.resumeState==='merging'||run.state==='paused'&&run.resumeState===undefined&&run.reviewer.phase==='queued'&&run.steps.every((step)=>step.phase==='completed'));
  const restored=[...owner.runs,...relay.runs].filter(run=>run.restorePending!==undefined),minimumReaderVersion=restored.length?'0.25.0':requiring.length?'0.24.0':'0.23.0',satisfiesMinimumReader=!older(target,version(minimumReaderVersion));
  return {scope:'desktop-workflow-metadata-only',readerVersion,minimumReaderVersion,satisfiesMinimumReader,workflowCount:owner.runs.length+relay.runs.length,
    blockingWorkflows:[...(older(target,version('0.25.0'))?restored.map(run=>({id:run.id,reason:'恢复审阅约束需要0.25.0及以上读取器'})):[]),...(older(target,version('0.24.0'))?requiring.filter(run=>!run.restorePending).map(run=>({id:run.id,reason:'最终汇入恢复或其上下文需要0.24.0及以上版本'})):[])],
    fingerprint:fingerprints[0],relayFingerprint:fingerprints[1],
    limits:['仅检查接力/并行元数据最低读取版本；未验证其他数据库、外部Git依赖或备份恢复。','同版本开发构建也未验证；恢复准备仍要求归档维护运行时摘要匹配。','不切换版本、不启动引擎，也不授权实际迁移或回退。']};
}
if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url){
  try {if(process.argv.length!==4)throw Error('用法：check-data-compatibility.mjs <绝对数据目录> <目标版本>');const result=await inspectWorkflowCompatibility(process.argv[2],process.argv[3]);console.log(JSON.stringify(result,null,2));if(!result.satisfiesMinimumReader)process.exitCode=1;}
  catch(error){console.error(error.message);process.exitCode=1;}
}
