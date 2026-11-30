import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, readFile, writeFile, readdir, lstat, realpath, open, rm } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { graphOrder, graphAncestors } from './task-graph.mjs';

const execute = promisify(execFile);
const integrationProof = ({ patch, ...source }) => ({ ...source, file: path.basename(source.file) });
export const uuid = (value) => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
const inside = (root, file) => file === root || !path.relative(root, file).startsWith('..') && !path.isAbsolute(path.relative(root, file));
const relative = (value = '') => {
  if (typeof value !== 'string' || value.length > 2048 || /[\x00-\x1f:*?"<>|]/.test(value) || path.isAbsolute(value)
    || value.split(/[\\/]/).some((part) => part === '..' || part.toLowerCase() === '.git' || /[. ]$/.test(part))) throw new Error('无效的项目内路径');
  return value;
};

// Registered projects and private UUID worktrees are the only filesystem entry points.
export class ProjectReview {
  constructor({ dataDir, projects, addProject, baseForProject = () => undefined, git = path.join(process.env.ProgramFiles || 'C:/Program Files', 'Git/cmd/git.exe') }) {
    this.data = dataDir; this.projects = projects; this.addProject = addProject; this.git = git;
    this.directory = path.join(dataDir, 'desktop-worktrees'); this.empty = path.join(this.directory, 'disabled-hooks');
    this.baseForProject = baseForProject;
  }
  async command(cwd, args, extra = {}) {
    await mkdir(this.directory, { recursive: true });
    await writeFile(this.empty, '', { flag: 'a', mode: 0o600 });
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith('GIT_')));
    const base = ['--no-pager', '--literal-pathspecs', '-c', 'core.longpaths=true', '-c', `core.hooksPath=${this.empty}`, '-c', 'core.fsmonitor=false', '-c', 'gc.auto=0', '-c', 'maintenance.auto=false'];
    const options = { cwd, windowsHide: true, timeout: 30000, maxBuffer: 24 * 1024 * 1024, env: { ...env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', ...extra.env }, encoding: extra.encoding === null ? null : 'utf8' };
    try {
      // Status/diff can also invoke clean filters, so apply this at every call site.
      const names = (await execute(this.git, [...base, 'config', '--null', '--name-only', '--list'], { ...options, encoding: 'utf8' })).stdout;
      const disabled = names.split('\0').flatMap((key) => {
        if (/^(filter|merge)\./i.test(key) && /[=\r\n]/.test(key)) throw new Error('过滤器名称不受支持，未执行 Git 操作');
        if (/^filter\..*\.(clean|smudge|process)$/i.test(key)) return ['-c', `${key}=`];
        if (/^filter\..*\.required$/i.test(key)) return ['-c', `${key}=false`];
        if (/^merge\..*\.driver$/i.test(key)) return ['-c', `${key}=exit 1`];
        return [];
      });
      return (await execute(this.git, [...base, ...disabled, ...args], options)).stdout;
    }
    catch (error) { throw new Error(`Git 操作未完成：${String(error.stderr || error.message).slice(0, 800)}`); }
  }
  async project(id) {
    if (typeof id !== 'string' || id.length > 200) throw new Error('请选择已登记的项目');
    const project = (await this.projects()).find((row) => row.id === id);
    if (!project || !path.isAbsolute(project.path)) throw new Error('找不到已登记的项目');
    return { ...project, path: await realpath(project.path) };
  }
  async resolve(root, raw) {
    root = await realpath(root);
    const file = path.resolve(root, relative(raw));
    if (!inside(root, file)) throw new Error('路径超出项目目录');
    // Reject junctions as well as symlinks, including intermediate directories.
    let current = root;
    for (const part of path.relative(root, file).split(path.sep).filter(Boolean)) {
      current = path.join(current, part);
      if ((await lstat(current)).isSymbolicLink() || !inside(root, await realpath(current))) throw new Error('暂不预览链接或联接目录');
    }
    return file;
  }
  async existingParent(root, file) {
    relative(file); let parent = path.dirname(file);
    for (;;) {
      try { return await this.resolve(root, parent === '.' ? '' : parent); }
      catch (error) { if (error.code !== 'ENOENT' || parent === '.') throw error; parent = path.dirname(parent); }
    }
  }
  async request(payload) {
    if (!payload || Object.keys(payload).some((key) => !['action', 'projectId', 'file'].includes(key))
      || !['list', 'read', 'diff', 'changes'].includes(payload.action)) throw new Error('无效的文件审阅请求');
    const project = await this.project(payload.projectId), root = project.path;
    const base = this.baseForProject(project.id) || 'HEAD';
    if (payload.action === 'changes') {
      try {
        const status = await this.command(root, ['status', '--porcelain=v1', '-z', '--untracked-files=normal']);
        const prefix = (await this.command(root, ['rev-parse', '--show-prefix'])).trim();
        const rows = status.split('\0'), files = [];
        for (let i = 0; i < rows.length; i++) {
          if (!rows[i]) continue;
          const state = rows[i].slice(0, 2), name = rows[i].slice(3);
          if (/[RC]/.test(state)) ++i;
          if (name.startsWith(prefix)) files.push({ file: name.slice(prefix.length), state });
        }
        if (base !== 'HEAD') {
          const changed = (await this.command(root, ['diff', '--name-status', '-z', '--no-renames', '--no-ext-diff', '--no-textconv', base, '--', '.'])).split('\0');
          for (let i = 0; i + 1 < changed.length; i += 2) {
            const file = changed[i + 1];
            if (!files.some((row) => row.file === file)) files.push({ file, state: changed[i] });
          }
        }
        return { files: files.slice(0, 1000), truncated: files.length > 1000, git: true, base };
      } catch (error) { return { files: [], git: false, error: error.message }; }
    }
    if (payload.action === 'diff') {
      const file = relative(payload.file); if (!file) throw new Error('请选择文件');
      // A deleted file has no realpath; its nearest existing parent must still be inside.
      await this.existingParent(root, file);
      try { await this.resolve(root, file); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      const output = await this.command(root, ['diff', '--no-ext-diff', '--no-textconv', '--no-renames', base, '--', file]);
      return { text: output.slice(0, 200000), truncated: output.length > 200000 };
    }
    const file = await this.resolve(root, payload.file || '');
    if (payload.action === 'list') {
      const rows = (await readdir(file, { withFileTypes: true })).filter((row) => row.name.toLowerCase() !== '.git');
      rows.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
      return { files: rows.slice(0, 500).map((row) => ({ name: row.name, directory: row.isDirectory(), link: row.isSymbolicLink(), file: path.relative(root, path.join(file, row.name)).replaceAll('\\', '/') })), truncated: rows.length > 500 };
    }
    const handle = await open(file, 'r');
    try {
      const stat = await handle.stat();
      if (!stat.isFile()) throw new Error('请选择普通文件');
      const result = { file: payload.file, size: stat.size };
      if (stat.size > 1024 * 1024) return { ...result, binary: true, reason: '文件超过 1 MiB，仅显示信息' };
      const afterOpen = await lstat(file);
      if (afterOpen.isSymbolicLink() || afterOpen.ino !== stat.ino || afterOpen.dev !== stat.dev) throw new Error('文件在读取时已变化，请刷新');
      const buffer = Buffer.alloc(stat.size + 1); let length = 0;
      while (length < buffer.length) {
        const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
        if (!bytesRead) break;
        length += bytesRead;
      }
      if (length > stat.size) return { ...result, binary: true, reason: '读取时文件仍在增长，请刷新后重试' };
      const bytes = buffer.subarray(0, length);
      if (bytes.includes(0)) return { ...result, binary: true, reason: '二进制文件，仅显示信息' };
      try { return { ...result, text: new TextDecoder('utf-8', { fatal: true }).decode(bytes) }; }
      catch { return { ...result, binary: true, reason: '不是 UTF-8 文本，仅显示信息' }; }
    } finally { await handle.close(); }
  }
  async prepare(projectId, id, count) {
    if (!uuid(id) || !Number.isInteger(count) || count < 2 || count > 6) throw new Error('无效的隔离工作区计划');
    const project = await this.project(projectId), root = project.path;
    const top = (await this.command(root, ['rev-parse', '--show-toplevel'])).trim();
    if (path.resolve(top).toLowerCase() !== root.toLowerCase()) throw new Error('并行协作请选择 Git 仓库根目录');
    const base = (await this.command(root, ['rev-parse', '--verify', 'HEAD^{commit}'])).trim();
    const tree = await this.command(root, ['ls-tree', '-r', base]);
    if (/^(120000|160000) /m.test(tree)) throw new Error('包含符号链接或子模块的仓库暂用顺序接力');
    const dirty = !!(await this.command(root, ['status', '--porcelain=v1', '--untracked-files=normal'])).trim();
    const lanes = [];
    for (let index = 0; index <= count; ++index) {
      const directory = path.join(this.directory, id, index === count ? 'review' : `worker-${index + 1}`);
      await mkdir(path.dirname(directory), { recursive: true });
      await this.command(root, ['worktree', 'add', '--detach', '--no-checkout', directory, base]);
      await this.command(directory, ['checkout', '--detach', base]);
      const registered = await this.addProject({ path: directory });
      const canonical = await realpath(directory);
      const added = registered.find((row) => path.resolve(row.path).toLowerCase() === canonical.toLowerCase() || path.resolve(row.path).toLowerCase() === directory.toLowerCase());
      if (!added) throw new Error('隔离工作区登记未确认，已保留目录供核对');
      lanes.push({ projectId: added.id, path: directory });
    }
    return { base, dirty, lanes: lanes.slice(0, count), review: lanes[count] };
  }
  async collect(run, guard = () => {}) {
    guard();
    if (!uuid(run.id) || run.review.path !== path.join(this.directory, run.id, 'review')) throw new Error('汇总工作区归属不匹配');
    await this.workspace(run.review.path);
    if (run.graph) {
      const conflicts = [];
      for (const index of graphOrder(run.steps)) {
        guard();
        const patch = await this.graphPatch(run, index);
        if (!patch.length) continue;
        try { await this.workspace(run.review.path); await this.command(run.review.path, ['apply', '--3way', '--index', '--whitespace=nowarn', this.graphPatchFile(run, index)]); }
        catch (error) { guard(); conflicts.push({ step: index + 1, message: `${error.message}；冻结补丁保留，请核对未汇入节点。` }); break; }
      }
      return conflicts;
    }
    const conflicts = [];
    const patches = [];
    for (let index = 0; index < run.lanes.length; ++index) {
      guard();
      const lane = run.lanes[index];
      const expected = path.join(this.directory, run.id, `worker-${index + 1}`);
      if (path.resolve(lane.path) !== expected || path.resolve(run.review.path) !== path.join(this.directory, run.id, 'review')) throw new Error('工作区归属不匹配');
      const tree = await this.treeSnapshot(lane.path, run.base);
      guard();
      // Tree refs retain snapshots without creating commits or changing the Agent's index.
      await this.command(lane.path, ['update-ref', `refs/agent-studio/${run.id}/${index}`, tree]);
      const patch = await this.command(lane.path, ['diff', '--binary', '--no-ext-diff', '--no-textconv', run.base, tree], { encoding: null });
      const patchFile = path.join(this.directory, run.id, `worker-${index + 1}.patch`);
      guard();
      await writeFile(patchFile, patch, { mode: 0o600 });
      patches.push({ patch, patchFile });
    }
    for (const [index, { patch, patchFile }] of patches.entries()) {
      guard();
      if (patch.length) {
        try { await this.workspace(run.review.path); await this.command(run.review.path, ['apply', '--3way', '--index', '--whitespace=nowarn', patchFile]); }
        catch (error) { guard(); conflicts.push({ step: index + 1, message: `${error.message}；本分支及其后分支的完整补丁已保留，请核对后手工汇入。` }); break; }
      }
    }
    return conflicts;
  }
  async integrationSources(run) {
    if (!uuid(run.id) || !/^[0-9a-f]{40,64}$/.test(run.base) || run.review?.path !== path.join(this.directory, run.id, 'review') || !Array.isArray(run.steps) || run.steps.length !== run.lanes?.length) throw new Error('汇入恢复归属不匹配');
    await this.workspace(run.review.path);
    if (await realpath((await this.project(run.review.projectId)).path) !== await realpath(run.review.path)) throw new Error('登记的汇总项目已变化');
    const sources = [];
    for (const index of run.graph ? graphOrder(run.steps) : run.steps.map((_, index) => index)) {
      const lane = run.lanes[index], turnId = run.steps[index].turnId;
      if (!uuid(turnId) || lane.path !== path.join(this.directory, run.id, `worker-${index + 1}`)) throw new Error('分支恢复归属不匹配');
      await this.workspace(lane.path);
      if (await realpath((await this.project(lane.projectId)).path) !== await realpath(lane.path)) throw new Error('登记的分支项目已变化');
      let tree, patch, source, original;
      if (run.graph) {
        tree = lane.resultTree; patch = await this.graphPatch(run, index); source = 'pinned'; original = this.graphPatchFile(run, index);
      } else {
        const pinned = (await this.command(lane.path, ['for-each-ref', '--format=%(objectname)', `refs/agent-studio/${run.id}/${index}`])).trim();
        tree = pinned || await this.treeSnapshot(lane.path, run.base); source = pinned ? 'pinned' : 'current';
        patch = await this.command(lane.path, ['diff', '--binary', '--no-ext-diff', '--no-textconv', run.base, tree], { encoding: null });
        original = path.join(this.directory, run.id, `worker-${index + 1}.patch`);
      }
      if (!/^[0-9a-f]{40,64}$/.test(tree) || (await this.command(lane.path, ['cat-file', '-t', tree])).trim() !== 'tree' || patch.length > 24 * 1024 * 1024) throw new Error('汇入成果树或补丁无效');
      const patchDigest = createHash('sha256').update(patch).digest('hex');
      let originalDigest = null;
      try { const file = await this.resolve(this.directory, path.relative(this.directory, original)); const stat = await lstat(file); if (!stat.isFile() || stat.size > 24 * 1024 * 1024) throw new Error('汇入补丁类型或大小无效'); originalDigest = createHash('sha256').update(await readFile(file)).digest('hex'); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
      sources.push({ index, turnId, tree, source, patchDigest, originalDigest, patch, file: originalDigest === patchDigest ? original : path.join(this.directory, run.id, `${turnId}.integration.patch`) });
    }
    return sources;
  }
  async integrationPlan(run) {
    const sources = await this.integrationSources(run), currentTree = await this.treeSnapshot(run.review.path, run.base);
    const staged = await this.command(run.review.path, ['ls-files', '--stage', '-z']);
    const unmerged = [...new Set(staged.split('\0').filter((row) => /^[^\t]+ [123]\t/.test(row)).map((row) => row.slice(row.indexOf('\t') + 1)))];
    const indexTree = unmerged.length ? null : (await this.command(run.review.path, ['write-tree'])).trim();
    const indexFile = path.join(this.directory, run.id, `${randomUUID()}.index`), extra = { env: { GIT_INDEX_FILE: indexFile } }, trees = [], temporary = [];
    let conflictAt = null;
    try {
      await this.command(run.review.path, ['read-tree', run.base], extra); trees.push((await this.command(run.review.path, ['write-tree'], extra)).trim());
      for (const source of sources) {
        if (source.patch.length) {
          const file = path.join(this.directory, run.id, `${randomUUID()}.integration-check.patch`); temporary.push(file); await writeFile(file, source.patch, { flag: 'wx', mode: 0o600 });
          try { await this.command(run.review.path, ['apply', '--cached', '--3way', '--whitespace=nowarn', file], extra); }
          catch { conflictAt = source.index; break; }
        }
        trees.push((await this.command(run.review.path, ['write-tree'], extra)).trim());
      }
    } finally { await Promise.all([indexFile, ...temporary].map((file) => rm(file, { force: true }))); }
    const prefix = trees.lastIndexOf(currentTree), indexPrefix = trees.lastIndexOf(indexTree);
    return { kind: 'integration', currentTree, indexTree, indexDigest: createHash('sha256').update(staged).digest('hex'), unmerged: unmerged.slice(0, 1000), unmergedTruncated: unmerged.length > 1000, trees, prefix, total: sources.length, conflictAt,
      canContinue: conflictAt === null && prefix >= 0 && indexPrefix >= 0 && indexPrefix <= prefix,
      proofs: sources.map(integrationProof) };
  }
  async recoverIntegration(run, plan, mode, guard) {
    if (!['continue', 'review'].includes(mode)) throw new Error('请选择补齐汇入或保留当前文件转入审阅');
    if (JSON.stringify(await this.integrationPlan(run)) !== JSON.stringify(plan)) throw new Error('汇入文件、索引或补丁已变化，请重新读取恢复预览');
    if (mode === 'continue' && !plan.canContinue) throw new Error('当前文件不是已知汇入前缀，请保留并转入审阅');
    const sources = await this.integrationSources(run);
    if (JSON.stringify(sources.map(integrationProof)) !== JSON.stringify(plan.proofs)) throw new Error('冻结成果已变化，请重新读取恢复预览');
    for (const source of sources) {
      guard();
      if (source.originalDigest !== source.patchDigest) {
        try { await writeFile(source.file, source.patch, { flag: 'wx', mode: 0o600 }); }
        catch (error) { if (error.code !== 'EEXIST') throw error; const file = await this.resolve(this.directory, path.relative(this.directory, source.file)); if ((await lstat(file)).size !== source.patch.length || !(await readFile(file)).equals(source.patch)) throw new Error('恢复补丁已有不同内容，原文件已保留'); }
      }
    }
    guard();
    if (await this.treeSnapshot(run.review.path, run.base) !== plan.currentTree || createHash('sha256').update(await this.command(run.review.path, ['ls-files', '--stage', '-z'])).digest('hex') !== plan.indexDigest) throw new Error('汇入工作区已变化，已保留文件');
    if (mode === 'continue') {
      if (plan.indexTree !== plan.currentTree) { guard(); await this.command(run.review.path, ['read-tree', plan.currentTree]); }
      for (let offset = plan.prefix; offset < sources.length; offset++) {
        const source = sources[offset]; guard();
        if (source.patch.length) await this.command(run.review.path, ['apply', '--3way', '--index', '--whitespace=nowarn', source.file]);
        if (await this.treeSnapshot(run.review.path, run.base) !== plan.trees[offset + 1]) throw new Error('恢复期间出现新的文件修改，已暂停且保留文件');
      }
    }
    guard();
    return mode === 'continue' ? [] : [{ step: plan.conflictAt === null ? Math.max(1, plan.prefix + 1) : plan.conflictAt + 1,
      message: `保留当前文件和索引进入审阅，未确认全部自动汇入。请核对冲突、额外编辑及以下完整冻结补丁：${sources.map((source) => `${source.index + 1}:${path.basename(source.file)}`).join('；')}` }];
  }
  async treeSnapshot(directory, base) {
    await this.workspace(directory);
    const indexFile = path.join(path.dirname(directory), `${randomUUID()}.index`);
    const extra = { env: { GIT_INDEX_FILE: indexFile } };
    try {
      const files = (await this.command(directory, ['ls-files', '-z', '--modified', '--others', '--exclude-standard'])).split('\0').filter(Boolean);
      if (files.length > 20000) throw new Error('分支文件过多，已保留工作区供手工审阅');
      for (const file of files) {
        try { await this.resolve(directory, file); }
        catch (error) { if (error.code !== 'ENOENT') throw error; await this.existingParent(directory, file); }
      }
      await this.command(directory, ['read-tree', base], extra);
      await this.command(directory, ['add', '-A', '--', '.'], extra);
      const tree = (await this.command(directory, ['write-tree'], extra)).trim();
      const entries = await this.command(directory, ['ls-tree', '-r', tree]);
      if (/^(120000|160000) /m.test(entries)) throw new Error('分支成果包含链接或子模块，已保留且未汇入');
      return tree;
    } finally { await rm(indexFile, { force: true }); }
  }
  async workspace(directory) {
    const parent = path.dirname(directory);
    if (path.dirname(parent) !== this.directory || !uuid(path.basename(parent)) || !/^(review|worker-[1-6])$/.test(path.basename(directory))) throw new Error('工作区路径归属不匹配');
    if ((await lstat(this.directory)).isSymbolicLink()) throw new Error('工作区根目录不能是链接');
    await this.resolve(this.directory, path.relative(this.directory, directory));
    const marker = await lstat(path.join(directory, '.git'));
    if (marker.isSymbolicLink() || !marker.isFile()) throw new Error('候选目录不是登记的独立 Git 工作区');
    const env = await this.restoreGitEnvironment(directory, marker);
    if (await realpath((await this.command(directory, ['rev-parse', '--show-toplevel'], { env })).trim()) !== await realpath(directory)) throw new Error('候选目录不是登记的独立 Git 工作区');
    const gitDir = await realpath((await this.command(directory, ['rev-parse', '--absolute-git-dir'], { env })).trim());
    const common = await realpath(path.resolve(directory, (await this.command(directory, ['rev-parse', '--git-common-dir'], { env })).trim()));
    if (path.dirname(path.dirname(gitDir)) !== common || path.basename(path.dirname(gitDir)) !== 'worktrees'
      || await realpath(path.resolve(gitDir, (await readFile(path.join(gitDir, 'gitdir'), 'utf8')).trim())) !== await realpath(path.join(directory, '.git'))) throw new Error('Git 工作区登记已变化，未操作候选目录');
  }
  async restoreGitEnvironment(directory, marker) {
    if (process.platform !== 'win32' || path.join(directory, '.git').length < 259) return undefined;
    const file = path.join(directory, '.git');
    marker ??= await lstat(file);
    if (!marker.isFile() || marker.isSymbolicLink() || marker.size > 4096) throw new Error('工作树登记标记无效');
    const link = /^gitdir: ([^\r\n]+)$/i.exec((await readFile(file, 'utf8')).trim())?.[1];
    if (!link || path.isAbsolute(link)) return undefined;
    const admin = path.resolve(directory, link);
    const root = path.join(this.data, 'desktop-backup-git');
    const relative = path.relative(root, admin).split(path.sep);
    if (relative.length !== 3 || !/^[0-9a-z]{1,4}$/.test(relative[0]) || relative[1] !== 'worktrees') return undefined;
    if (await realpath(admin) !== admin ||
        await realpath(path.resolve(admin, (await readFile(path.join(admin, 'gitdir'), 'utf8')).trim())) !== await realpath(file)) throw new Error('恢复工作树登记与目标不匹配');
    // Read the authenticated pointer in Node because Git expands its .git filename before discovering the short admin directory.
    return { GIT_DIR: path.relative(directory, admin).split(path.sep).join('/'), GIT_WORK_TREE: '.' };
  }
  async audit(run) {
    if (!uuid(run.id) || run.review?.path !== path.join(this.directory, run.id, 'review') || !/^[0-9a-f]{40,64}$/.test(run.base)) throw new Error('审阅工作区归属不匹配');
    if (await realpath(run.review.path) !== await realpath((await this.project(run.review.projectId)).path)) throw new Error('登记的审阅项目已变化');
    const raw = await this.command(run.review.path, ['ls-files', '--unmerged', '-z']);
    const unmerged = [...new Set(raw.split('\0').filter(Boolean).map((row) => row.slice(row.indexOf('\t') + 1)))];
    const tree = await this.treeSnapshot(run.review.path, run.base);
    await this.command(run.review.path, ['update-ref', `refs/agent-studio/${run.id}/review`, tree]);
    const stats = (await this.command(run.review.path, ['diff', '--numstat', '-z', '--no-renames', '--no-ext-diff', '--no-textconv', run.base, tree])).split('\0').filter(Boolean);
    const files = stats.slice(0, 1000).map((row) => { const [add, del, ...name] = row.split('\t'); return { file: name.join('\t'), add: add === '-' ? null : Number(add), del: del === '-' ? null : Number(del), binary: add === '-' }; });
    return { base: run.base, tree, unmerged: unmerged.slice(0, 1000), files, truncated: stats.length > 1000 || unmerged.length > 1000 };
  }
  async retainAcceptance(run, tree) {
    await this.command(run.review.path, ['update-ref', `refs/agent-studio/${run.id}/accepted/${tree}`, tree]);
  }
  async graphPatch(run, index) {
    const lane = run.lanes[index], step = run.steps[index];
    if (!lane || !uuid(step?.turnId) || !/^[0-9a-f]{64}$/.test(lane.patchDigest)) throw new Error('节点成果尚未冻结');
    const file = await this.resolve(this.directory, path.relative(this.directory, this.graphPatchFile(run, index)));
    if ((await lstat(file)).size > 24 * 1024 * 1024) throw new Error('节点补丁超过上限');
    const patch = await readFile(file);
    if (patch.length > 24 * 1024 * 1024 || createHash('sha256').update(patch).digest('hex') !== lane.patchDigest) throw new Error('节点补丁已变化，未重新生成');
    return patch;
  }
  graphPatchFile(run, index) {
    if (!uuid(run.id) || !uuid(run.steps[index]?.turnId)) throw new Error('节点补丁归属无效');
    return path.join(this.directory, run.id, `${run.steps[index].turnId}${run.lanes[index].recoveredPatch ? '.recovered' : ''}.patch`);
  }
  async graphRecoveryPlan(run, index) {
    const lane = run.lanes[index], step = run.steps[index];
    if (!uuid(run.id) || !uuid(step?.turnId) || lane?.path !== path.join(this.directory, run.id, `worker-${index + 1}`)) throw new Error('恢复工作区归属不匹配');
    await this.workspace(lane.path);
    if (await realpath((await this.project(lane.projectId)).path) !== await realpath(lane.path)) throw new Error('登记的节点项目已变化');
    const currentTree = await this.treeSnapshot(lane.path, run.base);
    const indexTree = (await this.command(lane.path, ['write-tree'])).trim();
    if (step.phase === 'sealing') {
      const ref = `refs/agent-studio/${run.id}/node-${index}/${step.turnId}`;
      const pinned = (await this.command(lane.path, ['for-each-ref', '--format=%(objectname)', ref])).trim();
      if (pinned && !/^[0-9a-f]{40,64}$/.test(pinned)) throw new Error('冻结引用无效');
      const targetTree = pinned || currentTree;
      if ((await this.command(lane.path, ['cat-file', '-t', targetTree])).trim() !== 'tree') throw new Error('冻结引用不是成果树');
      const patch = await this.command(lane.path, ['diff', '--binary', '--no-ext-diff', '--no-textconv', lane.seedTree || run.base, targetTree], { encoding: null });
      const patchDigest = createHash('sha256').update(patch).digest('hex');
      const files = [];
      for (const suffix of ['', '.recovered']) {
        try { const file = await this.resolve(this.directory, path.join(run.id, `${step.turnId}${suffix}.patch`)); const info = await lstat(file); if (!info.isFile() || info.size > 24 * 1024 * 1024) throw new Error('补丁类型或大小无效'); files.push(createHash('sha256').update(await readFile(file)).digest('hex')); }
        catch (error) { if (error.code !== 'ENOENT') throw error; files.push(null); }
      }
      if (files[0] !== null && files[0] !== patchDigest && files[1] !== null && files[1] !== patchDigest) throw new Error('两个补丁均与冻结成果不符，文件保留，请人工核对');
      return { kind: 'seal', currentTree, indexTree, targetTree, source: pinned ? 'pinned' : 'current', patchDigest, files };
    }
    if (lane.seedStatus !== 'preparing' || step.phase !== 'queued' || step.inputDigest || step.attempts?.length) throw new Error('此节点不支持依赖汇入恢复');
    const ancestors = graphAncestors(run.steps, index), proofs = [], trees = [];
    const indexFile = path.join(path.dirname(lane.path), `${randomUUID()}.index`), extra = { env: { GIT_INDEX_FILE: indexFile } };
    try {
      await this.command(lane.path, ['read-tree', run.base], extra);
      trees.push((await this.command(lane.path, ['write-tree'], extra)).trim());
      for (const ancestor of ancestors) {
        if (run.steps[ancestor].phase !== 'completed') throw new Error('上游节点尚未完成');
        const patch = await this.graphPatch(run, ancestor);
        proofs.push({ index: ancestor, turnId: run.steps[ancestor].turnId, digest: run.lanes[ancestor].patchDigest });
        if (patch.length) await this.command(lane.path, ['apply', '--cached', '--3way', '--whitespace=nowarn', this.graphPatchFile(run, ancestor)], extra);
        trees.push((await this.command(lane.path, ['write-tree'], extra)).trim());
      }
    } finally { await rm(indexFile, { force: true }); }
    const prefix = trees.lastIndexOf(currentTree), staged = trees.lastIndexOf(indexTree);
    if (prefix < 0 || staged < 0 || staged > prefix) throw new Error('工作区或暂存区不匹配已校验的依赖前缀，未覆盖文件，请人工核对');
    return { kind: 'seed', currentTree, indexTree, targetTree: trees.at(-1), prefix, trees, proofs };
  }
  async recoverGraphNode(run, index, plan, guard) {
    const lane = run.lanes[index], step = run.steps[index];
    guard(); await this.workspace(lane.path);
    if (await this.treeSnapshot(lane.path, run.base) !== plan.currentTree || (await this.command(lane.path, ['write-tree'])).trim() !== plan.indexTree) throw new Error('工作区在校验后已变化，未执行恢复');
    if (plan.kind === 'seed') {
      if (plan.indexTree !== plan.currentTree) { guard(); await this.command(lane.path, ['read-tree', plan.currentTree]); }
      for (let offset = plan.prefix; offset < plan.proofs.length; offset++) {
        const ancestor = plan.proofs[offset].index;
        const patch = await this.graphPatch(run, ancestor);
        guard(); if (patch.length) await this.command(lane.path, ['apply', '--3way', '--index', '--whitespace=nowarn', this.graphPatchFile(run, ancestor)]);
        if (await this.treeSnapshot(lane.path, run.base) !== plan.trees[offset + 1]) throw new Error('恢复中的工作区已变化，已暂停且保留文件');
      }
      return { seedTree: plan.targetTree, seedStatus: 'ready' };
    }
    guard();
    if (plan.source === 'current') await this.command(lane.path, ['update-ref', `refs/agent-studio/${run.id}/node-${index}/${step.turnId}`, plan.targetTree, '0'.repeat(plan.targetTree.length)]);
    const patch = await this.command(lane.path, ['diff', '--binary', '--no-ext-diff', '--no-textconv', lane.seedTree || run.base, plan.targetTree], { encoding: null });
    if (createHash('sha256').update(patch).digest('hex') !== plan.patchDigest) throw new Error('冻结成果已变化');
    const recoveredPatch = plan.files[0] !== null && plan.files[0] !== plan.patchDigest, slot = recoveredPatch ? 1 : 0;
    guard();
    if (plan.files[slot] === null) await writeFile(this.graphPatchFile({ ...run, lanes: run.lanes.map((entry, i) => i === index ? { ...entry, recoveredPatch } : entry) }, index), patch, { flag: 'wx', mode: 0o600 });
    return { resultTree: plan.targetTree, patchDigest: plan.patchDigest, recoveredPatch, recoveredFrom: plan.source };
  }
  async seedGraphNode(run, index) {
    const lane = run.lanes[index]; await this.workspace(lane.path);
    if (lane.path !== path.join(this.directory, run.id, `worker-${index + 1}`)) throw new Error('节点工作区归属不匹配');
    const baseTree = (await this.command(lane.path, ['rev-parse', `${run.base}^{tree}`])).trim();
    if (await this.treeSnapshot(lane.path, run.base) !== baseTree) throw new Error('待执行节点已有修改，未覆盖');
    for (const ancestor of graphAncestors(run.steps, index)) {
      const patch = await this.graphPatch(run, ancestor);
      if (patch.length) await this.command(lane.path, ['apply', '--3way', '--index', '--whitespace=nowarn', this.graphPatchFile(run, ancestor)]);
    }
    return this.treeSnapshot(lane.path, run.base);
  }
  async sealGraphNode(run, index) {
    const lane = run.lanes[index], step = run.steps[index]; await this.workspace(lane.path);
    if (!uuid(run.id) || !uuid(step.turnId) || lane.path !== path.join(this.directory, run.id, `worker-${index + 1}`)) throw new Error('节点冻结归属不匹配');
    const tree = await this.treeSnapshot(lane.path, run.base);
    await this.command(lane.path, ['update-ref', `refs/agent-studio/${run.id}/node-${index}/${step.turnId}`, tree]);
    const patch = await this.command(lane.path, ['diff', '--binary', '--no-ext-diff', '--no-textconv', lane.seedTree || run.base, tree], { encoding: null });
    await writeFile(path.join(this.directory, run.id, `${step.turnId}.patch`), patch, { flag: 'wx', mode: 0o600 });
    return { resultTree: tree, patchDigest: createHash('sha256').update(patch).digest('hex') };
  }
  async deliveryFile(folder, name, cap) {
    const file = await this.resolve(folder, name), info = await lstat(file);
    if (!info.isFile() || info.size > cap) throw new Error('交付文件类型或大小无效');
    const value = await readFile(file);
    if (value.length > cap) throw new Error('交付文件超过限制');
    return value;
  }
  async deliveryManifest(run, deliveryId) {
    if (!uuid(run.id) || !uuid(deliveryId) || !Array.isArray(run.steps)) throw new Error('交付标识无效');
    if ((await lstat(this.directory)).isSymbolicLink()) throw new Error('交付根目录不能是链接');
    const folder = await this.resolve(this.directory, path.join(run.id, 'deliveries', deliveryId));
    const manifest = JSON.parse(await this.deliveryFile(folder, 'manifest.json', 65536));
    const candidates = [...run.steps.map((step) => [step, ...(step.attempts || [])]), [run.reviewer, ...(run.reviewHistory || [])]];
    if (manifest.version !== 1 || manifest.id !== deliveryId || manifest.runId !== run.id || manifest.base !== run.base || !/^[0-9a-f]{40,64}$/.test(manifest.tree)
      || !Array.isArray(manifest.sources) || manifest.sources.length !== candidates.length
      || !manifest.sources.every((source, index) => source && typeof source.truncated === 'boolean' && candidates[index].some((step) => step.turnId === source.turnId && step.sessionId === source.sessionId && step.configId === source.configId))
      || manifest.turnId !== manifest.sources.at(-1).turnId || !Array.isArray(manifest.files) || manifest.files.length !== 2
      || manifest.files.some((file, index) => !file || file.name !== ['report.md', 'changes.patch'][index] || !Number.isSafeInteger(file.bytes) || file.bytes < 0 || file.bytes > (index ? 24 * 1024 * 1024 : 256 * 1024) || !/^[0-9a-f]{64}$/.test(file.sha256))) throw new Error('交付清单或来源不匹配');
    return { folder, manifest };
  }
  async delivery(run, deliveryId) {
    try {
      const { folder, manifest } = await this.deliveryManifest(run, deliveryId);
      let report;
      for (const [index, file] of manifest.files.entries()) {
        const value = await this.deliveryFile(folder, file.name, index ? 24 * 1024 * 1024 : 256 * 1024);
        if (value.length !== file.bytes || createHash('sha256').update(value).digest('hex') !== file.sha256) throw new Error('交付文件校验失败');
        if (!index) report = value.toString('utf8');
      }
      return { id: run.id, turnId: manifest.turnId, deliveryId, tree: manifest.tree, folder, report };
    } catch (error) { throw new Error(`交付未通过校验，文件已保留且未改写（${error.message}）`); }
  }
  async deliveries(run) {
    if (!uuid(run.id)) throw new Error('任务标识无效');
    let root;
    try { root = await this.resolve(this.directory, path.join(run.id, 'deliveries')); }
    catch (error) { if (error.code === 'ENOENT') return { id: run.id, entries: [], truncated: false }; throw error; }
    if ((await lstat(this.directory)).isSymbolicLink()) throw new Error('交付根目录不能是链接');
    const names = (await readdir(root)).filter(uuid);
    if (names.length > 1000) throw new Error('交付记录超过1000个目录，请按已保存路径查阅；文件未删除');
    const entries = [];
    for (const deliveryId of names) {
      try {
        const { folder, manifest } = await this.deliveryManifest(run, deliveryId), info = await lstat(path.join(folder, 'manifest.json'));
        entries.push({ deliveryId, turnId: manifest.turnId, tree: manifest.tree, modifiedAt: info.mtimeMs });
      } catch { entries.push({ deliveryId, error: '清单不可读或来源不匹配；文件保留', modifiedAt: 0 }); }
    }
    entries.sort((a, b) => b.modifiedAt - a.modifiedAt || a.deliveryId.localeCompare(b.deliveryId));
    return { id: run.id, entries: entries.slice(0, 50), truncated: entries.length > 50 };
  }
  async deliver(run, deliveryId, tree, report, sources) {
    if (!uuid(deliveryId) || !/^[0-9a-f]{40,64}$/.test(tree) || run.acceptance?.tree !== tree || run.acceptance.turnId !== run.reviewer.turnId) throw new Error('请先验收当前候选快照');
    const audit = await this.audit(run);
    if (audit.tree !== tree || audit.unmerged.length || audit.truncated) throw new Error('候选文件或冲突状态已变化，请重新读取并验收');
    const root = path.join(this.directory, run.id, 'deliveries'), folder = path.join(root, deliveryId);
    await mkdir(root, { recursive: true }); await this.resolve(this.directory, path.relative(this.directory, root));
    const hash = (value) => createHash('sha256').update(value).digest('hex');
    const receipt = async () => {
      try {
      const { manifest } = await this.deliveryManifest(run, deliveryId);
      if (manifest.turnId !== run.reviewer.turnId || manifest.tree !== tree || JSON.stringify(manifest.sources) !== JSON.stringify(sources)) throw new Error('交付标识已用于其他内容，文件已保留');
      return this.delivery(run, deliveryId);
      } catch (error) { throw new Error(`交付目录未完成或已变化，文件已保留；请新建导出：${folder}（${error.message}）`); }
    };
    try { await mkdir(folder); } catch (error) { if (error.code === 'EEXIST') return receipt(); throw error; }
    await this.command(run.review.path, ['update-ref', `refs/agent-studio/${run.id}/deliveries/${deliveryId}`, tree]);
    const patch = await this.command(run.review.path, ['diff', '--binary', '--no-ext-diff', '--no-textconv', run.base, tree], { encoding: null });
    const files = [];
    // Exclusive writes preserve incomplete exports for inspection instead of overwriting them.
    for (const [name, value] of [['report.md', report], ['changes.patch', patch]]) {
      await writeFile(path.join(folder, name), value, { flag: 'wx', mode: 0o600 }); files.push({ name, bytes: Buffer.byteLength(value), sha256: hash(value) });
    }
    await writeFile(path.join(folder, 'manifest.json'), JSON.stringify({ version: 1, id: deliveryId, runId: run.id, turnId: run.reviewer.turnId, base: run.base, tree, sources, files }, null, 2), { flag: 'wx', mode: 0o600 });
    return receipt();
  }
}
