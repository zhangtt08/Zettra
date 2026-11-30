// Opt-in: uncommitted and untracked worktree edits survive backup and verified staging.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), runtime = path.join(desktop, 'runtime-dist');
const git = path.join(process.env.ProgramFiles || 'C:/Program Files', 'Git/cmd/git.exe');
const fixture = await mkdtemp(path.join(os.tmpdir(), 'studio-unknown-edits-')), data = path.join(fixture, 'data'), repo = path.join(fixture, 'repo');
const id = randomUUID(), worktree = path.join(data, 'desktop-worktrees', id, 'worker-1');
await Promise.all([mkdir(worktree, { recursive: true }), mkdir(data, { recursive: true })]);
const command = (cwd, args) => new Promise((resolve, reject) => {
  const child = spawn(git, ['--no-pager', '-c', 'core.longpaths=true', '-c', 'core.autocrlf=false', '-c', 'core.fsmonitor=false', ...args], { cwd, windowsHide: true });
  let stdout = '', stderr = '';
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  child.on('error', reject);
  child.on('exit', (code) => code === 0 ? resolve(stdout) : reject(Error('git failed: ' + args.join(' ') + ' ' + stderr)));
});
const hash = async (file) => createHash('sha256').update(await readFile(file)).digest('hex');
const files = { tracked: 'tracked.txt', staged: 'staged.txt', untracked: 'notes 未知.txt', binary: 'dirty.bin' };
const checks = [];

try {
  await command(fixture, ['init', '--quiet', repo]);
  await command(repo, ['config', 'user.name', 'Synthetic']);
  await command(repo, ['config', 'user.email', 'fixture@invalid.local']);
  await command(repo, ['config', 'core.autocrlf', 'false']);
  await writeFile(path.join(repo, 'tracked.txt'), 'BASELINE\n');
  await writeFile(path.join(repo, 'keep.txt'), 'KEEP\n');
  await command(repo, ['add', '.']);
  await command(repo, ['commit', '-qm', 'baseline']);
  await rm(worktree, { recursive: true, force: true });
  await command(repo, ['worktree', 'add', '--detach', worktree, 'HEAD']);

  await writeFile(path.join(worktree, files.tracked), 'UNCOMMITTED_EDIT\n');
  await writeFile(path.join(worktree, files.staged), 'STAGED_NOT_COMMITTED\n');
  await command(worktree, ['add', files.staged]);
  await writeFile(path.join(worktree, files.untracked), 'UNTRACKED_UNICODE\n');
  await writeFile(path.join(worktree, files.binary), Buffer.from([0, 1, 2, 255, 254, 10, 13, 0]));

  const sourceIndex = path.join(repo, '.git', 'worktrees', path.basename(worktree), 'index');
  const before = {
    hashes: Object.fromEntries(await Promise.all(Object.values(files).map(async (file) => [file, await hash(path.join(worktree, file))]))),
    index: await hash(sourceIndex),
    head: (await command(worktree, ['rev-parse', 'HEAD'])).trim(),
    status: await command(worktree, ['status', '--porcelain=v1', '-z']),
  };

  const maintenance = async (request) => {
    const child = spawn(path.join(runtime, 'node.exe'), [path.join(runtime, 'profile-backup.mjs')], { env: { ...process.env, LODY_DATA_DIR: data }, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.stdin.end(JSON.stringify(request));
    const [code] = await once(child, 'exit');
    assert.equal(code, 0, stderr);
    const reply = JSON.parse(stdout.trim());
    assert.equal(reply.ok, true, JSON.stringify(reply));
    return reply.result;
  };

  const backup = path.join(fixture, 'unknown-edits.asbackup');
  const created = await maintenance({ action: 'create', destination: backup, password: 'synthetic-unknown-edits' });
  assert.equal(created.complete, true);
  assert.equal(created.worktrees, 1);
  const staged = await maintenance({ action: 'stage', source: backup, password: 'synthetic-unknown-edits' });
  assert.equal(staged.state, 'verified-not-active');

  const stagedWorktree = path.join(staged.stagedProfile, 'desktop-worktrees', id, 'worker-1');
  for (const [kind, file] of Object.entries(files)) {
    assert.equal(await hash(path.join(stagedWorktree, file)), before.hashes[file], kind + ' bytes changed');
  }
  const stagedStatus = await command(stagedWorktree, ['status', '--porcelain=v1', '-z']);
  assert.equal(stagedStatus, before.status, 'dirty/staged/untracked status changed');
  assert.equal((await command(stagedWorktree, ['rev-parse', 'HEAD'])).trim(), before.head);
  const stagedGitDir = (await command(stagedWorktree, ['rev-parse', '--absolute-git-dir'])).trim();
  void stagedGitDir;
  assert.equal(await command(stagedWorktree, ['ls-files', '--stage', '-z']), await command(worktree, ['ls-files', '--stage', '-z']), 'index entries changed');
  const stagedCommon = (await command(stagedWorktree, ['rev-parse', '--git-common-dir'])).trim();
  assert.ok(path.resolve(stagedWorktree, stagedCommon).toLowerCase().startsWith(staged.stagedProfile.toLowerCase()), 'staged Git ownership must be independent of the source repository');
  checks.push('uncommitted tracked edits, a staged-only file, an untracked Chinese-named file and binary untracked bytes survive staging byte-for-byte with the same status and index');

  for (const [kind, file] of Object.entries(files)) {
    assert.equal(await hash(path.join(worktree, file)), before.hashes[file], 'source ' + kind + ' changed');
  }
  assert.equal(await hash(sourceIndex), before.index, 'source index changed');
  assert.equal((await command(worktree, ['rev-parse', 'HEAD'])).trim(), before.head);
  assert.equal(await command(worktree, ['status', '--porcelain=v1', '-z']), before.status);
  checks.push('the source worktree, its index, HEAD and dirty status remain unchanged');

  const stagedTop = (await command(stagedWorktree, ['rev-parse', '--show-toplevel'])).trim().replaceAll('\\', '/');
  assert.equal(stagedTop.toLowerCase(), stagedWorktree.replaceAll('\\', '/').toLowerCase());
  checks.push('the staged worktree is its own Git top level pointing into the staged profile');

  const result = { ok: true, syntheticOnly: true, fixture, checks, activationTested: false,
    limits: ['Synthetic private profile and real Git worktree; no engine, model or daily profile.',
      'One worker-1 worktree; review/worker-2..6, Core repos/<id>/worktrees and mid-operation Git states are not covered.'] };
  await mkdir(path.join(desktop, 'runtime/state/restore-unknown-edits'), { recursive: true });
  await writeFile(path.join(desktop, 'runtime/state/restore-unknown-edits/report.json'), JSON.stringify(result, null, 2) + '\n');
  console.log(JSON.stringify(result));
} finally {
  try { await command(repo, ['worktree', 'remove', '--force', worktree]); } catch { /* fixture cleanup is best effort */ }
}
