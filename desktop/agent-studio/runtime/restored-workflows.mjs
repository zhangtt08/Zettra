import { lstat, realpath, readFile, open } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { Collaboration } from './collaboration.mjs';
import { Parallel } from './parallel.mjs';
import { ProjectReview, uuid } from './project-review.mjs';
import { writeState } from './atomic-state.mjs';

const pathKey = value => process.platform === 'win32' ? path.normalize(value).toLowerCase() : path.normalize(value);
const inside = (root, file) => { const relative = path.relative(root, file); return !path.isAbsolute(relative) && !relative.split(path.sep).includes('..'); };
const hash = raw => createHash('sha256').update(raw).digest('hex');
const worktree = value => { const parts = typeof value === 'string' ? value.split('/') : []; return parts.length === 3 && parts[0] === 'desktop-worktrees' && uuid(parts[1]) && /^(review|worker-[1-6])$/.test(parts[2]); };
const text = value => typeof value === 'string' && value.length > 0;

async function stored(file) {
  let stat;
  try { stat = await lstat(file); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 2 * 1024 * 1024) throw Error('恢复协作文件不是独立且有界的普通文件');
  const raw = await readFile(file), after = await lstat(file);
  if (raw.length !== stat.size || after.dev !== stat.dev || after.ino !== stat.ino || after.size !== stat.size || after.isSymbolicLink() || after.nlink !== 1) throw Error('恢复协作文件读取期间变化');
  return { sha256: hash(raw), base64: raw.toString('base64'), text: new TextDecoder('utf-8', { fatal: true }).decode(raw) };
}

/** The authenticated-stage SDK owns the Host lease; this owner starts no workflow or Agent. */
export async function prepareRestoredDesktopWorkflows({ dataDir, records, context, externalMappings }) {
  if (!path.isAbsolute(dataDir) || (await lstat(dataDir)).isSymbolicLink() || !context || !uuid(context.restorationId)) throw Error('恢复协作需要独立暂存及恢复身份');
  const data = await realpath(dataDir);
  if ((await lstat(records)).isSymbolicLink() || pathKey(await realpath(records)) !== pathKey(path.join(data, 'desktop-restore-records', context.restorationId))) throw Error('恢复协作记录目录归属无效');
  if (!Array.isArray(context.sourceRoots) || context.sourceRoots.length < 1 || context.sourceRoots.length > 2 || context.sourceRoots.some(root => !text(root) || !path.isAbsolute(root) || root.includes('\0') || root.length > 32768 || pathKey(root) === pathKey(data))) throw Error('恢复协作来源路径无效');
  if (context.installedDataRoot !== undefined && context.installedDataRoot !== context.sourceRoots[0] && !externalMappings) throw Error('恢复协作安装位置与归档身份不一致');
  const installedDataRoot = context.installedDataRoot ?? data;
  if (!Array.isArray(context.registeredWorktrees) || context.registeredWorktrees.length > 70000 || !context.registeredWorktrees.every(worktree) || new Set(context.registeredWorktrees.map(pathKey)).size !== context.registeredWorktrees.length) throw Error('恢复工作区登记无效');
  if (!Array.isArray(context.projects) || !context.projects.every(row => row && [row.workspaceId, row.machineId, row.projectId, row.rootPath].every(text) && path.isAbsolute(row.rootPath)) || !Array.isArray(context.sessions) || !context.sessions.every(row => row && uuid(row.sessionId) && (row.projectId === undefined || text(row.projectId))) || new Set(context.sessions.map(row => row.sessionId)).size !== context.sessions.length) throw Error('恢复协作的 Core 归属目录无效');
  const registered = new Set(context.registeredWorktrees), sourceWorkspaces = new Map(), projects = new Map(), sessions = new Map(context.sessions.map(row => [row.sessionId, row])), unresolved = new Set();
  for (const relative of registered) for (const root of context.sourceRoots) sourceWorkspaces.set(pathKey(path.join(root, relative)), relative);
  const relocations = [], relocatedIds = new Map();
  for (const project of context.projects) {
    const key = JSON.stringify([project.workspaceId, project.projectId]);
    if (projects.has(key)) throw Error('恢复项目归属重复');
    projects.set(key, project);
    const relativePath = sourceWorkspaces.get(pathKey(project.rootPath));
    if (relativePath) {
      if (relocatedIds.has(relativePath)) throw Error('恢复工作区有多个 Core 项目归属');
      const plan = { workspaceId: project.workspaceId, projectId: project.projectId, relativePath };
      relocations.push(plan); relocatedIds.set(relativePath, plan);
    } else if (context.sourceRoots.some(root => inside(root, project.rootPath))) throw Error('Core 项目指向未支持或未登记的资料内工作区');
    else if (externalMappings) {
      const targetPath = externalMappings.get(pathKey(project.rootPath));
      if (!targetPath) throw Error('存在没有映射的归档工作区');
      relocations.push({ workspaceId: project.workspaceId, projectId: project.projectId, sourcePath: project.rootPath, targetPath });
    }
  }
  const requirePair = (sessionId, projectId) => {
    const session = sessions.get(sessionId);
    if (session && session.projectId !== projectId) throw Error('恢复协作会话与 Core 项目归属不匹配');
    if (!session) unresolved.add(`session:${sessionId}`);
  };
  const files = [];
  const relaySource = await stored(path.join(data, 'desktop-collaboration.json'));
  if (relaySource) {
    const runs = Collaboration.parse(relaySource.text), next = structuredClone(runs);
    for (const run of next) {
      requirePair(run.sessionId, run.projectId);
      run.restorePending = context.restorationId;
      if (!['completed', 'ended'].includes(run.state)) { run.state = 'paused'; run.error = '恢复副本已暂停。旧输入和来源资料保留，继续前须核对恢复记录。'; }
      run.waiting = false;
    }
    files.push({ name: 'desktop-collaboration.json', original: relaySource, next });
  }
  const parallelSource = await stored(path.join(data, 'desktop-parallel.json'));
  if (parallelSource) {
    let runs;
    for (const root of context.sourceRoots) {
      try { runs = Parallel.parse(parallelSource.text, path.join(root, 'desktop-worktrees')); break; }
      catch { /* Only an authenticated spelling may validate the complete original file. */ }
    }
    if (!runs) throw Error('并行记录或归档来源路径无法核对，原文件保留');
    const next = structuredClone(runs);
    for (const run of next) {
      run.restorePending = context.restorationId;
      if (!['completed', 'ended'].includes(run.state)) {
        if (['running', 'merging', 'reviewing'].includes(run.state)) run.resumeState = run.state;
        run.state = 'paused'; run.error = '恢复副本已暂停。旧输入、工作区和冻结资料保留，继续前须核对恢复记录。';
      }
      for (const [index, step] of [...run.steps, run.reviewer].entries()) {
        const lane = index === run.steps.length ? run.review : run.lanes?.[index];
        if (!lane) { if (run.lanes) throw Error('恢复分支工作区缺失'); continue; }
        const relative = `desktop-worktrees/${run.id}/${index === run.steps.length ? 'review' : `worker-${index + 1}`}`;
        if (!registered.has(relative)) throw Error('恢复分支工作区不在归档登记中');
        const plan = relocatedIds.get(relative);
        if (plan && plan.projectId !== lane.projectId) throw Error('恢复分支目录与 Core 项目身份不匹配');
        if (!plan) unresolved.add(`project:${lane.projectId}`);
        requirePair(step.sessionId, lane.projectId);
        lane.path = path.join(installedDataRoot, relative);
        if (step.waiting !== undefined) step.waiting = false;
      }
    }
    files.push({ name: 'desktop-parallel.json', original: parallelSource, next });
  }
  for (const file of files) { file.nextRaw = JSON.stringify({ version: 1, runs: file.next }); if (Buffer.byteLength(file.nextRaw) > 2 * 1024 * 1024) throw Error('恢复协作记录超过正常读取上限'); }
  const review = new ProjectReview({ dataDir: data });
  for (const relative of registered) await review.workspace(path.join(data, relative));
  const preservation = { version: 1, restorationId: context.restorationId, sourceRoots: context.sourceRoots, registeredWorktrees: context.registeredWorktrees, relocations, unresolved: [...unresolved], files: files.map(file => ({ name: file.name, sha256: file.original.sha256, base64: file.original.base64 })) };
  const saved = await open(path.join(records, 'desktop-workflows.json'), 'wx', 0o600);
  try { await saved.writeFile(JSON.stringify(preservation)); await saved.sync(); } finally { await saved.close(); }
  for (const [name, original] of [['desktop-collaboration.json', relaySource], ['desktop-parallel.json', parallelSource]]) if (!isDeepStrictEqual(await stored(path.join(data, name)), original)) throw Error('协作文件在保存恢复记录期间变化');
  for (const file of files) {
    const target = path.join(data, file.name);
    await writeState(target, file.nextRaw);
    const handle = await open(target, 'r+'); try { await handle.sync(); } finally { await handle.close(); }
  }
  const noClient = async () => { throw Error('恢复准备不能连接执行器'); };
  const relay = new Collaboration({ dataDir: data, client: noClient });
  // Read staged state with the installed root as a path identity only. All Git probes above use the staged files.
  const parallel = new Parallel({ dataDir: data, client: noClient, review: { directory: path.join(installedDataRoot, 'desktop-worktrees') } });
  await relay.load(); await parallel.load();
  const relays = files.find(file => file.name === 'desktop-collaboration.json')?.next ?? [], parallels = files.find(file => file.name === 'desktop-parallel.json')?.next ?? [];
  if (!isDeepStrictEqual(relay.runs, relays) || !isDeepStrictEqual(parallel.runs, parallels)) throw Error('重新打开后恢复协作状态不一致');
  return { files: files.length, relays: relays.length, parallel: parallels.length, paused: [...relays, ...parallels].filter(run => run.state === 'paused').length, orphans: registered.size - relocatedIds.size, unresolved: unresolved.size, verified: true, relocations };
}
