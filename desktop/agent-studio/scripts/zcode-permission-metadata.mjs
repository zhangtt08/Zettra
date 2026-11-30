import {createHash} from 'node:crypto';

const expected='54cc9c2fed9f151427b14a61004620dc93f6a1a7f2460ca06ecfc8165501fc81';
export function zcodePermissionMetadata(source,version){
  if(version!=='0.76.2'||typeof source!=='string'||createHash('sha256').update(source).digest('hex')!==expected)throw Error('Unsupported ZCode permission adapter; review its metadata contract before packaging');
  const before='            toolCallId: params.toolCallId ?? "",\n            rawInput: params.input,';
  const after=before+'\n            ...(typeof toolName === "string" && toolName.length > 0 && toolName.length <= 200 ? { _meta: { lody: { toolName } } } : {}),';
  if(!source.includes(before))throw Error('ZCode permission patch target is missing');
  return '// Zettra modification (2026-10-30): publish canonical permission tool identity. Apache-2.0 notices retained.\n'+source.replace(before,after);
}
