import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, symlink, readdir, chmod, unlink, rmdir, open, utimes } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { ProjectReview } from '../runtime/project-review.mjs';

test('final integration recovery proves a real prefix, skips applied patches and preserves stale or unknown changes', async () => {
  const { review, root } = await fixture(), id = randomUUID(), workspace = await review.prepare('original', id, 2);
  const run = { id, ...workspace, graph: true, steps: [0, 1].map(() => ({ turnId: randomUUID(), phase: 'completed' })) };
  const originalIndex = await readFile(path.join(root, '.git/index'));
  for (const [index, lane] of run.lanes.entries()) { await writeFile(path.join(lane.path, `node-${index}.txt`), `result-${index}`); Object.assign(lane, await review.sealGraphNode(run, index)); }
  await review.command(run.review.path, ['apply', '--3way', '--index', review.graphPatchFile(run, 0)]);
  await review.command(run.review.path, ['read-tree', run.base]);
  const plan = await review.integrationPlan(run); assert.equal(plan.prefix, 1); assert.equal(plan.canContinue, true);
  await review.recoverIntegration(run, plan, 'continue', () => {});
  assert.equal(await readFile(path.join(run.review.path, 'node-0.txt'), 'utf8'), 'result-0');
  assert.equal(await readFile(path.join(run.review.path, 'node-1.txt'), 'utf8'), 'result-1');
  const finished = await review.integrationPlan(run); assert.equal(finished.prefix, 2);
  await writeFile(path.join(run.review.path, 'personal.txt'), 'preserve');
  await assert.rejects(review.recoverIntegration(run, finished, 'continue', () => {}), /已变化/);
  const dirty = await review.integrationPlan(run); assert.equal(dirty.canContinue, false);
  await assert.rejects(review.recoverIntegration(run, dirty, 'continue', () => {}), /前缀|人工|审阅/);
  const index = await readFile((await review.command(run.review.path, ['rev-parse', '--git-path', 'index'])).trim());
  await review.recoverIntegration(run, dirty, 'review', () => {});
  assert.equal(await readFile(path.join(run.review.path, 'personal.txt'), 'utf8'), 'preserve');
  assert.deepEqual(await readFile((await review.command(run.review.path, ['rev-parse', '--git-path', 'index'])).trim()), index);
  assert.deepEqual(await readFile(path.join(root, '.git/index')), originalIndex);
});

test('legacy final integration retains pinned results, corrupt originals and later worker edits', async () => {
  const { review, root } = await fixture(), id = randomUUID(), workspace = await review.prepare('original', id, 2);
  const run = { id, ...workspace, steps: [0, 1].map(() => ({ turnId: randomUUID(), phase: 'completed' })) }, originalIndex = await readFile(path.join(root, '.git/index'));
  for (const [index, lane] of run.lanes.entries()) await writeFile(path.join(lane.path, `legacy-${index}.txt`), `pinned-${index}`);
  const command = review.command.bind(review);let interrupted = false;
  review.command = async (cwd, args, ...rest) => { if (!interrupted && cwd === run.review.path && args[0] === 'apply' && args.at(-1).endsWith('worker-2.patch')) { interrupted = true;throw Error('Synthetic interrupted apply'); }return command(cwd,args,...rest); };
  assert.equal((await review.collect(run)).length, 1);review.command = command;
  await writeFile(path.join(run.lanes[0].path, 'legacy-0.txt'), 'later worker edit');
  const originalPatch = path.join(review.directory,id,'worker-2.patch');await writeFile(originalPatch,'CORRUPT_PRESERVED');
  const plan = await review.integrationPlan(run);assert.equal(plan.prefix,1);assert.ok(plan.proofs.every((row)=>row.source==='pinned'));
  await review.recoverIntegration(run,plan,'continue',()=>{});
  assert.equal(await readFile(path.join(run.review.path,'legacy-0.txt'),'utf8'),'pinned-0');assert.equal(await readFile(path.join(run.review.path,'legacy-1.txt'),'utf8'),'pinned-1');
  assert.equal(await readFile(originalPatch,'utf8'),'CORRUPT_PRESERVED');assert.equal(await readFile(path.join(run.lanes[0].path,'legacy-0.txt'),'utf8'),'later worker edit');
  assert.deepEqual(await readFile(path.join(root,'.git/index')),originalIndex);
});

test('conflicted final integration can only preserve its actual files and index for explicit review', async () => {
  const { review, root } = await fixture(), id = randomUUID(), workspace = await review.prepare('original', id, 2);
  const run = { id, ...workspace, steps: [0,1].map(()=>({turnId:randomUUID(),phase:'completed'})) };
  await writeFile(path.join(run.lanes[0].path,'base.txt'),'left\n');await writeFile(path.join(run.lanes[1].path,'base.txt'),'right\n');assert.equal((await review.collect(run)).length,1);
  const plan=await review.integrationPlan(run);assert.equal(plan.canContinue,false);assert.deepEqual(plan.unmerged,['base.txt']);
  const indexPath=(await review.command(run.review.path,['rev-parse','--git-path','index'])).trim(),index=await readFile(indexPath),file=await readFile(path.join(run.review.path,'base.txt'));
  await assert.rejects(review.recoverIntegration(run,plan,'continue',()=>{}),/前缀|审阅/);const conflicts=await review.recoverIntegration(run,plan,'review',()=>{});assert.equal(conflicts.length,1);
  assert.deepEqual(await readFile(indexPath),index);assert.deepEqual(await readFile(path.join(run.review.path,'base.txt')),file);assert.equal(await readFile(path.join(root,'base.txt'),'utf8'),'base\n');
});

test('interrupted dependency recovery recognizes a real prefix and preserves dirty unrelated files and original index', async () => {
  const { review, root } = await fixture(), id = randomUUID(), workspace = await review.prepare('original', id, 3);
  const run = { id, ...workspace, graph: true, steps: [[], [], [0, 1]].map((dependsOn) => ({ dependsOn, turnId: randomUUID(), phase: 'queued' })) };
  const originalIndex = await readFile(path.join(root, '.git/index'));
  for (const index of [0, 1]) { await writeFile(path.join(run.lanes[index].path, `node-${index}.txt`), `result-${index}`); Object.assign(run.lanes[index], await review.sealGraphNode(run, index)); run.steps[index].phase = 'completed'; }
  run.lanes[2].seedStatus = 'preparing';
  await review.command(run.lanes[2].path, ['apply', '--3way', '--index', review.graphPatchFile(run, 0)]);
  await review.command(run.lanes[2].path, ['read-tree', run.base]);
  const plan = await review.graphRecoveryPlan(run, 2); assert.equal(plan.prefix, 1); assert.notEqual(plan.indexTree, plan.currentTree);
  Object.assign(run.lanes[2], await review.recoverGraphNode(run, 2, plan, () => {}));
  assert.equal(await readFile(path.join(run.lanes[2].path, 'node-0.txt'), 'utf8'), 'result-0');
  assert.equal(await readFile(path.join(run.lanes[2].path, 'node-1.txt'), 'utf8'), 'result-1');
  run.lanes[2].seedStatus = 'preparing'; delete run.lanes[2].seedTree;
  assert.equal((await review.graphRecoveryPlan(run, 2)).prefix, 2);
  await writeFile(path.join(run.lanes[2].path, 'personal.txt'), 'preserve');
  await assert.rejects(review.graphRecoveryPlan(run, 2), /不匹配/);
  await assert.rejects(review.recoverGraphNode(run, 2, plan, () => {}), /已变化/);
  assert.equal(await readFile(path.join(run.lanes[2].path, 'personal.txt'), 'utf8'), 'preserve');
  assert.deepEqual(await readFile(path.join(root, '.git/index')), originalIndex);
});

test('sealing recovery uses pinned output, retains corrupt patch and later edits, and supports explicitly freezing current files', async () => {
  const { review, root } = await fixture(), id = randomUUID(), workspace = await review.prepare('original', id, 2);
  const run = { id, ...workspace, graph: true, steps: [[], [0]].map((dependsOn) => ({ dependsOn, turnId: randomUUID(), phase: 'sealing' })) };
  const originalIndex = await readFile(path.join(root, '.git/index'));
  await writeFile(path.join(run.lanes[0].path, 'a.txt'), 'pinned');
  const sealed = await review.sealGraphNode(run, 0);
  await writeFile(review.graphPatchFile(run, 0), 'corrupt preserved');
  await writeFile(path.join(run.lanes[0].path, 'a.txt'), 'later preserved');
  const plan = await review.graphRecoveryPlan(run, 0); assert.equal(plan.source, 'pinned'); assert.equal(plan.targetTree, sealed.resultTree);
  Object.assign(run.lanes[0], await review.recoverGraphNode(run, 0, plan, () => {}));
  assert.equal(run.lanes[0].recoveredPatch, true); assert.match((await review.graphPatch(run, 0)).toString(), /\+pinned/);
  assert.equal(await readFile(path.join(review.directory, id, `${run.steps[0].turnId}.patch`), 'utf8'), 'corrupt preserved');
  assert.equal(await readFile(path.join(run.lanes[0].path, 'a.txt'), 'utf8'), 'later preserved');
  run.steps[0].phase = 'completed'; run.steps[1].phase = 'queued'; run.lanes[1].seedTree = await review.seedGraphNode(run, 1);
  assert.equal(await readFile(path.join(run.lanes[1].path, 'a.txt'), 'utf8'), 'pinned');
  await writeFile(path.join(run.lanes[1].path, 'b.txt'), 'current'); run.steps[1].phase = 'sealing';
  const current = await review.graphRecoveryPlan(run, 1); assert.equal(current.source, 'current');
  Object.assign(run.lanes[1], await review.recoverGraphNode(run, 1, current, () => {}));
  assert.deepEqual(await review.collect(run), []);
  assert.equal(await readFile(path.join(run.review.path, 'a.txt'), 'utf8'), 'pinned');
  assert.equal(await readFile(path.join(run.review.path, 'b.txt'), 'utf8'), 'current');
  run.steps[0].phase = 'sealing'; await writeFile(review.graphPatchFile(run, 0), 'bad alternate preserved');
  await assert.rejects(review.graphRecoveryPlan(run, 0), /两个补丁/);
  assert.equal(await readFile(review.graphPatchFile(run, 0), 'utf8'), 'bad alternate preserved');
  assert.deepEqual(await readFile(path.join(root, '.git/index')), originalIndex);
});

test('diamond graph seeds immutable ancestors once and collects each node contribution without duplicating inherited files', async () => {
  const { review, root } = await fixture(), id = randomUUID(), workspace = await review.prepare('original', id, 4);
  const run = { id, ...workspace, graph: true, steps: [[],[0],[0],[1,2]].map((dependsOn) => ({ dependsOn, turnId: randomUUID() })) };
  const index = await readFile(path.join(root, '.git/index'));
  const complete = async (node, name, content) => {
    run.lanes[node].seedTree = node ? await review.seedGraphNode(run, node) : run.base;
    await writeFile(path.join(run.lanes[node].path, name), content);
    Object.assign(run.lanes[node], await review.sealGraphNode(run, node));
  };
  await complete(0, 'shared.txt', 'ancestor\n'); await complete(1, 'left.txt', 'left\n'); await complete(2, 'right.txt', 'right\n');
  assert.ok(!(await review.graphPatch(run, 1)).toString().includes('shared.txt'));
  await writeFile(path.join(run.lanes[0].path, 'shared.txt'), 'late unconfirmed edit');
  await complete(3, 'final.txt', 'combined\n');
  assert.equal(await readFile(path.join(run.lanes[3].path, 'shared.txt'), 'utf8'), 'ancestor\n');
  assert.equal(await readFile(path.join(run.lanes[3].path, 'left.txt'), 'utf8'), 'left\n');
  assert.equal(await readFile(path.join(run.lanes[3].path, 'right.txt'), 'utf8'), 'right\n');
  await assert.rejects(review.collect({ ...run, review: run.lanes[1] }), /归属不匹配/);
  assert.deepEqual(await review.collect(run), []);
  for (const file of ['shared.txt','left.txt','right.txt','final.txt']) assert.ok((await readFile(path.join(run.review.path, file))).length);
  await writeFile(path.join(review.directory, id, `${run.steps[0].turnId}.patch`), 'corrupt'); await assert.rejects(review.graphPatch(run, 0), /已变化/);
  assert.deepEqual(await readFile(path.join(root, '.git/index')), index); assert.equal((await review.command(root, ['rev-parse','HEAD'])).trim(), run.base);
});

test('local delivery restores the exact accepted binary tree and preserves receipts, original files and index', async () => {
  const { review, root, directory } = await fixture(), id = randomUUID(), workspace = await review.prepare('original', id, 2);
  const turnId = randomUUID(), step = (configId) => ({ configId, sessionId: randomUUID(), turnId: randomUUID() });
  const run = { id, ...workspace, steps: [step('one'), step('two')], reviewer: { ...step('reviewer'), turnId } }, index = await readFile(path.join(root, '.git/index'));
  await writeFile(path.join(workspace.review.path, '成果.txt'), 'Chinese result\n');
  await writeFile(path.join(workspace.review.path, 'binary.bin'), Buffer.from([0, 255, 1, 128]));
  await writeFile(path.join(workspace.review.path, 'legacy.txt'), Buffer.from([0xd6, 0xd0, 0xce, 0xc4, 10]));
  await unlink(path.join(workspace.review.path, 'base.txt'));
  const audit = await review.audit(run); run.acceptance = { tree: audit.tree, turnId };
  const deliveryId = randomUUID(), sources = [...run.steps, run.reviewer].map((entry) => ({ ...entry, truncated: true }));
  const result = await review.deliver(run, deliveryId, audit.tree, 'VISIBLE_REPORT\n（已截断）', sources);
  const manifest = JSON.parse(await readFile(path.join(result.folder, 'manifest.json'), 'utf8'));
  assert.equal(manifest.tree, audit.tree); assert.deepEqual(manifest.sources, sources);
  await review.command(workspace.lanes[0].path, ['apply', '--index', '--binary', path.join(result.folder, 'changes.patch')]);
  assert.equal((await review.command(workspace.lanes[0].path, ['write-tree'])).trim(), audit.tree);
  assert.deepEqual(await review.deliver(run, deliveryId, audit.tree, 'DO_NOT_OVERWRITE', sources), result);
  const historical = structuredClone(run); historical.reviewHistory = [historical.reviewer]; historical.reviewer = { ...historical.reviewer, turnId: randomUUID() }; delete historical.acceptance;
  const reader = new ProjectReview({ dataDir: review.data, projects: review.projects, addProject: review.addProject, git: 'must-not-execute-git' });
  assert.deepEqual(await reader.delivery(historical, deliveryId), result);
  const listed = await reader.deliveries(historical); assert.equal(listed.entries[0].deliveryId, deliveryId); assert.equal(listed.entries[0].turnId, turnId);
  await assert.rejects(reader.delivery({ ...historical, id: randomUUID() }, deliveryId), /已保留/);
  const partialId = randomUUID(); await mkdir(path.join(review.directory, id, 'deliveries', partialId));
  const unknownId = randomUUID(), unknownFolder = path.join(review.directory, id, 'deliveries', unknownId); await mkdir(unknownFolder);
  await writeFile(path.join(unknownFolder, 'manifest.json'), JSON.stringify({ ...manifest, id: unknownId, sources: sources.map((row) => ({ ...row, turnId: randomUUID() })) }));
  const withPartial = await reader.deliveries(historical);
  assert.equal(withPartial.entries.find((entry) => entry.deliveryId === deliveryId).error, undefined);
  assert.ok(withPartial.entries.find((entry) => entry.deliveryId === partialId).error);
  assert.ok(withPartial.entries.find((entry) => entry.deliveryId === unknownId).error);
  await assert.rejects(reader.delivery(historical, unknownId), /来源不匹配/);
  await writeFile(path.join(result.folder, 'report.md'), 'corrupt');
  await assert.rejects(reader.delivery(historical, deliveryId), /校验失败/);
  await assert.rejects(review.deliver(run, deliveryId, audit.tree, 'new report', sources), /已保留/);
  assert.equal(await readFile(path.join(result.folder, 'report.md'), 'utf8'), 'corrupt');
  const linked = randomUUID(), outside = path.join(directory, 'unrelated'); await mkdir(outside); await writeFile(path.join(outside, 'sentinel'), 'preserved');
  await symlink(outside, path.join(review.directory, id, 'deliveries', linked), 'junction');
  await assert.rejects(review.deliver(run, linked, audit.tree, 'report', sources), /已保留/);
  assert.deepEqual(await readdir(outside), ['sentinel']);
  await writeFile(path.join(workspace.review.path, 'later.txt'), 'later change');
  await assert.rejects(review.deliver(run, randomUUID(), audit.tree, 'stale', sources), /已变化/);
  assert.deepEqual(await readFile(path.join(root, '.git/index')), index);
  assert.equal(await readFile(path.join(root, 'base.txt'), 'utf8'), 'base\n');
  assert.equal((await review.command(root, ['rev-list', '--count', 'HEAD'])).trim(), '1');
});

async function fixture() {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'studio-project-review-'));
  const root = path.join(directory, 'project'); await mkdir(root);
  const projects = [{ id: 'original', path: root, name: 'Synthetic project' }];
  const review = new ProjectReview({ dataDir: path.join(directory, 'data'), projects: async () => projects,
    addProject: async ({ path: directory }) => { projects.push({ id: randomUUID(), path: directory }); return projects; } });
  await review.command(root, ['init']);
  await review.command(root, ['config', 'user.name', 'Synthetic fixture']); await review.command(root, ['config', 'user.email', 'fixture@invalid.local']);
  await review.command(root, ['config', 'core.autocrlf', 'false']);
  await writeFile(path.join(root, 'base.txt'), 'base\n');
  await writeFile(path.join(root, '.gitattributes'), '*.txt filter=synthetic\n');
  await review.command(root, ['add', '.']); await review.command(root, ['commit', '-m', 'Synthetic baseline']);
  return { review, directory, root, projects };
}
test('project preview is registered, bounded and never follows junctions or traversal', async () => {
  const { review, directory, root } = await fixture();
  const originalIndex = await readFile(path.join(root, '.git/index'));
  await utimes(path.join(root, 'base.txt'), new Date(0), new Date(0));
  await review.request({ action: 'changes', projectId: 'original' });
  assert.deepEqual(await readFile(path.join(root, '.git/index')), originalIndex);
  await writeFile(path.join(root, '内容.txt'), '<script>synthetic</script>'); await writeFile(path.join(root, 'binary.bin'), Buffer.from([0, 1]));
  await writeFile(path.join(root, 'large.txt'), 'a'.repeat(1024 * 1024 + 1));
  assert.equal((await review.request({ action: 'read', projectId: 'original', file: '内容.txt' })).text, '<script>synthetic</script>');
  assert.equal((await review.request({ action: 'read', projectId: 'original', file: 'binary.bin' })).binary, true);
  assert.equal((await review.request({ action: 'read', projectId: 'original', file: 'large.txt' })).binary, true);
  await assert.rejects(review.request({ action: 'read', projectId: 'foreign', file: 'base.txt' }));
  for (const file of ['../outside', '.git/config', 'base.txt:stream', 'C:/Windows/win.ini']) await assert.rejects(review.request({ action: 'read', projectId: 'original', file }));
  await mkdir(path.join(directory, 'outside')); await writeFile(path.join(directory, 'outside/private.txt'), 'untouched');
  await symlink(path.join(directory, 'outside'), path.join(root, 'junction'), 'junction');
  await assert.rejects(review.request({ action: 'read', projectId: 'original', file: 'junction/private.txt' }));
  assert.ok(!(await review.request({ action: 'list', projectId: 'original' })).files.some((row) => row.name === '.git'));
  await writeFile(path.join(root, 'base.txt'), 'changed\n');
  assert.match((await review.request({ action: 'diff', projectId: 'original', file: 'base.txt' })).text, /\+changed/);
  assert.ok((await review.request({ action: 'changes', projectId: 'original' })).files.some((row) => row.file === '内容.txt'));
  await assert.rejects(review.existingParent(path.join(directory, 'missing-root'), 'nested/file.txt'), { code: 'ENOENT' });
});
test('detached worktrees combine complete binary and untracked patches without commits, hooks or original mutations', async () => {
  const { review, root } = await fixture();
  for (const [key, value] of [['clean', 'exit 91'], ['smudge', 'exit 92'], ['process', 'exit 93'], ['required', 'true']]) await review.command(root, ['config', `filter.synthetic.${key}`, value]);
  await writeFile(path.join(root, 'base.txt'), 'original dirty edit\n'); await writeFile(path.join(root, 'personal.txt'), 'preserved');
  const before = await review.command(root, ['status', '--porcelain=v1', '-z']);
  const originalIndex = await readFile(path.join(root, '.git/index'));
  // If host checkout accidentally executes a hook, the test fails by its sentinel.
  const hook = path.join(root, '.git/hooks/post-checkout'); await writeFile(hook, '#!/bin/sh\nprintf BAD > "$1"\nexit 1\n'); await chmod(hook, 0o755);
  const id = randomUUID(), workspace = await review.prepare('original', id, 2);
  assert.equal(workspace.dirty, true); assert.equal(await readFile(path.join(workspace.lanes[0].path, 'base.txt'), 'utf8'), 'base\n');
  await writeFile(path.join(workspace.lanes[0].path, 'a.txt'), 'first branch\n');
  await writeFile(path.join(workspace.lanes[1].path, 'b.bin'), Buffer.from([0, 2, 3, 255]));
  await writeFile(path.join(workspace.lanes[1].path, 'legacy.txt'), Buffer.from([0xd6, 0xd0, 0xce, 0xc4, 10]));
  assert.deepEqual(await review.collect({ id, ...workspace }), []);
  assert.equal(await readFile(path.join(workspace.review.path, 'a.txt'), 'utf8'), 'first branch\n');
  assert.deepEqual(await readFile(path.join(workspace.review.path, 'b.bin')), Buffer.from([0, 2, 3, 255]));
  assert.deepEqual(await readFile(path.join(workspace.review.path, 'legacy.txt')), Buffer.from([0xd6, 0xd0, 0xce, 0xc4, 10]));
  assert.equal(await review.command(root, ['status', '--porcelain=v1', '-z']), before);
  assert.deepEqual(await readFile(path.join(root, '.git/index')), originalIndex);
  assert.equal((await review.command(root, ['rev-list', '--count', 'HEAD'])).trim(), '1');
  assert.equal((await review.command(workspace.review.path, ['rev-parse', 'HEAD'])).trim(), workspace.base);
  assert.equal((await readdir(path.join(review.directory, id))).filter((name) => name.endsWith('.patch')).length, 2);
});
test('conflicts retain every branch patch and never overwrite the original', async () => {
  const { review, root } = await fixture(), id = randomUUID(), workspace = await review.prepare('original', id, 2);
  await writeFile(path.join(workspace.lanes[0].path, 'base.txt'), 'left\n'); await writeFile(path.join(workspace.lanes[1].path, 'base.txt'), 'right\n');
  const conflicts = await review.collect({ id, ...workspace }); assert.equal(conflicts.length, 1); assert.equal(conflicts[0].step, 2);
  assert.equal(await readFile(path.join(root, 'base.txt'), 'utf8'), 'base\n');
  assert.match(await readFile(path.join(workspace.review.path, 'base.txt'), 'utf8'), /<<<<<<<[\s\S]*left[\s\S]*right/);
  assert.match(await readFile(path.join(review.directory, id, 'worker-2.patch'), 'utf8'), /\+right/);
  const run = { id, ...workspace };
  const unresolved = await review.audit(run); assert.deepEqual(unresolved.unmerged, ['base.txt']);
  await writeFile(path.join(workspace.review.path, 'base.txt'), 'resolved\n'); await review.command(workspace.review.path, ['add', 'base.txt']);
  const resolved = await review.audit(run); assert.equal(resolved.unmerged.length, 0); assert.notEqual(resolved.tree, unresolved.tree);
  await review.retainAcceptance(run, resolved.tree);
  await writeFile(path.join(workspace.review.path, 'base.txt'), 'later edit\n'); assert.notEqual((await review.audit(run)).tree, resolved.tree);
  assert.equal(await review.command(workspace.review.path, ['show', `${resolved.tree}:base.txt`]), 'resolved\n');
});

test('baseline review includes committed changes and fully deleted directories without touching the live index', async () => {
  const { review, root } = await fixture();
  await mkdir(path.join(root, 'nested/deep'), { recursive: true }); await writeFile(path.join(root, 'nested/deep/old.txt'), 'old\n');
  await review.command(root, ['add', '.']); await review.command(root, ['commit', '-m', 'Synthetic nested baseline']);
  const id = randomUUID(), workspace = await review.prepare('original', id, 2), run = { id, ...workspace };
  review.baseForProject = (projectId) => projectId === workspace.review.projectId ? workspace.base : undefined;
  await writeFile(path.join(workspace.review.path, 'committed.txt'), 'reviewer committed result\n');
  await review.command(workspace.review.path, ['add', '.']); await review.command(workspace.review.path, ['commit', '-m', 'Synthetic reviewer change']);
  await unlink(path.join(workspace.review.path, 'nested/deep/old.txt')); await rmdir(path.join(workspace.review.path, 'nested/deep')); await rmdir(path.join(workspace.review.path, 'nested'));
  const indexPath = (await review.command(workspace.review.path, ['rev-parse', '--git-path', 'index'])).trim(), index = await readFile(path.resolve(workspace.review.path, indexPath));
  const audit = await review.audit(run); assert.deepEqual(new Set(audit.files.map((row) => row.file)), new Set(['committed.txt', 'nested/deep/old.txt']));
  assert.deepEqual(await readFile(path.resolve(workspace.review.path, indexPath)), index);
  const changed = await review.request({ action: 'changes', projectId: workspace.review.projectId }); assert.equal(changed.base, workspace.base); assert.ok(changed.files.some((row) => row.file === 'committed.txt'));
  assert.match((await review.request({ action: 'diff', projectId: workspace.review.projectId, file: 'committed.txt' })).text, /\+reviewer committed result/);
  assert.match((await review.request({ action: 'diff', projectId: workspace.review.projectId, file: 'nested/deep/old.txt' })).text, /-old/);
  assert.equal(await readFile(path.join(root, 'nested/deep/old.txt'), 'utf8'), 'old\n');
  const marker = path.join(workspace.review.path, '.git'), savedMarker = await readFile(marker, 'utf8');
  const replaceMarker = async (value) => { const handle = await open(marker, 'r+'); try { await handle.truncate(0); await handle.writeFile(value); } finally { await handle.close(); } };
  try { await replaceMarker(`gitdir: ${path.join(root, '.git')}\n`); await assert.rejects(review.audit(run), /Git 工作区|工作区登记/); }
  finally { await replaceMarker(savedMarker); }
  assert.equal(await readFile(path.join(root, 'nested/deep/old.txt'), 'utf8'), 'old\n');
});
