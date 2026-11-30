// Transactional activation of a prepared restoration copy: journal first, rename second, verify third.
// Every phase has exactly one deterministic resolution, so a host crash between two renames cannot leave
// the profile half-moved, and the previous profile stays on disk until the user rolls back or accepts it.
import {lstat,realpath,rename,readFile,open,rm,readdir} from 'node:fs/promises';
import path from 'node:path';

const VERSION = 1;
const exists = async (target) => { try { await lstat(target); return true; } catch (error) { if (error.code === 'ENOENT') return false; throw error; } };
const emptyDirectory = async (target) => { try { return (await readdir(target)).length === 0; } catch { return false; } };
const ownedDirectory = async (target) => { const stat = await lstat(target).catch(() => null); return Boolean(stat?.isDirectory() && !stat.isSymbolicLink() && (await realpath(target).catch(() => '')).toLowerCase() === target.toLowerCase()); };

async function writeJournal(file, journal) {
  const handle = await open(file, 'w');
  try { await handle.writeFile(JSON.stringify(journal) + '\n', 'utf8'); await handle.sync(); } finally { await handle.close(); }
}

async function readJournal(file) {
  let row; try { row = JSON.parse(await readFile(file, 'utf8')); } catch (error) { if (error.code === 'ENOENT') return null; throw Error('激活日志无法读取，未改动任何资料：' + error.message); }
  if (row?.version !== VERSION || typeof row.livePath !== 'string' || typeof row.stagedPath !== 'string' || typeof row.previousPath !== 'string'
    || typeof row.copyId !== 'string' || typeof row.restorationId !== 'string' || typeof row.phase !== 'string') throw Error('激活日志格式不受支持，未改动任何资料');
  return row;
}

// The activation claim travels with the copy it describes and is written once, so a completed-after-crash
// pass proves the same identity instead of failing on its own marker.
async function writeActivationClaim(livePath, restorationId) {
  const file = path.join(livePath, 'desktop-activation-claim.json');
  const saved = JSON.parse(await readFile(file, 'utf8').catch(() => 'null'));
  if (saved) { if (saved.restorationId !== restorationId) throw Error('当前资料的激活凭据属于另一份恢复副本'); return saved; }
  const claim = await open(file, 'wx', 0o600);
  try { await claim.writeFile(JSON.stringify({ version: VERSION, restorationId, activatedAt: new Date().toISOString() }) + '\n', 'utf8'); await claim.sync(); } finally { await claim.close(); }
  return JSON.parse(await readFile(file, 'utf8'));
}

async function verifyPreparation(stage, restorationId, archiveSha256) {
  const read = (file) => readFile(path.join(stage, file), 'utf8').then(JSON.parse, (error) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  const [claim, ready] = await Promise.all([read('sessions-preparation.json'), read('sessions-prepared.json')]);
  if (claim?.version !== 1 || claim.id !== restorationId || claim.activationAllowed !== false
    || ready?.version !== 1 || ready.id !== restorationId || ready.state !== 'session-controls-retired'
    || ready.executionReview?.verified !== true || ready.desktopWorkflows?.verified !== true
    || ready.activationAllowed !== false) throw Error('恢复副本尚未完成会话准备，未执行激活');
  if (claim.archiveSha256 !== archiveSha256) throw Error('恢复副本的归档摘要与暂存凭据不一致，未执行激活');
}

async function verifyActivated(livePath, stage, restorationId, archiveSha256) {
  if (!await ownedDirectory(livePath)) throw Error('激活后的资料目录归属异常，未确认激活');
  await verifyPreparation(stage, restorationId, archiveSha256);
  await writeActivationClaim(livePath, restorationId);
}

// Only the live/previous/staged occupancy is read here; the ambiguous states always revert to the previous profile.
async function resolveJournal(journal, stage) {
  if (journal.phase === 'needs-attention') {
    if (!PENDING.has(journal.blockedPhase)) return journal;
    return { ...(await resolveJournal({ ...journal, phase: journal.blockedPhase }, stage)), blockedPhase: journal.blockedPhase };
  }
  const positions = async () => ({ live: await exists(journal.livePath), previous: await exists(journal.previousPath), staged: await exists(journal.stagedPath) });
  if (journal.phase === 'prepared') {
    const { live, previous, staged } = await positions();
    if (live && !previous && staged) return { ...journal, phase: 'aborted-before-swap', resolved: 'nothing-was-moved' };
    if (!live && previous && !staged) return { ...journal, phase: 'staged-in' };
    if (!live && previous) { await rename(journal.previousPath, journal.livePath); return { ...journal, phase: 'reverted-after-crash', resolved: 'live-returned-to-previous' }; }
    throw Error('激活日志与实际目录不一致，未改动任何资料');
  }
  if (journal.phase === 'live-moved') {
    if (await exists(journal.livePath) && !await exists(journal.stagedPath)) return { ...journal, phase: 'staged-in' };
    if (await exists(journal.livePath) && await emptyDirectory(journal.livePath)) await rm(journal.livePath, { recursive: true, force: true, maxRetries: 3 });
    else if (await exists(journal.livePath)) throw Error('激活期间当前资料被其他进程写入，未改动任何资料');
    if (!await exists(journal.previousPath)) throw Error('上一份资料不可用，未改动任何资料');
    await rename(journal.previousPath, journal.livePath);
    return { ...journal, phase: 'reverted-after-swap', resolved: 'live-returned-to-previous' };
  }
  if (journal.phase === 'staged-in') {
    if (!await exists(journal.livePath) && await exists(journal.previousPath)) { await rename(journal.previousPath, journal.livePath); return { ...journal, phase: 'reverted-after-crash', resolved: 'live-returned-to-previous' }; }
    await verifyActivated(journal.livePath, stage, journal.restorationId, journal.archiveSha256);
    return { ...journal, phase: 'verified-live', resolved: 'activation-completed' };
  }
  if (journal.phase === 'rolling-back') {
    const activated = journal.activatedPath;
    if (typeof activated !== 'string') throw Error('回退日志没有记录激活副本的位置，未改动任何资料');
    if (await exists(activated)) {
      if (await exists(journal.livePath)) {
        if (!await emptyDirectory(journal.livePath)) throw Error('回退期间当前资料被其他进程写入，未改动任何资料');
        await rm(journal.livePath, { recursive: true, force: true, maxRetries: 3 });
      }
      await rename(journal.previousPath, journal.livePath);
      return { ...journal, phase: 'rolled-back', resolved: 'rollback-completed' };
    }
    if (await exists(journal.livePath)) return { ...journal, phase: 'verified-live', resolved: 'rollback-never-moved-live' };
    throw Error('回退日志与实际目录不一致，未改动任何资料');
  }
  return journal;
}

// The host may re-create an empty profile directory between the two renames; only a provably empty one is removed.
async function moveIntoPlace(from, to) {
  if (await exists(to)) {
    if (!await emptyDirectory(to)) throw Error('目标资料目录已被其他进程写入，未覆盖现有资料');
    await rm(to, { recursive: true, force: true, maxRetries: 3 });
  }
  await rename(from, to);
}

async function revert(journal) {
  if (!await exists(journal.previousPath)) throw Error('上一份资料不可用，无法自动回退');
  if (!await exists(journal.livePath)) { await rename(journal.previousPath, journal.livePath); return; }
  if (!await exists(journal.stagedPath)) { await rename(journal.livePath, journal.stagedPath); await rename(journal.previousPath, journal.livePath); return; }
  if (await emptyDirectory(journal.livePath)) { await rm(journal.livePath, { recursive: true, force: true, maxRetries: 3 }); await rename(journal.previousPath, journal.livePath); return; }
  throw Error('当前资料目录已被其他进程写入，未自动回退');
}

const PENDING = new Set(['prepared', 'live-moved', 'staged-in', 'rolling-back']);

// Read-only: the caller decides when a pending transaction is resolved, because resolving moves directories.
export async function activationStatus({ parent, sourceRoot, copyId }) {
  const journal = await readJournal(path.join(parent, 'profile-activation.json'));
  if (!journal) return { version: VERSION, activationAllowed: false, state: 'no-activation-journal', sourceRoot };
  if (copyId && journal.copyId !== copyId) throw Error('激活日志属于另一个恢复副本，未执行任何操作');
  return { ...journal, sourceRoot, needsResolution: PENDING.has(journal.phase),
    positions: { live: await exists(journal.livePath), previous: await exists(journal.previousPath), staged: await exists(journal.stagedPath) },
    activationAllowed: journal.phase === 'verified-live',
    rollbackAvailable: journal.phase === 'verified-live' && await exists(journal.previousPath) };
}

export async function activate({ parent, sourceRoot, stage, copyId, restorationId, gitLayout, stageRuntimeDigest, currentRuntimeDigest, archiveSha256 }) {
  const file = path.join(parent, 'profile-activation.json');
  const existing = await readJournal(file);
  if (existing) {
    if (existing.copyId !== copyId) throw Error('已有未完成的激活事务，本次未开始新的替换');
    if (existing.phase === 'verified-live') return { ...existing, stage, activationAllowed: true, state: 'live-activated', copyId, runtimeDigest: currentRuntimeDigest };
    if (PENDING.has(existing.phase)) {
      const resolved = await resolveJournal(existing, stage);
      await writeJournal(file, resolved);
      if (PENDING.has(resolved.phase)) throw Error('上一个激活事务尚未确定结束，本次未开始新的替换');
      // Resolving a crashed transaction is its own decision; a second click then starts a fresh swap.
      throw Error('上一个激活事务已按日志处理为' + resolved.phase + '；如需再次替换资料，请重新发起激活');
    }
  }
  if (gitLayout !== 'relative-worktrees-v1') throw Error('该副本的工作树布局尚未支持事务激活，未改动任何资料');
  if (stageRuntimeDigest !== currentRuntimeDigest) throw Error('恢复副本的运行时摘要与当前运行时不一致，未执行激活');
  if (!await ownedDirectory(sourceRoot)) throw Error('当前资料目录归属变化，未跟随链接');
  const stagedProfile = path.join(stage, 'payload', 'data');
  if (!await ownedDirectory(stagedProfile)) throw Error('恢复副本归属变化，未跟随链接');
  await verifyPreparation(stage, restorationId, archiveSha256);
  const previousPath = path.join(parent, copyId + '-previous');
  if (await exists(previousPath)) throw Error('上一份资料的位置已被占用，未执行激活');
  const journal = { version: VERSION, copyId, restorationId, livePath: sourceRoot, stagedPath: stagedProfile, previousPath, runtimeDigest: currentRuntimeDigest, archiveSha256, phase: 'prepared', startedAt: new Date().toISOString(),
    history: existing ? [...(existing.history ?? []), { copyId: existing.copyId, phase: existing.phase, previousPath: existing.previousPath, activatedPath: existing.activatedPath ?? null }].slice(-8) : [] };
  await writeJournal(file, journal);
  try {
    await rename(journal.livePath, journal.previousPath);
    await writeJournal(file, { ...journal, phase: 'live-moved' });
    await moveIntoPlace(journal.stagedPath, journal.livePath);
    await writeJournal(file, { ...journal, phase: 'staged-in' });
    await verifyActivated(journal.livePath, stage, journal.restorationId, journal.archiveSha256);
    await writeJournal(file, { ...journal, phase: 'verified-live' });
  } catch (error) {
    let revertError = null;
    try { await revert(journal); await writeJournal(file, { ...journal, phase: 'reverted-after-swap' }); }
    catch (failure) { revertError = String(failure.message ?? failure); }
    if (revertError) { await writeJournal(file, { ...journal, phase: 'needs-attention', blockedError: String(error.message ?? error), revertError }).catch(() => {}); throw Error('事务激活失败且自动回退未完成，请按激活日志保留资料：' + revertError); }
    throw Error('事务激活未完成，已按日志回到激活前的资料状态；原因：' + String(error.message ?? error));
  }
  return { ...journal, stage, activationAllowed: true, state: 'live-activated', copyId, runtimeDigest: currentRuntimeDigest };
}

export async function rollback({ parent, sourceRoot, copyId, stage }) {
  const file = path.join(parent, 'profile-activation.json');
  const journal = await readJournal(file);
  if (!journal) throw Error('没有可回退的激活事务');
  if (copyId && journal.copyId !== copyId) throw Error('激活日志属于另一个恢复副本，未执行回退');
  if (journal.phase === 'rolling-back') {
    const resolved = await resolveJournal(journal, stage);
    await writeJournal(file, resolved);
    if (resolved.phase !== 'rolled-back') throw Error('回退事务尚未确定结束，未重复移动资料');
    return { ...resolved, activationAllowed: false, state: 'rolled-back', copyId: journal.copyId };
  }
  if (journal.phase === 'rolled-back') return { ...journal, activationAllowed: false, state: 'already-rolled-back', copyId: journal.copyId };
  if (journal.phase !== 'verified-live') throw Error('该激活事务尚未完成，不能回退');
  if (!await ownedDirectory(sourceRoot)) throw Error('当前资料目录归属变化，未跟随链接');
  if (!await exists(journal.previousPath)) throw Error('上一份资料已不存在，未执行回退');
  const activatedPath = path.join(parent, journal.copyId + '-activated');
  if (await exists(activatedPath)) throw Error('激活副本的回收位置已被占用，未执行回退');
  await writeJournal(file, { ...journal, phase: 'rolling-back', activatedPath });
  try {
    await rename(journal.livePath, activatedPath);
    await rename(journal.previousPath, journal.livePath);
  } catch (error) {
    if (await exists(journal.livePath)) { await writeJournal(file, { ...journal, phase: 'verified-live' }); throw Error('回退未开始，当前资料保持不变：' + String(error.message ?? error)); }
    if (!await exists(activatedPath)) { await writeJournal(file, { ...journal, phase: 'verified-live' }); throw Error('激活副本位置不可用，未执行回退：' + String(error.message ?? error)); }
    await writeJournal(file, { ...journal, phase: 'needs-attention', blockedError: String(error.message ?? error) });
    throw Error('回退中途失败且当前资料目录为空，请按激活日志保留资料：' + String(error.message ?? error));
  }
  await writeJournal(file, { ...journal, phase: 'rolled-back' });
  return { ...journal, phase: 'rolled-back', activationAllowed: false, state: 'rolled-back', copyId: journal.copyId };
}
