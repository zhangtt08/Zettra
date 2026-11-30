import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, readdir } from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import os from 'node:os';
import { assertLocalCliComposition } from '../scripts/runtime-composition.mjs';

test('live acceptance requires an explicit flag before creating profile data',async()=>{
  const home=await mkdtemp(path.join(os.tmpdir(),'studio-live-guard-'));
  for(const file of ['shared-conversation-integration.mjs','live-graph-integration.mjs','live-parallel-integration.mjs'])await assert.rejects(promisify(execFile)(process.execPath,[fileURLToPath(new URL('./'+file,import.meta.url))],{env:{...process.env,HOME:home,USERPROFILE:home,LOCALAPPDATA:path.join(home,'local')},windowsHide:true,timeout:5000}),error=>error.stderr.includes('--live'));
  assert.deepEqual(await readdir(home),[]);
});

test('runtime admission follows a linked local selector and rejects cloud or orphan local chunks', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'studio-composition-'));
  const selector = (mode) => `function getCliPlatformKind() { return resolvePlatformKind("${mode}"); }`;
  try {
    await mkdir(path.join(dir, 'chunks'));
    await writeFile(path.join(dir, 'index.js'), selector('local'));
    await assertLocalCliComposition(dir);
    await writeFile(path.join(dir, 'index.js'), 'import { g as getCliPlatformKind } from "./chunks/host.js";');
    await writeFile(path.join(dir, 'chunks/host.js'), selector('local'));
    await assertLocalCliComposition(dir);
    await writeFile(path.join(dir, 'chunks/host.js'), selector('cloud'));
    await writeFile(path.join(dir, 'chunks/orphan.js'), selector('local'));
    await assert.rejects(assertLocalCliComposition(dir), /local source CLI/);
    await writeFile(path.join(dir, 'index.js'), 'import "./index.js";');
    await assert.rejects(assertLocalCliComposition(dir), /local source CLI/);
  } finally { assert.equal(path.dirname(dir),path.resolve(os.tmpdir())); assert.ok(path.basename(dir).startsWith('studio-composition-')); await rm(dir, { recursive: true, force: true }); }
});
