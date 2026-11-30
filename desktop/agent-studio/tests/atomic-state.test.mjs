import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rename, readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { writeState } from '../runtime/atomic-state.mjs';
test('temporary sharing violations retry replacement without removing old state; permanent failures preserve it', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'studio-atomic-state-')), file = path.join(directory, 'state.json');
  await writeFile(file, 'original'); let attempts = 0;
  await writeState(file, 'updated', { replace: async (source, destination) => {
    if (++attempts < 3) { assert.equal(await readFile(file, 'utf8'), 'original'); throw Object.assign(Error('sharing'), { code: 'EPERM' }); }
    await rename(source, destination);
  }, wait: async () => {} });
  assert.equal(await readFile(file, 'utf8'), 'updated');
  await assert.rejects(writeState(file, 'lost', { replace: async () => { throw Object.assign(Error('full'), { code: 'ENOSPC' }); }, wait: async () => {} }));
  assert.equal(await readFile(file, 'utf8'), 'updated'); assert.deepEqual(await readdir(directory), ['state.json']);
});
