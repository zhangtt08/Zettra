// Opt-in native end-to-end: Core worktree inside the dedicated verification profile.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { request as localRequest, socketPaths } from '../runtime/local-client.mjs';
import { readBackupArchive } from '../runtime/backup-archive.mjs';

const [executable, reportPath] = process.argv.slice(2);
assert.ok(executable && reportPath);
const root = path.join(process.env.LOCALAPPDATA, 'local.agentstudio.desktop.backup.verification');
const data = path.join(root, 'engine'), sockets = socketPaths(data);
const health = async () => { try { return await localRequest(sockets.probe, '/healthz', undefined, 800); } catch { return undefined; } };
assert.equal(await health(), undefined, 'the isolated verification profile must have no live engine');

const git = path.join(process.env.ProgramFiles || 'C:/Program Files', 'Git/cmd/git.exe');
const command = (cwd, args) => new Promise((resolve, reject) => {
  const child = spawn(git, ['--no-pager', '-c', 'core.longpaths=true', '-c', 'core.autocrlf=false', '-c', 'core.fsmonitor=false', ...args], { cwd, windowsHide: true });
  let stdout = '', stderr = '';
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  child.on('error', reject);
  child.on('exit', (code) => code === 0 ? resolve(stdout) : reject(Error('git failed: ' + args.join(' ') + ' ' + stderr)));
});

const seed = await mkdtemp(path.join(os.tmpdir(), 'studio-core-native-')), repo = path.join(seed, 'repo');
const repoId = 'local---' + createHash('sha256').update('native-core-fixture').digest('hex').slice(0, 12);
const sessionId = randomUUID(), bare = path.join(data, 'repos', repoId, 'bare.git'), worktree = path.join(data, 'repos', repoId, 'worktrees', sessionId);
const marker = path.join(data, 'owned-' + randomUUID() + '.txt'), password = 'SYNTHETIC_NATIVE_CORE_PASSWORD';
await mkdir(repo, { recursive: true });
await mkdir(data, { recursive: true });
await writeFile(marker, 'NATIVE_CORE_PRESERVE', { flag: 'wx' });
await command(repo, ['init', '--quiet']);
await command(repo, ['config', 'user.name', 'Synthetic']);
await command(repo, ['config', 'user.email', 'fixture@invalid.local']);
await command(repo, ['config', 'core.autocrlf', 'false']);
await writeFile(path.join(repo, 'native.txt'), 'NATIVE_BASELINE\n');
await command(repo, ['add', '.']);
await command(repo, ['commit', '-qm', 'native baseline']);
await mkdir(path.dirname(bare), { recursive: true });
await command(seed, ['clone', '--bare', repo, bare]);
await command(bare, ['--git-dir=.', 'worktree', 'add', '--detach', worktree, 'HEAD']);
await writeFile(path.join(worktree, 'native.txt'), 'NATIVE_DIRTY_EDIT\n');
await writeFile(path.join(worktree, 'native-untracked.txt'), 'NATIVE_UNTRACKED\n');
const sourceHash = createHash('sha256').update(await readFile(marker)).digest('hex');

const child = spawn(executable, ['--verification-stdio', '--backup-verification'], { cwd: path.dirname(executable), windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] });
const exited = once(child, 'exit');
child.stdin.on('error', () => {});
const until = async (check, timeout = 120000) => { const end = Date.now() + timeout; while (Date.now() < end) { assert.equal(child.exitCode, null, 'verification app exited before its receipt'); const value = await check(); if (value) return value; await delay(100); } throw Error('Native Core receipt deadline'); };
async function readReceipt() { try { return JSON.parse(await readFile(path.join(root, 'backup-verification.json'), 'utf8')); } catch (error) { if (error.code === 'ENOENT' || error instanceof SyntaxError) return undefined; throw error; } }
async function maintenance(request, expectPass = true) {
  const id = randomUUID();
  child.stdin.write('agent-studio:backup ' + JSON.stringify({ id, request }) + '\n');
  const receipt = await until(async () => { const value = await readReceipt(); return value?.id === id ? value : undefined; });
  assert.equal(JSON.stringify(receipt).includes(password), false, 'native receipts never retain the submitted password');
  if (expectPass) { assert.ok(receipt.result.Ok, JSON.stringify(receipt)); return receipt.result.Ok; }
  assert.ok(receipt.result.Err, JSON.stringify(receipt));
  return receipt.result.Err;
}

const checks = [];
let archivePath;
try {
  const backup = path.join(seed, 'native-core.asbackup');
  const created = await maintenance({ action: 'create', destination: backup, password });
  assert.equal(created.complete, true);
  assert.ok(created.worktrees >= 1);
  archivePath = backup;
  const archive = await readBackupArchive({ source: backup, password });
  try {
    const names = archive.manifest.files.map((file) => file.path);
    const core = 'data/repos/' + repoId + '/worktrees/' + sessionId;
    assert.ok(names.some((name) => name === core + '/native.txt'), 'archive must carry the dirty Core worktree file');
    assert.ok(names.some((name) => name === core + '/native-untracked.txt'), 'archive must carry the untracked Core file');
    assert.ok(names.some((name) => name.startsWith('git/')), 'archive must carry registered Git objects');
    assert.equal(names.some((name) => name.startsWith('data/repos/' + repoId + '/bare.git/')), false, 'the bare store must stay with the Git snapshot');
    assert.equal(archive.manifest.metadata.git.worktrees.filter((row) => row.layout === 'core').length >= 1, true, 'Core worktrees are declared in metadata');
  } finally { await archive.cleanup(); }
  checks.push('the shipped native binary archives a Core worktree and its dirty and untracked files through its own maintenance channel');

  const refusal = await maintenance({ action: 'prepare', source: backup, password }, false);
  assert.match(refusal, /Core Git 工作树.*尚未支持/);
  checks.push('the same native channel refuses Core session preparation by name instead of half-preparing it');

  assert.equal(await readFile(marker, 'utf8'), 'NATIVE_CORE_PRESERVE');
  assert.equal(createHash('sha256').update(await readFile(marker)).digest('hex'), sourceHash);
  assert.equal(await readFile(path.join(worktree, 'native.txt'), 'utf8'), 'NATIVE_DIRTY_EDIT\n');
  assert.equal(await health(), undefined, 'Core maintenance must not start the engine');
  checks.push('the source Core worktree, marker and profile stay untouched and no engine is started');

  child.stdin.write('agent-studio:exit\n');
  assert.equal((await exited)[0], 0);
  assert.equal(await health(), undefined);
  const report = { ok: true, syntheticOnly: true, executable, executableSha256: createHash('sha256').update(await readFile(executable)).digest('hex'), data, checks, activationTested: false,
    limits: ['Dedicated verification profile only; the injected Core repository and worktree are removed afterwards.', 'Create and preparation refusal are proven on the shipped binary; Core activation and engine reopen remain unimplemented.', 'No daily profile, native credentials or real model calls were used.'] };
  await mkdir(path.dirname(reportPath), { recursive: true });
  await writeFile(reportPath, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report));
} finally {
  if (child.exitCode === null) { child.stdin.end('agent-studio:exit\n'); await exited.catch(() => {}); }
  await rm(path.join(data, 'repos', repoId), { recursive: true, force: true });
  if (archivePath) await rm(archivePath, { force: true }).catch(() => {});
  await rm(marker, { force: true }).catch(() => {});
  await rm(seed, { recursive: true, force: true }).catch(() => {});
}
