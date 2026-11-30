// Opt-in: Core repos/<repoId>/worktrees/<sessionId> backup and verified staging.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, readFile, writeFile, cp, rm } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { readBackupArchive } from '../runtime/backup-archive.mjs';

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), runtime = path.join(desktop, 'runtime-dist');
const git = path.join(process.env.ProgramFiles || 'C:/Program Files', 'Git/cmd/git.exe');
const fixture = await mkdtemp(path.join(os.tmpdir(), 'studio-core-test-')), data = path.join(fixture, 'data'), repo = path.join(fixture, 'repo');
const repoId = 'local---' + createHash('sha256').update('core-fixture-repo').digest('hex').slice(0, 12), sessionId = randomUUID();
const bare = path.join(data, 'repos', repoId, 'bare.git'), worktree = path.join(data, 'repos', repoId, 'worktrees', sessionId);
await Promise.all([mkdir(path.dirname(bare), { recursive: true }), mkdir(repo, { recursive: true })]);
const command = (cwd, args) => new Promise((resolve, reject) => {
  const child = spawn(git, ['--no-pager', '-c', 'core.longpaths=true', '-c', 'core.autocrlf=false', '-c', 'core.fsmonitor=false', ...args], { cwd, windowsHide: true });
  let stdout = '', stderr = '';
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  child.on('error', reject);
  child.on('exit', (code) => code === 0 ? resolve(stdout) : reject(Error('git failed: ' + args.join(' ') + ' ' + stderr)));
});
const hash = async (file) => createHash('sha256').update(await readFile(file)).digest('hex');
const checks = [];

try {
  await command(repo, ['init', '--quiet']);
  await command(repo, ['config', 'user.name', 'Synthetic']);
  await command(repo, ['config', 'user.email', 'fixture@invalid.local']);
  await command(repo, ['config', 'core.autocrlf', 'false']);
  await writeFile(path.join(repo, 'core.txt'), 'CORE_BASELINE\n');
  await writeFile(path.join(repo, 'keep.txt'), 'KEEP\n');
  await command(repo, ['add', '.']);
  await command(repo, ['commit', '-qm', 'baseline']);
  await command(fixture, ['clone', '--bare', repo, bare]);
  await command(bare, ['--git-dir=.', 'worktree', 'add', '--detach', worktree, 'HEAD']);
  await writeFile(path.join(worktree, 'core.txt'), 'CORE_DIRTY_EDIT\n');
  await writeFile(path.join(worktree, 'core-untracked.txt'), 'CORE_UNTRACKED\n');
  await writeFile(path.join(worktree, 'core-binary.bin'), Buffer.from([0, 255, 1, 254, 13, 10, 0]));

  const repo2 = path.join(fixture, 'repo2'), repo2Id = 'github---acme---demo';
  const bare2 = path.join(data, 'repos', repo2Id, 'bare.git'), worktree2 = path.join(data, 'repos', repo2Id, 'worktrees', randomUUID());
  await mkdir(repo2, { recursive: true });
  await command(repo2, ['init', '--quiet']);
  await command(repo2, ['config', 'user.name', 'Synthetic']);
  await command(repo2, ['config', 'user.email', 'fixture@invalid.local']);
  await command(repo2, ['config', 'core.autocrlf', 'false']);
  await writeFile(path.join(repo2, 'demo.txt'), 'DEMO_BASELINE' + String.fromCharCode(10));
  await command(repo2, ['add', '.']);
  await command(repo2, ['commit', '-qm', 'baseline']);
  await command(fixture, ['clone', '--bare', repo2, bare2]);
  await command(bare2, ['--git-dir=.', 'worktree', 'add', '--detach', worktree2, 'HEAD']);
  await writeFile(path.join(worktree2, 'demo.txt'), 'DEMO_DIRTY' + String.fromCharCode(10));

  const worktree1b = path.join(data, 'repos', repoId, 'worktrees', randomUUID());
  await command(bare, ['--git-dir=.', 'worktree', 'add', '--detach', worktree1b, 'HEAD']);
  await writeFile(path.join(worktree1b, 'core.txt'), 'SECOND_WORKTREE_DIRTY' + String.fromCharCode(10));
  await writeFile(path.join(worktree1b, 'second-untracked.txt'), 'SECOND_UNTRACKED' + String.fromCharCode(10));
  const cacheDir = path.join(data, 'repos', repoId, 'cache');
  await mkdir(cacheDir, { recursive: true });
  await writeFile(path.join(cacheDir, 'blob.tmp'), 'REGENERABLE_CACHE' + String.fromCharCode(10));

  const sourceFiles = ['core.txt', 'core-untracked.txt', 'core-binary.bin'];
  const before = {
    hashes: Object.fromEntries(await Promise.all(sourceFiles.map(async (file) => [file, await hash(path.join(worktree, file))]))),
    head: (await command(worktree, ['rev-parse', 'HEAD'])).trim(),
    status: await command(worktree, ['status', '--porcelain=v1', '-z']),
    index: await command(worktree, ['ls-files', '--stage', '-z']),
    refs: await command(bare, ['--git-dir=.', 'show-ref']),
  };

  const maintenance = async (request, dataDir = data) => {
    const child = spawn(path.join(runtime, 'node.exe'), [path.join(runtime, 'profile-backup.mjs')], { env: { ...process.env, LODY_DATA_DIR: dataDir }, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.stdin.end(JSON.stringify(request));
    const [code] = await once(child, 'exit');
    return { code, stdout: stdout.trim(), stderr: stderr.trim() };
  };

  const backup = path.join(fixture, 'core.asbackup');
  const created = await maintenance({ action: 'create', destination: backup, password: 'synthetic-core-layout' });
  assert.equal(created.code, 0, created.stderr);
  const createdResult = JSON.parse(created.stdout).result;
  assert.equal(createdResult.complete, true);
  assert.equal(createdResult.worktrees, 3);
  checks.push('a Core bare repository and its session worktree are archived instead of failing as unregistered Git data');

  const stagedReply = await maintenance({ action: 'stage', source: backup, password: 'synthetic-core-layout' });
  assert.equal(stagedReply.code, 0, stagedReply.stderr);
  const staged = JSON.parse(stagedReply.stdout).result;
  assert.equal(staged.state, 'verified-not-active');
  assert.equal(staged.gitLayout, 'relative-worktrees-v1');

  const stagedWorktree = path.join(staged.stagedProfile, 'repos', repoId, 'worktrees', sessionId), stagedBare = path.join(staged.stagedProfile, 'repos', repoId, 'bare.git');
  for (const file of sourceFiles) assert.equal(await hash(path.join(stagedWorktree, file)), before.hashes[file], file + ' changed');
  assert.equal(await command(stagedWorktree, ['status', '--porcelain=v1', '-z']), before.status);
  assert.equal((await command(stagedWorktree, ['rev-parse', 'HEAD'])).trim(), before.head);
  assert.equal(await command(stagedWorktree, ['ls-files', '--stage', '-z']), before.index);
  checks.push('dirty tracked, untracked text and untracked binary Core worktree files survive staging with the same HEAD, index entries and status');

  const common = await command(stagedWorktree, ['rev-parse', '--git-common-dir']);
  const commonPath = path.resolve(stagedWorktree, common.trim());
  assert.equal(commonPath.toLowerCase(), stagedBare.toLowerCase());
  assert.equal((await command(stagedWorktree, ['rev-parse', '--show-toplevel'])).trim().replaceAll('\\', '/').toLowerCase(), stagedWorktree.replaceAll('\\', '/').toLowerCase());
  assert.deepEqual(await command(stagedBare, ['--git-dir=.', 'show-ref']), before.refs);
  const stagedWorktree2 = path.join(staged.stagedProfile, 'repos', repo2Id, 'worktrees', path.basename(worktree2));
  assert.equal(await hash(path.join(stagedWorktree2, 'demo.txt')), await hash(path.join(worktree2, 'demo.txt')));
  assert.equal(await command(stagedWorktree2, ['status', '--porcelain=v1', '-z']), await command(worktree2, ['status', '--porcelain=v1', '-z']));
  assert.equal(path.resolve(stagedWorktree2, (await command(stagedWorktree2, ['rev-parse', '--git-common-dir'])).trim()).toLowerCase(), path.join(staged.stagedProfile, 'repos', repo2Id, 'bare.git').toLowerCase());
  checks.push('a second Core repository with a GitHub-derived id is archived and staged with the same relative ownership');
  const stagedWorktree1b = path.join(staged.stagedProfile, 'repos', repoId, 'worktrees', path.basename(worktree1b));
  assert.equal(await readFile(path.join(stagedWorktree1b, 'core.txt'), 'utf8'), 'SECOND_WORKTREE_DIRTY' + String.fromCharCode(10));
  assert.equal(await readFile(path.join(stagedWorktree1b, 'second-untracked.txt'), 'utf8'), 'SECOND_UNTRACKED' + String.fromCharCode(10));
  assert.equal(path.resolve(stagedWorktree1b, (await command(stagedWorktree1b, ['rev-parse', '--git-common-dir'])).trim()).toLowerCase(), stagedBare.toLowerCase());
  const topLevelOf = async (directory) => (await command(directory, ['rev-parse', '--show-toplevel'])).trim().replaceAll(String.fromCharCode(92), '/').toLowerCase();
  assert.notEqual(await topLevelOf(stagedWorktree1b), await topLevelOf(stagedWorktree));
  checks.push('a second worktree of the same Core repository is staged independently with its own top level');
  const cacheArchive = await readBackupArchive({ source: backup, password: 'synthetic-core-layout' });
  try {
    const names = cacheArchive.manifest.files.map((file) => file.path);
    assert.equal(names.some((name) => name.startsWith('data/repos/' + repoId + '/cache/')), false, 'the Core cache directory must stay out of the archive');
    assert.equal(names.some((name) => name.startsWith('data/repos/' + repoId + '/bare.git/')), false, 'the bare store must stay with the Git snapshot');
    assert.equal(names.some((name) => name === 'data/repos/' + repoId + '/worktrees/' + path.basename(worktree1b) + '/second-untracked.txt'), true, 'the second worktree payload must be archived');
  } finally { await cacheArchive.cleanup(); }
  checks.push('the Core cache directory and bare store stay out of the raw archive while every worktree payload is carried');
  const stagedCache = path.join(staged.stagedProfile, 'repos', repoId, 'cache');
  assert.equal(await readFile(path.join(stagedCache, 'blob.tmp'), 'utf8').catch(() => undefined), undefined);
  assert.equal(await readFile(path.join(cacheDir, 'blob.tmp'), 'utf8'), 'REGENERABLE_CACHE' + String.fromCharCode(10));
  checks.push('the Core cache directory stays out of the archive and staged copy while the source keeps it');

  for (const file of sourceFiles) assert.equal(await hash(path.join(worktree, file)), before.hashes[file]);
  assert.equal((await command(worktree, ['rev-parse', 'HEAD'])).trim(), before.head);
  assert.equal(await command(worktree, ['status', '--porcelain=v1', '-z']), before.status);
  assert.equal(await command(worktree, ['ls-files', '--stage', '-z']), before.index);
  checks.push('the source Core worktree, HEAD, index entries and dirty status remain unchanged');

  // A foreign repos entry must fail closed rather than being silently dropped.
  const foreign = path.join(data, 'repos', 'not-a-repo');
  await mkdir(foreign);
  await writeFile(path.join(foreign, 'note.txt'), 'FOREIGN');
  const rejected = await maintenance({ action: 'create', destination: path.join(fixture, 'foreign.asbackup'), password: 'synthetic-core-layout' });
  assert.notEqual(rejected.code, 0);
  assert.match(rejected.stderr, /Core Git 仓库目录无法登记/);
  assert.equal(await readFile(path.join(foreign, 'note.txt'), 'utf8'), 'FOREIGN');
  await rm(foreign, { recursive: true, force: true });
  checks.push('an unrecognized repos directory is rejected by name and left untouched');

  const prepared = await maintenance({ action: 'prepare', source: backup, password: 'synthetic-core-layout' });
  assert.notEqual(prepared.code, 0);
  assert.match(prepared.stderr, /Core Git 工作树.*尚未支持/);
  checks.push('session preparation refuses a staged Core layout by name instead of half-preparing it');

  const bareOnlyData = await mkdtemp(path.join(os.tmpdir(), 'studio-core-bare-'));
  const bareOnly = path.join(bareOnlyData, 'repos', 'local---' + createHash('sha256').update('bare-only').digest('hex').slice(0, 12), 'bare.git');
  await mkdir(path.dirname(bareOnly), { recursive: true });
  await command(fixture, ['clone', '--bare', repo, bareOnly]);
  const bareOnlyReply = await maintenance({ action: 'create', destination: path.join(fixture, 'bare-only.asbackup'), password: 'synthetic-core-layout' }, bareOnlyData);
  assert.notEqual(bareOnlyReply.code, 0);
  assert.match(bareOnlyReply.stderr, /没有可登记的工作树/);
  assert.equal(await readFile(path.join(bareOnly, 'HEAD'), 'utf8').then((value) => value.length > 0), true);
  checks.push('a bare-only Core repository is refused by name and left in place');

  await mkdir(path.join(bare, 'worktrees', path.basename(worktree), 'rebase-merge'));
  await writeFile(path.join(bare, 'worktrees', path.basename(worktree), 'rebase-merge', 'head-name'), 'refs/heads/main' + String.fromCharCode(10));
  const inProgress = await maintenance({ action: 'create', destination: path.join(fixture, 'in-progress.asbackup'), password: 'synthetic-core-layout' });
  assert.notEqual(inProgress.code, 0);
  assert.match(inProgress.stderr, /Git操作未结束/);
  assert.equal(await hash(path.join(worktree, 'core.txt')), before.hashes['core.txt']);
  await rm(path.join(bare, 'worktrees', path.basename(worktree), 'rebase-merge'), { recursive: true, force: true });
  checks.push('a Core worktree with an in-progress Git operation is refused and its dirty file is preserved');

  const result = { ok: true, syntheticOnly: true, fixture, checks, activationTested: false,
    limits: ['Synthetic core layout and real Git; no engine, model or daily profile.',
      'Stage only; Core activation and prepare materialization are not exercised, while an in-progress Git operation is proven refused.',
      'Two Core repos, one of them with two worktrees; three worktrees per repo and nested submodule layouts are not covered.'] };
  await mkdir(path.join(desktop, 'runtime/state/core-git-layout'), { recursive: true });
  await writeFile(path.join(desktop, 'runtime/state/core-git-layout/report.json'), JSON.stringify(result, null, 2) + '\n');
  console.log(JSON.stringify(result));
} finally {
  try { await command(bare, ['--git-dir=.', 'worktree', 'remove', '--force', worktree]); } catch { /* fixture cleanup is best effort */ }
}
