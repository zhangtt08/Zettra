import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ProjectContext, formatProjectContext } from '../runtime/project-context.mjs';

test('project contexts persist isolated fields, reject stale writes and preserve corrupt state', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'studio-project-context-')), owner = new ProjectContext(directory);
  const initial = await owner.get('one'), fields = { ...initial.fields, goal: '明确目标', constraints: '只改当前项目', decisions: 'VISIBLE_DECISION' };
  const saved = await owner.save('one', 0, fields); assert.equal(saved.revision, 1);
  const restarted = new ProjectContext(directory); assert.deepEqual(await restarted.get('one'), saved); assert.equal((await restarted.get('two')).revision, 0);
  await assert.rejects(restarted.save('one', 0, { ...fields, goal: 'stale' }), /版本已变化/);
  assert.deepEqual(await restarted.save('one', 0, fields), saved);
  await assert.rejects(restarted.save('one', 1, { ...fields, extra: 'unknown' }));
  assert.match(formatProjectContext(saved), /VISIBLE_DECISION/);
  await writeFile(owner.file, 'broken'); await assert.rejects(restarted.get('one')); assert.equal(await readFile(owner.file, 'utf8'), 'broken');
});
