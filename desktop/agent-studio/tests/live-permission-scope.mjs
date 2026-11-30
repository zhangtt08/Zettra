import {lstat,realpath} from 'node:fs/promises';
import path from 'node:path';

// Explicit test policy, not a product auto-approval rule or an OS sandbox.
export async function livePermissionScope(item,{root,files,writeFiles=files,sessions=[],delegation=false,zcodeFiles=false}){
  const permission=item?.permissionRequest, scope=permission?._meta?.lodyPermissionScope;
  if(!scope||scope.version!==1||typeof permission.requestId!=='string'||scope.requestId!==permission.requestId)return;
  item=scope;
  if(delegation&&['read','other',undefined].includes(item.kind)&&['mcp__agentstudio__session_create_options','mcp__agentstudio__session_create_many'].includes(item.toolName))return 'private-delegation-tool';
  // The pinned ZCode adapter reports native file names and locations without an ACP kind.
  const kind=zcodeFiles&&[undefined,'other'].includes(item.kind)
    ? item.toolName==='Read'?'read':['Write','Edit'].includes(item.toolName)?'edit':item.kind
    : item.kind;
  if(['edit','read'].includes(kind)&&Array.isArray(item.locations)&&item.locations.length){
    const allowedFiles=kind==='edit'?writeFiles:files;
    const directory=await realpath(root);
    const paths=await Promise.all(item.locations.map(async location=>{
      try{
        if(typeof location.path!=='string')return false;
        const file=location.path.replace(/^\/([a-z])\//i,(_,drive)=>drive+':/');
        if(!path.isAbsolute(file))return false;
        let canonical;
        try{const stat=await lstat(file);if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1)return false;canonical=await realpath(file);}
        catch(error){if(error.code!=='ENOENT')throw error;canonical=path.join(await realpath(path.dirname(file)),path.basename(file));}
        const relative=path.relative(directory,canonical);
        return Boolean(relative&&!path.isAbsolute(relative)&&allowedFiles.includes(relative));
      }catch{return false;}
    }));
    if(paths.every(Boolean))return 'workspace-file';
  }
  if(!['read','other',undefined].includes(item?.kind)||item?.toolName!=='mcp__agentstudio__session_history')return;
  const input=item.historyRead;
  if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(key=>!['sessionId','limit'].includes(key))||typeof input.sessionId!=='string'||!sessions.includes(input.sessionId))return;
  if(input.limit!==undefined&&(!Number.isInteger(input.limit)||input.limit<1||input.limit>20))return;
  return 'task-history';
}
