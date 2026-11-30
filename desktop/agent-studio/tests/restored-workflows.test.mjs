import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, realpath, cp, rename, rm, link, symlink, access } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID, createHash } from 'node:crypto';
import { prepareRestoredDesktopWorkflows } from '../runtime/restored-workflows.mjs';
import { Collaboration } from '../runtime/collaboration.mjs';
import { Parallel } from '../runtime/parallel.mjs';
import { ProjectReview } from '../runtime/project-review.mjs';
import { snapshotManagedGit, restoreManagedGit } from '../runtime/profile-git.mjs';

async function fixture(t) {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'studio-restored-workflows-'))), dataDir = path.join(root, 'data'), restorationId = randomUUID(), records = path.join(dataDir, 'desktop-restore-records', restorationId);
  await mkdir(records, { recursive: true });
  t.after(async () => { const target = await realpath(root); assert.equal(path.dirname(target).toLowerCase(), (await realpath(os.tmpdir())).toLowerCase()); assert.match(path.basename(target), /^studio-restored-workflows-/); await rm(target, { recursive: true, force: true }); });
  const relay = { id: randomUUID(), sessionId: randomUUID(), goal: 'Synthetic restore objective', projectId: 'original', steps: ['one','two'].map(configId => ({ configId, instruction: 'Synthetic preserved step', turnId: randomUUID(), phase: 'queued' })), index: 0, state: 'running', waiting: true, createdAt: 1 };
  const context = { restorationId, sourceRoots: [path.join(root, 'missing-source')], registeredWorktrees: [], projects: [{ workspaceId: 'workspace', machineId: 'machine', projectId: 'original', rootPath: path.join(root, 'original') }], sessions: [{ sessionId: relay.sessionId, projectId: 'original' }] };
  const options = { dataDir, records, context };
  const file = path.join(dataDir, 'desktop-collaboration.json');
  await writeFile(file, JSON.stringify({ version: 1, runs: [relay] }, null, 2));
  return { root, dataDir, records, relay, file, context, options };
}

async function gitFixture(t, alias = true) {
  const f = await fixture(t), source = path.join(f.root, 'source-data'), original = path.join(f.root, 'original'), extra = path.join(f.root, 'git-archive');
  await Promise.all([source, original, extra].map(folder => mkdir(folder)));
  const catalog = [{ id: 'original', path: original }];
  const owner = new ProjectReview({ dataDir: source, projects: async () => catalog, addProject: async ({ path: directory }) => { catalog.push({ id: 'private-' + catalog.length, path: directory }); return catalog; } });
  const git = (directory, ...args) => owner.command(directory, args);
  await git(original, 'init', '--quiet'); await git(original, 'config', 'user.name', 'Synthetic'); await git(original, 'config', 'user.email', 'fixture@invalid.local');
  await writeFile(path.join(original, 'base.txt'), 'PRESERVE_ORIGINAL'); await git(original, 'add', '.'); await git(original, 'commit', '-qm', 'Synthetic base');
  const originalIndex = await readFile(path.join(original, '.git/index')), id = randomUUID(), prepared = await owner.prepare('original', id, 2);
  const step = (configId, phase) => ({ configId, phase, sessionId: randomUUID(), turnId: randomUUID(), instruction: 'Synthetic preserved assignment' });
  const run = { id, goal: 'Synthetic interrupted integration', projectId: 'original', state: 'merging', base: prepared.base, steps: [step('one', 'completed'), step('two', 'completed')], reviewer: step('one', 'queued'), lanes: prepared.lanes, review: prepared.review };
  const aliasRoot = path.join(f.root, 'SOURCE~1');
  if (alias) for (const lane of [...run.lanes, run.review]) lane.path = path.join(aliasRoot, path.relative(source, lane.path));
  await writeFile(path.join(source, 'desktop-parallel.json'), JSON.stringify({ version: 1, runs: [run] }, null, 2));
  const frozen = path.join(source, 'desktop-worktrees', id, run.steps[0].turnId + '.input.json'); await writeFile(frozen, '{"text":"SYNTHETIC_ORIGINAL_SOURCE_REFERENCE"}');
  const snapshot = await snapshotManagedGit(source, extra);
  await cp(source, f.dataDir, { recursive: true, filter: file => path.basename(file) !== '.git' });
  await restoreManagedGit(f.dataDir, extra, snapshot);
  assert.equal(await realpath(source), source); assert.equal(path.dirname(path.join(f.root, 'preserved-source')), f.root);
  await rename(source, path.join(f.root, 'preserved-source'));
  f.context.sourceRoots = [source, aliasRoot];
  f.context.registeredWorktrees = snapshot.worktrees.map(row => row.path);
  f.context.projects.push(...[...run.lanes, run.review].map(lane => ({ workspaceId: 'workspace', machineId: 'machine', projectId: lane.projectId, rootPath: lane.path })));
  f.context.sessions.push(...[...run.steps, run.reviewer].map((item, index) => ({ sessionId: item.sessionId, projectId: [...run.lanes, run.review][index].projectId })));
  return { ...f, run, original, originalIndex, source, frozen: path.join(f.dataDir, path.relative(source, frozen)) };
}

test('restored relay retains exact source bytes and IDs, reopens paused, and normal restart cannot replay its old inputs', async t => {
  const f = await fixture(t), before = await readFile(f.file), result = await prepareRestoredDesktopWorkflows(f.options);
  assert.deepEqual(result, { files: 1, relays: 1, parallel: 0, paused: 1, orphans: 0, unresolved: 0, verified: true, relocations: [] });
  const saved = JSON.parse(await readFile(path.join(f.records, 'desktop-workflows.json'), 'utf8'));
  assert.deepEqual(Buffer.from(saved.files[0].base64, 'base64'), before); assert.equal(saved.files[0].sha256, createHash('sha256').update(before).digest('hex'));
  const owner = new Collaboration({ dataDir: f.dataDir, client: async () => assert.fail('Restored relay connected to an executor') });
  await owner.start();
  try { await owner.tick(); const run = owner.snapshot(f.relay.id).run; assert.equal(run.restorePending, f.context.restorationId); assert.equal(run.state, 'paused'); assert.equal(run.waiting, false); assert.equal(run.sessionId, f.relay.sessionId); assert.deepEqual(run.steps, f.relay.steps); await assert.rejects(owner.request({ action: 'resume', id: f.relay.id }), /恢复审阅/); }
  finally { await owner.stop(); }
});

test('real restored Git workspaces use authenticated source spellings without accessing missing sources, retain frozen files/index, and fence the old merge', async t => {
  const f = await gitFixture(t), result = await prepareRestoredDesktopWorkflows(f.options);
  assert.equal(result.relocations.length, 3); assert.equal(result.files, 2); assert.equal(result.parallel, 1); assert.equal(result.paused, 2); assert.equal(result.unresolved, 0);
  await assert.rejects(access(f.source), { code: 'ENOENT' });
  const review = new ProjectReview({ dataDir: f.dataDir }), owner = new Parallel({ dataDir: f.dataDir, review, client: async () => assert.fail('Restored parallel connected to an executor') });
  await owner.start();
  try {
    await owner.tick(); const run = owner.snapshot(f.run.id).run;
    assert.equal(run.state, 'paused'); assert.equal(run.resumeState, 'merging'); assert.equal(run.restorePending, f.context.restorationId); assert.deepEqual(run.steps, f.run.steps); assert.deepEqual(run.reviewer, f.run.reviewer);
    for (const [index, lane] of [...run.lanes, run.review].entries()) { assert.equal(lane.path, path.join(f.dataDir, 'desktop-worktrees', run.id, index === run.steps.length ? 'review' : `worker-${index + 1}`)); await review.workspace(lane.path); }
    await assert.rejects(owner.request({ action: 'resume', id: run.id }), /恢复审阅/);
    await assert.rejects(owner.request({ action: 'recoverMerge', id: run.id, expectedTurnId: run.reviewer.turnId, expectedDigest: 'a'.repeat(64), mode: 'continue' }), /恢复审阅/);
    assert.equal(await readFile(f.frozen, 'utf8'), '{"text":"SYNTHETIC_ORIGINAL_SOURCE_REFERENCE"}'); assert.deepEqual(await readFile(path.join(f.original, '.git/index')), f.originalIndex); assert.equal(await readFile(path.join(f.original, 'base.txt'), 'utf8'), 'PRESERVE_ORIGINAL');
  } finally { await owner.stop(); }
});

test('a source workflow changed while Git ownership is inspected is retained, not overwritten by the saved snapshot', async t => {
  const f = await gitFixture(t), newer = JSON.stringify({ version: 1, runs: [{ ...f.relay, state: 'paused', goal: 'NEWER_PRESERVED_EDIT' }] }), originalParallel = await readFile(path.join(f.dataDir, 'desktop-parallel.json'));
  const inspect = ProjectReview.prototype.workspace;
  t.mock.method(ProjectReview.prototype, 'workspace', async function(directory) { await inspect.call(this, directory); await writeFile(f.file, newer); });
  await assert.rejects(prepareRestoredDesktopWorkflows(f.options), /保存恢复记录期间变化/);
  assert.equal(await readFile(f.file, 'utf8'), newer); assert.deepEqual(await readFile(path.join(f.dataDir, 'desktop-parallel.json')), originalParallel);
  const saved = JSON.parse(await readFile(path.join(f.records, 'desktop-workflows.json'), 'utf8')); assert.ok(saved.files.some(file => Buffer.from(file.base64, 'base64').includes(Buffer.from('Synthetic restore objective'))));
});

for (const kind of ['foreign-session', 'source-is-stage', 'outside-records', 'bad-json', 'bad-version', 'hardlink', 'symlink', 'oversize', 'bad-utf8', 'existing-record']) test(`restore refuses ${kind} without changing the controller`, async t => {
  const f = await fixture(t);
  if (kind === 'foreign-session') f.context.sessions[0].projectId = 'other-project';
  if (kind === 'source-is-stage') f.context.sourceRoots = [f.dataDir];
  if (kind === 'outside-records') { f.options.records = path.join(f.root, 'other-records'); await mkdir(f.options.records); }
  if (kind === 'bad-json') await writeFile(f.file, '{');
  if (kind === 'bad-version') await writeFile(f.file, JSON.stringify({ version: 99, runs: [f.relay] }));
  if (kind === 'hardlink') await link(f.file, path.join(f.root, 'shared-controller'));
  if (kind === 'symlink') { const target = path.join(f.root, 'linked-controller'); await rename(f.file, target); await symlink(target, f.file, 'file'); }
  if (kind === 'oversize') await writeFile(f.file, Buffer.alloc(2 * 1024 * 1024 + 1, 32));
  if (kind === 'bad-utf8') await writeFile(f.file, Buffer.from([0xff,0x7b]));
  if (kind === 'existing-record') await writeFile(path.join(f.records, 'desktop-workflows.json'), 'PRESERVE_EXISTING_RECORD');
  const before = await readFile(f.file);
  await assert.rejects(prepareRestoredDesktopWorkflows(f.options));
  assert.deepEqual(await readFile(f.file), before);
  if (kind === 'existing-record') assert.equal(await readFile(path.join(f.records, 'desktop-workflows.json'), 'utf8'), 'PRESERVE_EXISTING_RECORD');
});

test('an empty staged profile creates no workflow or worktree and never connects an executor', async t => {
  const f = await fixture(t); await rm(f.file); f.context.sessions = []; f.context.projects = [];
  assert.deepEqual(await prepareRestoredDesktopWorkflows(f.options), { files: 0, relays: 0, parallel: 0, paused: 0, orphans: 0, unresolved: 0, verified: true, relocations: [] });
  for (const name of ['desktop-collaboration.json', 'desktop-parallel.json', 'desktop-worktrees']) await assert.rejects(access(path.join(f.dataDir, name)), { code: 'ENOENT' });
});
