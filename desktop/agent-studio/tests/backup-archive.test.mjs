import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,link,stat,rename,symlink,lstat,access} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {writeBackupArchive,readBackupArchive,createOwnedTemporaryDirectory} from '../runtime/backup-archive.mjs';

test('temporary cleanup removes only its allocated directory and refuses replacements or junctions', async()=>{
  const fixture=await mkdtemp(path.join(os.tmpdir(),'studio-owned-temp-'));
  const ordinary=await createOwnedTemporaryDirectory(fixture,'agent-studio-profile-');
  await writeFile(path.join(ordinary.root,'owned.txt'),'OWNED');await ordinary.cleanup();
  await assert.rejects(access(ordinary.root),{code:'ENOENT'});

  const replaced=await createOwnedTemporaryDirectory(fixture,'agent-studio-archive-'),retained=replaced.root+'-retained';
  await writeFile(path.join(replaced.root,'owned.txt'),'OWNED');await rename(replaced.root,retained);
  await mkdir(replaced.root);await writeFile(path.join(replaced.root,'foreign.txt'),'PRESERVED_FOREIGN');
  await assert.rejects(replaced.cleanup(),/归属变化/);
  assert.equal(await readFile(path.join(replaced.root,'foreign.txt'),'utf8'),'PRESERVED_FOREIGN');
  assert.equal(await readFile(path.join(retained,'owned.txt'),'utf8'),'OWNED');

  const linked=await createOwnedTemporaryDirectory(fixture,'agent-studio-profile-'),saved=linked.root+'-retained';
  await writeFile(path.join(linked.root,'owned.txt'),'PRESERVED_LINK_TARGET');await rename(linked.root,saved);
  await symlink(saved,linked.root,process.platform==='win32'?'junction':'dir');
  await assert.rejects(linked.cleanup(),/归属变化/);
  assert.equal((await lstat(linked.root)).isSymbolicLink(),true);
  assert.equal(await readFile(path.join(saved,'owned.txt'),'utf8'),'PRESERVED_LINK_TARGET');
});

test('encrypted archive round-trips Unicode, binary/empty files and empty directories without native extraction writes',async()=>{
  const fixture=await mkdtemp(path.join(os.tmpdir(),'studio-archive-test-')),source=path.join(fixture,'普通🙂');await mkdir(source);
  await writeFile(path.join(source,'私有 内容.txt'),'ONLY_IN_ENCRYPTED_BACKUP_私有内容');await writeFile(path.join(source,'binary.bin'),Buffer.from([0,255,13,10,128]));await writeFile(path.join(source,'empty.txt'),'');
  const files=['私有 内容.txt','binary.bin','empty.txt'].map(name=>({path:'data/普通🙂/'+name,source:path.join(source,name)})),destination=path.join(fixture,'snapshot.asbackup'),password='fixture-only-password';
  const receipt=await writeBackupArchive({destination,password,files,directories:['data/empty'],metadata:{profile:'synthetic-only'}});assert.equal(receipt.files,3);assert.ok(receipt.bytes>0);
  assert.equal(receipt.sha256,(await import('node:crypto')).createHash('sha256').update(await readFile(destination)).digest('hex'));
  assert.equal((await readFile(destination)).includes(Buffer.from('ONLY_IN_ENCRYPTED_BACKUP_')),false);
  const restored=await readBackupArchive({source:destination,password});try{assert.equal(restored.sha256,receipt.sha256);assert.equal(restored.manifest.metadata.profile,'synthetic-only');for(const file of files)assert.deepEqual(await readFile(path.join(restored.root,file.path)),await readFile(file.source));assert.equal((await stat(path.join(restored.root,'data/empty'))).isDirectory(),true);}finally{await restored.cleanup();}
  await assert.rejects(readBackupArchive({source:destination,password:'wrong-password'}),/口令错误/);
  const tampered=path.join(fixture,'tampered.asbackup'),bytes=await readFile(destination);bytes[bytes.length-1]^=1;await writeFile(tampered,bytes);await assert.rejects(readBackupArchive({source:tampered,password}),/口令错误/);
});

test('archive creation rejects credential-like hard links and unsafe paths while preserving existing destinations',async()=>{
  const fixture=await mkdtemp(path.join(os.tmpdir(),'studio-archive-boundary-')),native=path.join(fixture,'native-auth.json'),linked=path.join(fixture,'linked.json'),ordinary=path.join(fixture,'ordinary.txt'),destination=path.join(fixture,'existing.asbackup'),password='fixture-only-password';await writeFile(native,'SYNTHETIC_NATIVE_SECRET');await link(native,linked);await writeFile(ordinary,'ORDINARY');await writeFile(destination,'PRESERVED_EXISTING');
  await assert.rejects(writeBackupArchive({destination:destination+'.new',password,files:[{path:'data/auth.json',source:linked}]}),/链接/);
  await assert.rejects(writeBackupArchive({destination:destination+'.new',password,files:[{path:'../native-auth.json',source:ordinary}]}),/路径/);
  await assert.rejects(writeBackupArchive({destination,password,files:[{path:'data/ordinary.txt',source:ordinary}]}),/归档失败/);
  assert.equal(await readFile(native,'utf8'),'SYNTHETIC_NATIVE_SECRET');assert.equal(await readFile(destination,'utf8'),'PRESERVED_EXISTING');
});

test('system archive operations support a Unicode and spaced temporary-directory path',async()=>{
  const fixture=await mkdtemp(path.join(os.tmpdir(),'studio-archive-unicode-')),temporary=path.join(fixture,'中文 临时🙂'),source=path.join(fixture,'source.txt'),destination=path.join(fixture,'snapshot.asbackup'),old={TEMP:process.env.TEMP,TMP:process.env.TMP};await mkdir(temporary);await writeFile(source,'UNICODE_TEMP');
  try{process.env.TEMP=temporary;process.env.TMP=temporary;await writeBackupArchive({destination,password:'synthetic-password',files:[{path:'data/test.txt',source}]});const restored=await readBackupArchive({source:destination,password:'synthetic-password'});try{assert.equal(await readFile(path.join(restored.root,'data/test.txt'),'utf8'),'UNICODE_TEMP');}finally{await restored.cleanup();}}
  finally{for(const [name,value]of Object.entries(old)){if(value===undefined)delete process.env[name];else process.env[name]=value;}}
});

test('an unconfirmed source never receives a valid archive authentication footer',async()=>{
  const fixture=await mkdtemp(path.join(os.tmpdir(),'studio-archive-unconfirmed-')),source=path.join(fixture,'source.txt'),destination=path.join(fixture,'partial.asbackup'),password='synthetic-password';await writeFile(source,'SOURCE');
  await assert.rejects(writeBackupArchive({destination,password,files:[{path:'data/source.txt',source}],confirmSource:async()=>{throw Error('source changed');}}),/source changed/);
  await assert.rejects(readBackupArchive({source:destination,password}),/口令错误|没有完成/);assert.equal(await readFile(source,'utf8'),'SOURCE');
});
