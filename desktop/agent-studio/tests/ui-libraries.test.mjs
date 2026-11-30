import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { stageUiLibraries } from '../scripts/ui-libraries.mjs';
test('the actual pinned UI modules are copied byte-for-byte with their complete notices', async () => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const target = await mkdtemp(path.join(os.tmpdir(), 'studio-ui-libraries-'));
  try {
    const notices = await stageUiLibraries(root,target);
    const manifest=JSON.parse(await readFile(path.join(target,'vendor/manifest.json'),'utf8'));
    assert.deepEqual(manifest.map((row)=>[row.name,row.version]),[['marked','18.1.1'],['dompurify','3.4.17']]);
    const baseline=JSON.parse(await readFile(path.join(root,'open-source-baseline.json'),'utf8'));
    for (const row of manifest) {
      const actual=await readFile(path.join(target,'vendor',row.name+'.js'));
      assert.equal(createHash('sha256').update(actual).digest('hex'),row.sha256);
      const original=baseline.libraries.find((entry)=>entry.name===row.name);
      assert.deepEqual(actual,await readFile(path.join(root,'node_modules',row.name,original.module)));
    }
    assert.match(notices,/MarkedJS/);assert.match(notices,/Apache License/);assert.match(notices,/NextChat/);assert.match(notices,/Permission is hereby granted/);
  } finally { assert.equal(path.dirname(target),path.resolve(os.tmpdir()));await rm(target,{recursive:true,force:true}); }
});
