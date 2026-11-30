import {createCipheriv,createDecipheriv,createHash,randomBytes,randomUUID,scrypt} from 'node:crypto';
import {promisify} from 'node:util';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createReadStream,createWriteStream} from 'node:fs';
import {open,mkdir,mkdtemp,readFile,writeFile,lstat,realpath,copyFile,rm,chmod} from 'node:fs/promises';
import {Transform} from 'node:stream';
import {pipeline,finished} from 'node:stream/promises';
import os from 'node:os';
import path from 'node:path';
import {safeProfilePath} from './profile-git.mjs';

const MAGIC=Buffer.from('AGENT-STUDIO-BACKUP\n'),derive=promisify(scrypt),MAX_BYTES=100*1024**3,MAX_FILES=100000,MAX_MANIFEST=16*1024*1024;
const executable=path.join(process.env.SystemRoot||'C:/Windows','System32/tar.exe');
const digest=async(file)=>{const hash=createHash('sha256');for await(const chunk of createReadStream(file))hash.update(chunk);return hash.digest('hex');};
const same=(left,right)=>left.ino===right.ino&&left.dev===right.dev&&left.size===right.size&&left.mtimeMs===right.mtimeMs&&left.ctimeMs===right.ctimeMs;
const passwordBytes=(value)=>{if(typeof value!=='string'||Buffer.byteLength(value)<8||Buffer.byteLength(value)>1024)throw Error('备份口令需为8至1024字节');return Buffer.from(value);};
async function keyFor(password,salt){const bytes=passwordBytes(password);try{return await derive(bytes,Buffer.from(salt,'hex'),32,{N:16384,r:8,p:1,maxmem:64*1024*1024});}finally{bytes.fill(0);}}
export async function createOwnedTemporaryDirectory(parent, prefix) {
  if (!['agent-studio-profile-', 'agent-studio-archive-'].includes(prefix)) throw Error('未知暂存目录类型');
  parent = await realpath(parent);
  const allocated = await mkdtemp(path.join(parent, prefix));
  if (path.dirname(allocated) !== parent || !path.basename(allocated).startsWith(prefix)) throw Error('暂存分配位置无效，未清理');
  // Windows may redirect a new child without changing its existing parent's spelling.
  const root = await realpath(allocated), identity = await lstat(root, { bigint: true });
  const matches = stat => stat.isDirectory() && !stat.isSymbolicLink() && stat.dev === identity.dev && stat.ino === identity.ino;
  if (path.basename(root) !== path.basename(allocated) || !matches(identity) || !matches(await lstat(allocated, { bigint: true }))) throw Error('暂存目录归属变化，未清理');
  return { root, async cleanup() {
    if (await realpath(allocated) !== root || await realpath(root) !== root || !matches(await lstat(allocated, { bigint: true })) || !matches(await lstat(root, { bigint: true }))) throw Error('暂存目录归属变化，未清理');
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  } };
}
function temporary() { return createOwnedTemporaryDirectory(process.env.AGENT_STUDIO_PRIVATE_TEMP || os.tmpdir(), 'agent-studio-archive-'); }
function tar(args,signal,cwd){const child=spawn(executable,args,{cwd,windowsHide:true,timeout:30*60*1000,signal,stdio:['ignore','pipe','pipe']});let failed=false;child.stderr.on('data',()=>{failed=true;});const exited=once(child,'exit');return {child,exited,async close(){if(child.exitCode===null){child.kill();await exited.catch(()=>{});}},async done(){const [code]=await exited;if(code!==0||failed)throw Error('系统归档工具未完成，原资料已保留');}};}
function manifestPaths(manifest){
  if(!manifest||manifest.version!==1||!Array.isArray(manifest.files)||!Array.isArray(manifest.directories)||manifest.files.length>MAX_FILES||manifest.directories.length>MAX_FILES)throw Error('备份目录清单无效');
  const paths=new Map();let size=0;
  const key=(name)=>name.replaceAll('\\','/').toLowerCase();
  for(const directory of manifest.directories){if(!safeProfilePath(directory)||paths.has(key(directory)))throw Error('备份目录路径无效');paths.set(key(directory),'directory');}
  for(const file of manifest.files){if(!file||!safeProfilePath(file.path)||paths.has(key(file.path))||!Number.isSafeInteger(file.size)||file.size<0||file.size>MAX_BYTES||!Number.isInteger(file.mode)||file.mode<0||file.mode>0o777||!/^[a-f0-9]{64}$/.test(file.sha256))throw Error('备份文件清单无效');paths.set(key(file.path),'file');size+=file.size;}
  if(size>MAX_BYTES)throw Error('备份资料超过100GiB，未截断内容');
  for(const name of paths.keys()){let parent=path.posix.dirname(name.replaceAll('\\','/'));while(parent!=='.'){if(paths.get(parent)==='file')throw Error('备份文件和目录冲突');parent=path.posix.dirname(parent);}}
  return size;
}

// System tar sees only ASCII staging names. Project names and secrets remain in the encrypted manifest.
export async function writeBackupArchive({destination,password,files,directories=[],metadata,signal,confirmSource}) {
  if(!Array.isArray(files)||files.length>MAX_FILES||!path.isAbsolute(destination))throw Error('备份位置或文件数量无效');
  const temporaryFiles=await temporary();let process,secret,output;
  try {
    const entries=[],sources=[];await mkdir(path.join(temporaryFiles.root,'files'));
    for(const [index,file]of files.entries()){
      if(!file||!safeProfilePath(file.path)||!path.isAbsolute(file.source))throw Error('备份源路径无效');
      const before=await lstat(file.source);if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||before.size>MAX_BYTES)throw Error('备份源包含链接或不支持的文件');
      const staged=path.join(temporaryFiles.root,'files',String(index).padStart(8,'0'));await copyFile(file.source,staged);
      if(!same(before,await lstat(file.source)))throw Error('备份期间源文件变化，请重试');
      entries.push({path:file.path,size:before.size,mode:before.mode&0o777,sha256:await digest(staged)});sources.push({file:file.source,stat:before});
    }
    const manifest={version:1,metadata,files:entries,directories},bytes=Buffer.from(JSON.stringify(manifest)),total=manifestPaths(manifest);
    if(bytes.length>MAX_MANIFEST)throw Error('备份目录清单过大，未截断内容');
    await writeFile(path.join(temporaryFiles.root,'manifest.json'),bytes,{flag:'wx',mode:0o600});
    await writeFile(path.join(temporaryFiles.root,'files.txt'),'manifest.json\n'+entries.map((_,index)=>'files/'+String(index).padStart(8,'0')).join('\n')+'\n',{flag:'wx',mode:0o600});
    const header={version:1,id:randomUUID(),salt:randomBytes(16).toString('hex'),iv:randomBytes(12).toString('hex'),manifestBytes:bytes.length,files:entries.length,bytes:total},encoded=Buffer.from(JSON.stringify(header)),length=Buffer.alloc(4);length.writeUInt32BE(encoded.length);const prefix=Buffer.concat([MAGIC,length,encoded]);
    secret=await keyFor(password,header.salt);const cipher=createCipheriv('aes-256-gcm',secret,Buffer.from(header.iv,'hex'));cipher.setAAD(prefix);let prefixed=false;const encodedHash=createHash('sha256').update(prefix);
    const framing=new Transform({transform(chunk,_encoding,callback){if(!prefixed){this.push(prefix);prefixed=true;}encodedHash.update(chunk);callback(null,chunk);},flush(callback){if(!prefixed)this.push(prefix);callback();}});
    process=tar(['-c','-f','-','--no-recursion','-T','files.txt'],signal,temporaryFiles.root);
    output=createWriteStream(destination,{flags:'wx',mode:0o600,flush:true});
    const work=await Promise.allSettled([pipeline(process.child.stdout,cipher,framing,output,{signal,end:false}),process.done()]);
    if(work.some(result=>result.status==='rejected'))throw Error('备份归档失败，原资料未替换；未完成文件已保留');
    for(const source of sources)if(!same(source.stat,await lstat(source.file)))throw Error('备份期间源文件变化，当前归档未确认');
    await confirmSource?.();const tag=cipher.getAuthTag();encodedHash.update(tag);await new Promise((resolve,reject)=>output.write(tag,error=>error?reject(error):resolve()));output.end();await finished(output,{cleanup:true});
    return {file:destination,sha256:encodedHash.digest('hex'),files:entries.length,bytes:total};
  } finally {output?.destroy();await process?.close();secret?.fill(0);await temporaryFiles.cleanup();}
}

// Authenticate before invoking the native parser. Extraction writes only prevalidated manifest paths via Node.
export async function readBackupArchive({source,password,signal}) {
  const temporaryFiles=await temporary();let file,process,secret;let retained=false;
  try {
    const stat=await lstat(source);if(!stat.isFile()||stat.isSymbolicLink()||stat.size>MAX_BYTES+512*1024*1024)throw Error('备份文件类型或大小无效');
    file=await open(source,'r');const start=Buffer.alloc(MAGIC.length+4);if((await file.read(start,0,start.length,0)).bytesRead!==start.length||!start.subarray(0,MAGIC.length).equals(MAGIC))throw Error('不是支持的Zettra备份');
    const length=start.readUInt32BE(MAGIC.length);if(length<2||length>4096)throw Error('备份头无效');const raw=Buffer.alloc(length);if((await file.read(raw,0,length,start.length)).bytesRead!==length)throw Error('备份头不完整');
    let header;try{header=JSON.parse(raw);}catch{throw Error('备份头无效');}
    if(header.version!==1||!/^[a-f0-9-]{36}$/.test(header.id)||!/^[a-f0-9]{32}$/.test(header.salt)||!/^[a-f0-9]{24}$/.test(header.iv)||!Number.isSafeInteger(header.manifestBytes)||header.manifestBytes<2||header.manifestBytes>MAX_MANIFEST||!Number.isSafeInteger(header.files)||header.files<0||header.files>MAX_FILES||!Number.isSafeInteger(header.bytes)||header.bytes<0||header.bytes>MAX_BYTES)throw Error('备份格式较新或头数据无效');
    const offset=start.length+length;if(stat.size<=offset+16)throw Error('备份没有完成');const tag=Buffer.alloc(16);await file.read(tag,0,16,stat.size-16);secret=await keyFor(password,header.salt);
    const decipher=createDecipheriv('aes-256-gcm',secret,Buffer.from(header.iv,'hex'));decipher.setAAD(Buffer.concat([start,raw]));decipher.setAuthTag(tag);
    const archive=path.join(temporaryFiles.root,'verified.tar');let decoded=0;const encodedHash=createHash('sha256').update(start).update(raw);
    const encoded=new Transform({transform(chunk,_encoding,callback){encodedHash.update(chunk);callback(null,chunk);}});
    const limit=new Transform({transform(chunk,_encoding,callback){decoded+=chunk.length;if(decoded>header.bytes+header.manifestBytes+(header.files+1)*2048+1024*1024)callback(Error('备份展开大小超出清单'));else callback(null,chunk);}});
    try{await pipeline(file.createReadStream({start:offset,end:stat.size-17}),encoded,decipher,limit,createWriteStream(archive,{flags:'wx',mode:0o600}),{signal});}catch{throw Error('备份口令错误、文件损坏或读取未完成');}
    encodedHash.update(tag);
    const payload=path.join(temporaryFiles.root,'payload');await mkdir(payload);process=tar(['-x','-O','-f','verified.tar'],signal,temporaryFiles.root);const iterator=process.child.stdout[Symbol.asyncIterator]();let buffered=Buffer.alloc(0);
    async function consume(count,accept){while(count>0){if(!buffered.length){const next=await iterator.next();if(next.done)throw Error('备份文件内容不完整');buffered=next.value;}const take=Math.min(count,buffered.length);await accept(buffered.subarray(0,take));buffered=buffered.subarray(take);count-=take;}}
    const parts=[];await consume(header.manifestBytes,async chunk=>parts.push(chunk));let manifest;try{manifest=JSON.parse(Buffer.concat(parts));}catch{throw Error('备份目录清单无法读取');}
    if(manifestPaths(manifest)!==header.bytes||manifest.files.length!==header.files)throw Error('备份清单与头数据不匹配');
    for(const directory of manifest.directories)await mkdir(path.join(payload,directory),{recursive:true});
    for(const entry of manifest.files){const target=path.join(payload,entry.path);await mkdir(path.dirname(target),{recursive:true});const output=await open(target,'wx',0o600),hash=createHash('sha256');try{await consume(entry.size,async chunk=>{hash.update(chunk);let offset=0;while(offset<chunk.length){const written=await output.write(chunk,offset,chunk.length-offset);if(!written.bytesWritten)throw Error('恢复文件写入未完成');offset+=written.bytesWritten;}});}finally{await output.close();}if(hash.digest('hex')!==entry.sha256)throw Error('备份文件摘要不匹配');await chmod(target,entry.mode);}
    if(buffered.length||!(await iterator.next()).done)throw Error('备份包含未登记的内容');await process.done();retained=true;
    return {root:payload,manifest,sha256:encodedHash.digest('hex'),cleanup:temporaryFiles.cleanup};
  } finally {await process?.close();await file?.close();secret?.fill(0);if(!retained)await temporaryFiles.cleanup();}
}
