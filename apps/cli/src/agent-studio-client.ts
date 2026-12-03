// Local desktop author replica. Execution and Roost history stay daemon-owned.
import './utils/sqlite-runtime-support';
import { sharedHistoryText, sharedContextPrompt, sourceHistoryEntry, encodeSharedSources, decodeSharedSources,
  summarizeSharedSources, type SharedSourceEntry } from './agent-studio-context';
import net from 'node:net';
import http from 'node:http';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { mkdir, readFile, rename, rm, writeFile, lstat, realpath, open, readdir, access } from 'node:fs/promises';
import { LoroRepo } from 'loro-repo';
import { FileSystemStorageAdaptor } from 'loro-repo/storage/filesystem';
import { z } from 'zod';
import type { LoroDocumentManager as DocumentManager, SessionDocument, RestoredSessionSnapshot, RestoredForkTargetSnapshot } from './lib/loro/doc';
import type { ScheduleStore as ScheduleLedger } from './lib/schedules/schedule-store';
import type { RestoredScheduleSnapshot } from './lib/schedules/schedule-documents';
import type { LodyOperationStore as OperationLedger, RestoredOperationScope } from './orchestration/operation-store';
import { restoredExecutionReview } from './lib/loro/restored-execution-review';
import type { RestoredMachineCommandsSnapshot } from './lib/loro/restored-machine-commands';
import { RestoredManagedWorktreeSchema, RestoredProjectRelocationSchema, restoredProjectCatalog, relocateRestoredProjectPaths, verifyRestoredProjectPaths, type RestoredProjectPathsSnapshot } from './lib/loro/restored-project-paths';
import { LocalLoroTransportAdapter } from '@lody/shared/local-loro-transport';
import {
  LocalLoroDataPlaneServerMessageSchema, createSessionControlPlaneMirror,
  BUILTIN_AGENTS, REGISTRY_ACP_AGENTS, isBuiltinAgentType, getRegistryAcpLaunchKind,
  LOCAL_LORO_DATA_PLANE_PROTOCOL_VERSION, LOCAL_LORO_DATA_PLANE_MAX_FRAME_BYTES,
  createJsonLineSplitter, getMachineFlockDocId, getMachineFlockAgentConfigs,
  getMachineFlockAcpCapabilities, readMachineFlockRowsFromFlock, getAcpCapabilityCacheKey,
  getMachineRoomId, getSessionRoomId, getSessionIdFromRoomId, isSessionDocRoomId,
  resolveNewSessionHistoryBackend, SessionStatusFactory, normalizeMagpieGateway, readSessionOperationTargets,
  hasPendingUserTurnActivation, ProjectRefSchema, SessionForkResponseSchema, SessionForkOriginMetaSchema,
  type MachineId, type WorkspaceId, type SessionId, type SessionMeta, type MachineMeta, type SessionLegacyMetaFields,
  type AgentConfigMeta, type AgentConfigId, type LocalProjectId, type LocalSessionControlRequest, type AcpCapabilityCacheEntry,
  type LocalLoroDataPlaneClientMessage, type LocalLoroDataPlaneServerMessage,
  type SessionControlPlaneState,
} from '@lody/shared';
import { LocalSessionControlResponseSchema, LocalMachineRpcResponseSchema, SessionTerminateResponseSchema, SessionGoalResponseSchema, resolveLatestSessionGoalFromHistory, SessionActiveInvocationContextResultSchema, SessionActivityIndexResultSchema, SessionDispatchTurnResponseSchema } from '@lody/shared';
import { getLocalLoroDataPlaneSocketPath } from '@lody/shared/node/local-ipc';
import { acquireLocalCliHostLease } from '@lody/shared/node/local-cli-host-lease';
import { upsertMachineAgentConfig } from './lib/agent-config-machine-flock';
import { ScheduleCommandSchema, ScheduleControlResponseSchema, ScheduleRegistryRowSchema, ScheduleDefinitionSchema, ScheduleRuntimeRowSchema, ScheduleProposalRuleSchema, scheduleProposalRuleToTrigger, previewSchedule, triggerToRecurrence, machineSupportsSchedulesProtocol } from '@lody/shared';
import { readDesktopMagpieBindings, readMagpieModels, assertDesktopMagpieAvailable, assertZcodeMagpieAvailable } from './agent/magpie-runtime';
import { getAcpBinaryManager } from './agent/acp-binary-manager';
import { desktopCodexExecutable, resolveRegistryAgentACPSetting } from './agent/setting';

export async function withAgentStudioProfileLease<T>(operation: () => Promise<T>): Promise<T> {
  if (process.env.LODY_PLATFORM !== 'local' || !/^[a-f0-9]{32}$/.test(process.env.LODY_LOCAL_RUNTIME_ID ?? '')) {
    throw new Error('资料维护需要独立的本地运行标识');
  }
  const result = await acquireLocalCliHostLease({ instanceId: randomUUID(), mode: 'foreground' });
  if (result.status !== 'acquired') throw new Error('资料仍被引擎使用，请先停止后重试');
  try { return await operation(); }
  finally { await result.lease.close(); }
}

const desktopRestoreSchema = z.object({
  nativeHistories: z.array(z.string()),
  workflows: z.object({ files: z.number().int().nonnegative(), relays: z.number().int().nonnegative(), parallel: z.number().int().nonnegative(), paused: z.number().int().nonnegative(), orphans: z.number().int().nonnegative(), unresolved: z.number().int().nonnegative(), verified: z.literal(true), relocations: z.array(RestoredProjectRelocationSchema).max(70000) }).strict(),
}).strict();

/** Reads only an extracted archive copy. The repo adapter never joins the live transport. */
export async function readAgentStudioRestoredProjects(): Promise<ReturnType<typeof restoredProjectCatalog>> {
  const data = process.env.LODY_DATA_DIR;
  if (process.env.LODY_PLATFORM !== 'local' || !data || !path.isAbsolute(data) || (await lstat(data)).isSymbolicLink() ||
      path.basename(data) !== 'data' || path.basename(path.dirname(data)) !== 'payload' ||
      !/^agent-studio-archive-[A-Za-z0-9]{6}$/.test(path.basename(path.dirname(path.dirname(data))))) throw new Error('只能检查独立的归档项目目录');
  const [{ createCliSqliteRepoStore }, { readLocalWorkspaceCatalogSnapshot }, { readRestoredMachineCommands }] = await Promise.all([
    import('./lib/loro/sqlite-repo-store'), import('./lib/local-workspace-catalog'), import('./lib/loro/restored-machine-commands'),
  ]);
  const catalog = await readLocalWorkspaceCatalogSnapshot(path.join(data, 'workspace-catalog.json')).catch(async error => {
    if ((error as { _tag?: string })._tag !== 'CatalogMissingError' || (await readdir(data)).some(name => name === 'loro-repo' || name === 'orchestration' || name.startsWith('roost-history'))) throw error;
    return undefined;
  });
  if (!catalog) return [];
  if (!catalog.identity || !catalog.machine) throw new Error('暂存身份或机器归属缺失');
  const userId = catalog.identity.userId, machineId = catalog.machine.machineId as MachineId;
  return withAgentStudioProfileLease(async () => {
    const projects: ReturnType<typeof restoredProjectCatalog> = [];
    for (const workspace of catalog.workspaces) {
      const workspaceId = z.string().regex(/^[A-Za-z0-9_-]{1,240}$/).parse(workspace.workspaceId) as WorkspaceId;
      const store = await createCliSqliteRepoStore(workspaceId);
      let repo: LoroRepo | undefined;
      try {
        repo = await LoroRepo.create({ storageAdapter: store.storageAdapter, metaDebounceCommitMs: 0 });
        projects.push(...restoredProjectCatalog(await readRestoredMachineCommands({ repo }, { workspaceId, userId, machineId })));
      } finally {
        if (repo) { try { await repo.destroy(); } finally { store.sqliteStore.close(); } }
        else store.sqliteStore.close();
      }
    }
    return projects;
  });
}

/** Private disk-only read; the source execution engine remains independent. */
export async function reviewAgentStudioRestoredExecution(query: unknown, expected: {sourceDataPath: string; runtimeDigest: string}) {
  const data = process.env.LODY_DATA_DIR;
  if (process.env.LODY_PLATFORM !== 'local' || !data || !path.isAbsolute(data)) throw new Error('恢复审阅需要独立本地副本');
  const {reviewRestoredExecutionDecisions} = await import('./lib/loro/restored-execution-decisions');
  return withAgentStudioProfileLease(() => reviewRestoredExecutionDecisions(data, query, expected));
}

/** Private staged arrangement; no restored execution is started. */
export async function decideAgentStudioRestoredExecution(request: unknown, expected: {sourceDataPath: string; runtimeDigest: string}) {
  const data = process.env.LODY_DATA_DIR;
  if (process.env.LODY_PLATFORM !== 'local' || !data || !path.isAbsolute(data)) throw new Error('恢复安排需要独立本地副本');
  const {decideRestoredExecution} = await import('./lib/loro/restored-execution-decisions');
  return withAgentStudioProfileLease(() => decideRestoredExecution(data, request, expected));
}

/** Private maintenance-process entry; no Agent or execution watcher is constructed. */
export async function prepareAgentStudioRestoredSessions(prepareDesktop: (records: string, context: {
  restorationId: string; sourceRoots: readonly string[]; registeredWorktrees: readonly string[]; installedDataRoot?: string;
  projects: ReturnType<typeof restoredProjectCatalog>; sessions: readonly { sessionId: string; projectId?: string }[];
}) => Promise<z.infer<typeof desktopRestoreSchema>>, installedDataRoot?: string) {
  if (typeof prepareDesktop !== 'function') throw new Error('恢复准备需要桌面流程及私有原生历史的隔离归属');
  if (process.env.LODY_PLATFORM !== 'local') throw new Error('恢复准备仅支持独立本地暂存');
  const supplied = process.env.LODY_DATA_DIR;
  if (!supplied || !path.isAbsolute(supplied) || (await lstat(supplied)).isSymbolicLink()) throw new Error('暂存资料目录无效');
  const data = await realpath(supplied), stage = path.dirname(path.dirname(data));
  if (path.basename(data) !== 'data' || path.basename(path.dirname(data)) !== 'payload' || !path.basename(stage).startsWith('agent-studio-archive-')) throw new Error('只能准备独立归档暂存，不能直接改写当前资料');
  const sourceRootSchema = z.string().min(1).max(32768).refine(value => path.isAbsolute(value) && !value.includes('\0'));
  const receipt = z.object({
    version: z.literal(2), gitLayout: z.literal('relative-worktrees-v1'),
    sourceDataPath: sourceRootSchema, archivedDataPath: sourceRootSchema.optional(),
    sourceDataRoots: z.array(sourceRootSchema).min(1).max(2).optional(),
    externalDestinations: z.array(z.object({
      targetPath: sourceRootSchema, device: z.number().finite(), inode: z.number().finite(),
    }).strict()).optional(),
    registeredWorktrees: z.array(RestoredManagedWorktreeSchema).max(70000).optional(),
    runtimeDigest: z.string().regex(/^[a-f0-9]{64}$/), archiveSha256: z.string().regex(/^[a-f0-9]{64}$/),
    state: z.literal('verified-not-active'), activationAllowed: z.literal(false),
  }).strict().parse(JSON.parse(await readFile(path.join(stage, 'stage.json'), 'utf8')));
  if ((receipt.archivedDataPath === undefined) !== (receipt.externalDestinations === undefined)) throw new Error('换机映射凭据不完整');
  const sourceRoots = receipt.sourceDataRoots ?? [receipt.sourceDataPath], registeredWorktrees = receipt.registeredWorktrees ?? [];
  if (sourceRoots[0] !== (receipt.archivedDataPath ?? receipt.sourceDataPath)) throw new Error('暂存来源路径与归档身份不匹配');
  if (path.resolve(receipt.sourceDataPath).toLowerCase() === data.toLowerCase()) throw new Error('不能把当前资料当作独立暂存');
  if (installedDataRoot !== undefined && (sourceRootSchema.parse(installedDataRoot) !== receipt.sourceDataPath || path.dirname(installedDataRoot) !== path.dirname(stage))) throw new Error('恢复安装位置与暂存凭据不一致');
  return withAgentStudioProfileLease(async () => {
  const id = randomUUID(), restoredAt = Date.now(), records = path.join(data, 'desktop-restore-records', id);
  const claim = await open(path.join(stage, 'sessions-preparation.json'), 'wx', 0o600);
  try { await claim.writeFile(JSON.stringify({ version: 1, id, archiveSha256: receipt.archiveSha256, records, activationAllowed: false })); await claim.sync(); }
  finally { await claim.close(); }
  await mkdir(records, { recursive: true, mode: 0o700 });
  const [{ LoroDocumentManager }, { createRoostNodeSessionBackendFactory }, { readLocalWorkspaceCatalogSnapshot }, { getLogger, routeLoggerToStderr }, { createSessionBackend }, { createCliSqliteRepoStore }, { ScheduleStore }, { retireRestoredSchedules, verifyRestoredSchedules }, { LodyOperationStore, getLodyOperationStorePath }, { retireRestoredMachineCommands, verifyRestoredMachineCommands }, { inspectRestoredForkMarkers, quarantineRestoredForkMarkers, createFileSessionForkOperationStore, withForkOperationLock }, { listAliveRoomIds }] = await Promise.all([
    import('./lib/loro/doc'), import('./session/roost-node-session'), import('./lib/local-workspace-catalog'), import('./utils/logger'), import('./session/session-backend'), import('./lib/loro/sqlite-repo-store'), import('./lib/schedules/schedule-store'), import('./lib/schedules/schedule-documents'), import('./orchestration/operation-store'), import('./lib/loro/restored-machine-commands'), import('./session/session-fork-operation-store'), import('./lib/loro/repo-existence'),
  ]);
  const restoreLogs = routeLoggerToStderr();
  const sessions: Array<{ sessionId: string; projectId?: string; users: number; assistants: number; permissions: number; queued: number; goals: number; verified: boolean }> = [];
  const sessionReviews: Array<ReturnType<typeof restoredExecutionReview> & { workspaceId: WorkspaceId; record: { name: string; sha256: string } }> = [];
  const projects: ReturnType<typeof restoredProjectCatalog> = [];
  const projectPaths: Array<{ workspaceId: WorkspaceId; projects: number; verified: true }> = [];
  const schedules: Array<{ workspaceId: WorkspaceId; paused: number; manualReceipts: number; runs: number; verified: true }> = [];
  const machineCommands: Array<{ workspaceId: WorkspaceId; commands: number; providerSetups: number; providerCancellations: number; launchConfigs: number; legacyCommands: number; agentBindings?: number; verified: true }> = [];
  const forkTargets: Array<{ workspaceId: WorkspaceId; sessionId: SessionId; state: 'missing' | 'completed' | 'failed' | 'interrupted' | 'empty'; hidden: boolean }> = [];
  let operationStore: OperationLedger | undefined, operationScope: RestoredOperationScope | undefined, operationPath: string | undefined;
  let failure: { cause: unknown } | undefined;
  const closeOperations = () => { const owned = operationStore; operationStore = undefined; owned?.close(); };
  const closeWorkspace = async (manager: DocumentManager, store: ScheduleLedger | undefined, cause?: unknown) => {
    const failures: unknown[] = [];
    try { store?.close(); } catch (error) { failures.push(error); }
    try { await manager.cleanUp({ preserveSessionStatus: true }); } catch (error) { failures.push(error); }
    if (failures.length) throw new AggregateError(cause === undefined ? failures : [cause, ...failures], '暂存工作空间操作或关闭未完成');
  };
  // Normal create() owns presence and IPC; restore owns only the staged stores.
  const openManager = async (workspaceId: WorkspaceId, userId: string) => {
    const store = await createCliSqliteRepoStore(workspaceId);
    let repo: LoroRepo | undefined;
    try {
      repo = await LoroRepo.create({ storageAdapter: store.storageAdapter, metaDebounceCommitMs: 0 });
      return new LoroDocumentManager({ repo, workspaceId, userId, metaSub: null, logger: getLogger('studio-restore'), sqliteRepoStore: store, localPlatform: true, ownerHistoryRouter: createRoostNodeSessionBackendFactory({ dbPath: path.join(data, 'roost-history.sqlite3') }) });
    } catch (error) {
      try { if (repo) await repo.destroy(); else store.sqliteStore.close(); }
      catch (closeError) { throw new AggregateError([error, closeError], '暂存存储初始化及关闭均未完成'); }
      throw error;
    }
  };
  try {
    let catalog: Awaited<ReturnType<typeof readLocalWorkspaceCatalogSnapshot>> | undefined;
    try { catalog = await readLocalWorkspaceCatalogSnapshot(path.join(data, 'workspace-catalog.json')); }
    catch (error) {
      if ((error as { _tag?: string })._tag !== 'CatalogMissingError') throw error;
      const entries = await import('node:fs/promises').then(fs => fs.readdir(data));
      if (entries.some(name => name === 'loro-repo' || name === 'schedules.sqlite' || name === 'orchestration' || name === 'session-fork-operations' || name.startsWith('roost-history'))) throw new Error('资料存储存在但项目目录缺失，未假定为空资料');
    }
    if (catalog && (!catalog.identity || !catalog.machine)) throw new Error('暂存身份或机器归属缺失');
    const forkScope = { workspaceIds: catalog?.workspaces.map(row => row.workspaceId) ?? [], machineId: catalog?.machine?.machineId ?? '', userId: catalog?.identity?.userId ?? '' };
    const forkMarkers = await inspectRestoredForkMarkers(forkScope);
    // Preflight every machine ledger before changing sessions; unknown copies are not empty state.
    const orchestration = path.join(data, 'orchestration');
    let orchestrationExists = false;
    try {
      const stat = await lstat(orchestration);
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('暂存后台账本目录无效');
      orchestrationExists = true;
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    if (orchestrationExists) {
      if (!catalog?.identity || !catalog.machine) throw new Error('后台账本缺少可信机器归属');
      operationPath = getLodyOperationStorePath(catalog.machine.machineId);
      if (path.dirname(path.dirname(path.resolve(operationPath))).toLowerCase() !== orchestration.toLowerCase()) throw new Error('后台账本不属于独立暂存');
      const machineKey = path.basename(path.dirname(operationPath));
      for (const entry of await readdir(orchestration, { withFileTypes: true })) {
        if (entry.name !== machineKey || !entry.isDirectory() || entry.isSymbolicLink()) throw new Error('暂存包含未登记机器的后台账本');
        let found = false;
        for (const name of await readdir(path.dirname(operationPath))) {
          if (!['operations.sqlite3', 'operations.sqlite3-wal', 'operations.sqlite3-shm'].includes(name)) throw new Error('暂存后台账本含未知文件');
          const stat = await lstat(path.join(path.dirname(operationPath), name));
          if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) throw new Error('后台账本必须为独立普通文件');
          if (name === 'operations.sqlite3') found = true;
        }
        if (!found) throw new Error('后台账本主文件缺失，未丢弃游离日志');
        const scope: RestoredOperationScope = { workspaceIds: catalog.workspaces.map(row => z.string().regex(/^[A-Za-z0-9_-]{1,240}$/).parse(row.workspaceId) as WorkspaceId), machineId: catalog.machine.machineId as MachineId, userId: catalog.identity.userId };
        operationScope = scope;
        operationStore = new LodyOperationStore(operationPath, Date.now, { maintenance: false });
        operationStore.snapshotForRestore(scope);
      }
    }
    if (catalog) {
      const ledger = new ScheduleStore(path.join(data, 'schedules.sqlite'));
      let failed: { cause: unknown } | undefined;
      try { if (ledger.workspaceIds().some(id => !catalog.workspaces.some(row => row.workspaceId === id))) throw new Error('定时账本包含未登记的工作空间，未改写未知归属'); }
      catch (error) { failed = { cause: error }; throw error; }
      finally { try { ledger.close(); } catch (error) { if (failed) throw new AggregateError([failed.cause, error], '定时账本检查及关闭均未完成'); throw error; } }
    }
    if (forkMarkers.exists) {
      const file = await open(path.join(records, 'fork-markers.json'), 'wx', 0o600);
      try { await file.writeFile(JSON.stringify({ version: 1, restorationId: id, ...forkMarkers })); await file.sync(); }
      finally { await file.close(); }
    }
    if (catalog?.identity && catalog.machine) for (const workspace of catalog.workspaces) {
      const workspaceId = z.string().regex(/^[A-Za-z0-9_-]{1,240}$/).parse(workspace.workspaceId) as WorkspaceId;
      const db = path.join(data, 'loro-repo', workspaceId, 'repo.sqlite3');
      if (!(await lstat(db)).isFile()) throw new Error('暂存工作空间数据库缺失');
      const userId = catalog.identity.userId, machineId = catalog.machine.machineId;
      const manager = await openManager(workspaceId, userId);
      const withOfflineSession = async <T>(sessionId: SessionId, use: (doc: SessionDocument) => Promise<T>, options: { manager?: DocumentManager; historyBackend?: 'loro' | 'roost' } = {}) => {
        const owner = options.manager ?? manager;
        const doc = await owner.getOrCreateSessionDoc(sessionId, { offlineMaintenance: true, historyBackend: options.historyBackend });
        let failed: { cause: unknown } | undefined;
        try { return await use(doc); }
        catch (error) { failed = { cause: error }; throw error; }
        finally {
          try { await owner.cleanSessionDoc(sessionId, { preserveStatus: true }); }
          catch (error) { if (failed) throw new AggregateError([failed.cause, error], '暂存会话操作及关闭均未完成'); throw error; }
        }
      };
      let failed: { cause: unknown } | undefined;
      let scheduleStore: ScheduleLedger | undefined, scheduleProof: RestoredScheduleSnapshot | undefined;
      let scheduleCounts: Awaited<ReturnType<typeof retireRestoredSchedules>> | undefined;
      let commandProof: RestoredMachineCommandsSnapshot | undefined, commandCounts: Awaited<ReturnType<typeof retireRestoredMachineCommands>> | undefined;
      const hiddenForks = new Set<string>();
      const forkProofs: Array<{ snapshot: RestoredForkTargetSnapshot; state: 'completed' | 'failed' | 'interrupted' | 'empty'; backend: 'loro' | 'roost' }> = [];
      const workspaceMarkers = forkMarkers.files.flatMap(file => file.marker?.workspaceId === workspaceId ? [file.marker] : []);
      const candidateRooms = new Set(workspaceMarkers.map(marker => getSessionRoomId(marker.targetSessionId as SessionId)));
      try {
        scheduleStore = new ScheduleStore(path.join(data, 'schedules.sqlite'));
        commandCounts = await retireRestoredMachineCommands({ manager, workspaceId, userId, machineId: machineId as MachineId, restoredAt, retireAgentBindings: receipt.archivedDataPath !== undefined, preserve: async snapshot => {
          const file = await open(path.join(records, `machine-commands-${workspaceId}.json`), 'wx', 0o600);
          try { await file.writeFile(JSON.stringify({ version: 1, restorationId: id, ...snapshot })); await file.sync(); }
          finally { await file.close(); }
          commandProof = snapshot;
          projects.push(...restoredProjectCatalog(snapshot));
        } });
        const aliveForkRooms = new Set(await listAliveRoomIds(manager, room => candidateRooms.has(room)));
        const markerStore = createFileSessionForkOperationStore();
        for (const marker of workspaceMarkers) await withForkOperationLock(marker.targetSessionId as SessionId, async () => {
          const target = marker.targetSessionId as SessionId;
          if (!isDeepStrictEqual(marker, await markerStore.read(target))) throw new Error('恢复分支标记已变化，未使用旧快照');
          if (!aliveForkRooms.has(getSessionRoomId(target))) { forkTargets.push({ workspaceId, sessionId: target, state: 'missing', hidden: true }); return; }
          const meta = await manager.repo.getDocMeta(getSessionRoomId(target));
          const backend = marker.historyBackend ?? z.enum(['loro', 'roost']).default('loro').parse((meta?.meta as Partial<SessionMeta> | undefined)?.historyBackend);
          let snapshot: RestoredForkTargetSnapshot | undefined;
          const result = await withOfflineSession(target, doc => doc.retireRestoredForkTarget(marker, restoredAt, async saved => {
            const file = await open(path.join(records, `fork-target-${target}.json`), 'wx', 0o600);
            try { await file.writeFile(JSON.stringify({ version: 1, restorationId: id, ...saved })); await file.sync(); }
            finally { await file.close(); }
            snapshot = saved;
          }), { historyBackend: backend });
          if (!snapshot) throw new Error('恢复分支目标未保留完整记录');
          forkProofs.push({ snapshot, state: result.state, backend });
          forkTargets.push({ workspaceId, ...result });
          if (result.hidden) hiddenForks.add(target);
        });
        const candidates = (await manager.repo.listDoc()).filter(row => !row.deleted && isSessionDocRoomId(row.docId));
        for (const candidate of candidates) {
          const candidateId = getSessionIdFromRoomId(candidate.docId);
          if (!candidateId) throw new Error('暂存会话房间标识无效');
          if (hiddenForks.has(candidateId)) continue;
          const meta = z.object({ id: z.string().uuid(), machineId: z.string(), userId: z.string(), project: ProjectRefSchema.nullish() }).passthrough().parse(candidate.meta);
          if (meta.machineId !== catalog.machine.machineId || meta.userId !== catalog.identity.userId || getSessionRoomId(meta.id as SessionId) !== candidate.docId) throw new Error('暂存会话归属不明，未改写其他作者的资料');
          let proof: RestoredSessionSnapshot | undefined, recordDigest: string | undefined;
          const counts = await withOfflineSession(meta.id as SessionId, doc => doc.retireRestoredExecution(id, restoredAt, async snapshot => {
              const file = await open(path.join(records, meta.id + '.json'), 'wx', 0o600);
              const raw = JSON.stringify({ version: 1, restorationId: id, ...snapshot });
              try { await file.writeFile(raw); await file.sync(); recordDigest = createHash('sha256').update(raw).digest('hex'); }
              finally { await file.close(); }
              proof = snapshot;
            }));
          if (!proof || !counts || !recordDigest) throw new Error('恢复准备未保留完整回执');
          await withOfflineSession(meta.id as SessionId, async reopened => {
            const after = await reopened.getMetaState(), state = await reopened.getDocState(), backend = await createSessionBackend(reopened);
            if (!after || hasPendingUserTurnActivation(after) || after.acpSessionId || after.externalHistory || (await backend.getMessageQueue()).length || Object.keys(state?.acpRuntimeConfig ?? {}).length || state?.forkOperation?.state === 'preparing') throw new Error('离线重新打开后仍有旧执行控制，未确认准备完成');
            for (const turnId of proof?.pendingUserIds ?? []) {
              const read = await backend.readTurn(turnId);
              if (read.state !== 'ready' || read.turn.status !== 'canceled') throw new Error('重新打开后待执行输入未退役');
            }
            if (proof?.goal?.status === 'active') {
              const read = await backend.readTurn(proof.goalTurnId ?? `profile-restore:${id}:${meta.id}:goal`);
              if (read.state !== 'ready' || resolveLatestSessionGoalFromHistory([read.turn])?.status !== 'paused') throw new Error('重新打开后目标快照未暂停');
            }
          });
          sessionReviews.push({ workspaceId, record: { name: meta.id + '.json', sha256: recordDigest }, ...restoredExecutionReview(proof) });
          sessions.push({ sessionId: meta.id, ...(meta.project?.kind === 'local' ? { projectId: meta.project.localProjectId } : {}), ...counts, verified: true });
        }
        scheduleCounts = await retireRestoredSchedules({ manager, store: scheduleStore, workspaceId, userId, machineId, restorationId: id, restoredAt, preserve: async snapshot => {
          const file = await open(path.join(records, `schedules-${workspaceId}.json`), 'wx', 0o600);
          try { await file.writeFile(JSON.stringify({ version: 1, restorationId: id, ...snapshot })); await file.sync(); }
          finally { await file.close(); }
          scheduleProof = snapshot;
        } });
      } catch (error) { failed = { cause: error }; throw error; }
      finally { await closeWorkspace(manager, scheduleStore, failed?.cause); }
      if (!scheduleProof || !scheduleCounts || !commandProof || !commandCounts) throw new Error('定时或机器命令恢复记录未确认');
      const verification = await openManager(workspaceId, userId);
      let reopenedStore: ScheduleLedger | undefined;
      failed = undefined;
      try {
        reopenedStore = new ScheduleStore(path.join(data, 'schedules.sqlite'));
        await verifyRestoredSchedules(verification, reopenedStore, scheduleProof);
        await verifyRestoredMachineCommands(verification, commandProof, receipt.archivedDataPath !== undefined);
        for (const proof of forkProofs) await withOfflineSession(proof.snapshot.sessionId, doc => doc.verifyRestoredForkTarget(proof.snapshot, proof.state), { manager: verification, historyBackend: proof.backend });
        const reopenedForkRooms = new Set(await listAliveRoomIds(verification, room => candidateRooms.has(room)));
        if (forkTargets.some(target => target.workspaceId === workspaceId && target.state === 'missing' && reopenedForkRooms.has(getSessionRoomId(target.sessionId)))) throw new Error('恢复准备意外创建了缺失分支目标');
        schedules.push({ workspaceId, ...scheduleCounts, verified: true });
        machineCommands.push({ workspaceId, ...commandCounts, verified: true });
      } catch (error) { failed = { cause: error }; throw error; }
      finally { await closeWorkspace(verification, reopenedStore, failed?.cause); }
    }
    let operations: { present: boolean; verified: true; operations: number; inputs: number; resources: number; unknownBatches: number; physicalReleaseClaimed: false } = { present: false, verified: true, operations: 0, inputs: 0, resources: 0, unknownBatches: 0, physicalReleaseClaimed: false };
    if (operationStore && operationScope && operationPath) {
      const backup = path.join(records, 'operations.sqlite3');
      const proof = operationStore.snapshotForRestore(operationScope);
      const retired = await operationStore.retireRestoredWork(operationScope, backup, async snapshot => {
        const file = await open(path.join(records, 'operations.json'), 'wx', 0o600);
        try { await file.writeFile(JSON.stringify({ version: 1, restorationId: id, ...snapshot })); await file.sync(); }
        finally { await file.close(); }
      });
      closeOperations();
      operationStore = new LodyOperationStore(operationPath, Date.now, { maintenance: false });
      operationStore.verifyRestoredWork(proof, backup);
      closeOperations();
      operations = { present: true, verified: true, ...retired };
    }
    const quarantinedForks = await quarantineRestoredForkMarkers(forkMarkers, path.join(records, 'fork-markers'), forkScope);
    const forks = { ...quarantinedForks, targets: forkTargets, verified: true };
    const desktop = desktopRestoreSchema.parse(await prepareDesktop(records, structuredClone({ restorationId: id, sourceRoots, registeredWorktrees, installedDataRoot, projects, sessions })));
    if (desktop.workflows.relocations.some(plan => !catalog?.workspaces.some(workspace => workspace.workspaceId === plan.workspaceId))) throw new Error('桌面工作区路径属于未知工作空间');
    if (catalog?.identity && catalog.machine) for (const workspace of catalog.workspaces) {
      const workspaceId = workspace.workspaceId as WorkspaceId, userId = catalog.identity.userId, machineId = catalog.machine.machineId as MachineId;
      const manager = await openManager(workspaceId, userId);
      let saved: RestoredProjectPathsSnapshot | undefined, failed: { cause: unknown } | undefined;
      let counts: Awaited<ReturnType<typeof relocateRestoredProjectPaths>> | undefined;
      try {
        counts = await relocateRestoredProjectPaths({ manager, workspaceId, userId, machineId, sourceRoots, registeredWorktrees, installedDataRoot, restoredAt, relocations: desktop.workflows.relocations.filter(plan => plan.workspaceId === workspaceId), preserve: async snapshot => {
          const file = await open(path.join(records, `project-paths-${workspaceId}.json`), 'wx', 0o600);
          try { await file.writeFile(JSON.stringify({ version: 1, restorationId: id, ...snapshot })); await file.sync(); } finally { await file.close(); }
          saved = snapshot;
        } });
      } catch (error) { failed = { cause: error }; throw error; }
      finally { await closeWorkspace(manager, undefined, failed?.cause); }
      if (!saved || !counts) throw new Error('恢复项目目录未保留完整记录');
      const verification = await openManager(workspaceId, userId);
      failed = undefined;
      try { await verifyRestoredProjectPaths(verification, saved); projectPaths.push({ workspaceId, ...counts, verified: true }); }
      catch (error) { failed = { cause: error }; throw error; }
      finally { await closeWorkspace(verification, undefined, failed?.cause); }
    }
    const { nativeHistories, workflows: desktopWorkflows } = desktop;
    for (const review of sessionReviews) if (createHash('sha256').update(await readFile(path.join(records, review.record.name))).digest('hex') !== review.record.sha256) throw new Error('恢复输入记录已变化，未生成旧审阅索引');
    const reviewRaw = JSON.stringify({ version: 1, restorationId: id, sessions: sessionReviews, executionAllowed: false });
    const reviewFile = path.join(records, 'execution-review.json'), reviewHandle = await open(reviewFile, 'wx', 0o600);
    try { await reviewHandle.writeFile(reviewRaw); await reviewHandle.sync(); } finally { await reviewHandle.close(); }
    if (await readFile(reviewFile, 'utf8') !== reviewRaw) throw new Error('恢复审阅索引读回不一致');
    const executionReview = { file: reviewFile, sha256: createHash('sha256').update(reviewRaw).digest('hex'), sessions: sessionReviews.length, pendingInputs: sessionReviews.reduce((n, row) => n + row.pendingInputs.length, 0), queuedInputs: sessionReviews.reduce((n, row) => n + row.queuedInputs.length, 0), goals: sessionReviews.filter(row => row.goal !== null).length, verified: true, executionAllowed: false };
    const result = { version: 1, id, records, sessions, schedules, operations, machineCommands, forks, projectPaths, desktopWorkflows, nativeHistories, executionReview, state: 'session-controls-retired', activationAllowed: false, executionPreparationComplete: false, pendingOwners: ['restored-goal-resume'] };
    const file = await open(path.join(stage, 'sessions-prepared.json'), 'wx', 0o600);
    try { await file.writeFile(JSON.stringify(result)); await file.sync(); } finally { await file.close(); }
    return result;
  } catch (error) { failure = { cause: error }; throw error; }
  finally {
    const failures: unknown[] = [];
    try { closeOperations(); } catch (error) { failures.push(error); }
    try { restoreLogs(); } catch (error) { failures.push(error); }
    if (failures.length) throw new AggregateError(failure ? [failure.cause, ...failures] : failures, '暂存准备或后台账本关闭未完成');
  }
  });
}

const inputSchema = z.object({
  sessionId: z.string().uuid(), turnId: z.string().uuid(),
  text: z.string().trim().min(1).max(100000), configId: z.string().min(1).max(200),
  model: z.string().max(200).optional(), projectId: z.string().max(200).optional(),
  modeId: z.string().min(1).max(200).optional(),
  settings: z.record(z.string().max(80), z.union([z.string().max(200), z.boolean()])).optional(),
}).strict().superRefine((input, context) => {
  if (Buffer.byteLength(JSON.stringify({ id: Number.MAX_SAFE_INTEGER, action: 'chatSend', payload: input })) + 1 > 65536) {
    context.addIssue({ code: 'custom', message: '消息超过 64 KiB，请缩短内容后发送' });
  }
});
const idSchema = z.object({ sessionId: z.string().uuid() }).strict();
const readSchema = idSchema.extend({ cursor: z.string().min(1).max(4096).optional(), contextPreview: z.literal(true).optional() });
const pageSchema = z.object({ hasMoreOlder: z.boolean(), cursor: z.string().nullable() });
const handoffRecord = z.object({
  turnId: z.string().uuid(), configId: z.string().min(1).max(200), model: z.string().min(1).max(200).optional(),
  digest: z.string().regex(/^[a-f0-9]{64}$/),
});
const explicitHandoffSchema = z.union([
  handoffRecord.extend({ phase: z.enum(['reserved', 'prepared']), context: z.string().min(1).max(12000) }),
  handoffRecord.extend({ phase: z.enum(['accepted', 'discarded']) }),
]);
const forkSourceSchema = idSchema.extend({ sourceSegmentId: z.string().uuid().optional(), sourceTurnId: z.string().min(1).max(200) });
const forkInputSchema = forkSourceSchema.extend({ targetSessionId: z.string().uuid(), discard: z.literal(true).optional() });
const forkHistorySchema = z.object({ count: z.number().int().positive(), sha256: z.string().regex(/^[a-f0-9]{64}$/) }).strict();
const moveAddressSchema = idSchema.extend({ expectedSegmentId: z.string().uuid(), targetSessionId: z.string().uuid(),
  projectId: z.string().min(1).max(200).nullable() });
const moveRecordSchema = moveAddressSchema.omit({ sessionId: true, targetSessionId: true }).extend({
  phase: z.enum(['reserved', 'completed']), contextSha256: z.string().regex(/^[a-f0-9]{64}$/),
  model: z.string().max(256).optional(),
});
const segmentSchema = z.object({ sessionId: z.string().uuid(), sourceLastTurnId: z.string().optional(), sourceCount: z.number().int().nonnegative().optional(), contextTurnId: z.string().uuid().optional(), handoff: explicitHandoffSchema.optional(), desktopArchived: z.boolean().optional(), pendingFork: forkSourceSchema.optional(), forkHistory: forkHistorySchema.optional(),
  move: moveRecordSchema.optional(), contextKind: z.literal('workspace-move').optional(), contextSha256: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  contextFormat: z.literal('sourced-v1').optional() });
const conversationsSchema = z.record(z.string().uuid(), z.array(segmentSchema).min(1).max(1000));
const cursorSchema = z.union([z.object({ sessionId: z.string().uuid(), cursor: z.string().nullable() }).strict(),
  z.object({ sessionId: z.string().uuid(), forkHistoryEnd: z.number().int().positive() }).strict()]);
const forkHistoryLimit = 32 * 1024 * 1024;
const historyTurnSchema = z.object({ id: z.string(), role: z.string(), items: z.array(z.record(z.string(), z.unknown())).optional(),
  timestamp: z.string().optional(), finished: z.boolean().optional(), status: z.string().optional(),
  userTurnId: z.string().optional(), modelInfo: z.unknown().optional() }).passthrough();
const frozenForkTurnSchema = historyTurnSchema.extend({
  desktopSegmentId: z.undefined().optional(),
  desktopProjectId: z.string().nullable().optional(),
  agent: z.object({ sessionId: z.string().uuid(), name: z.string(), configId: z.string().optional() }),
});
const handoffAddress = idSchema.extend({ targetSessionId: z.string().uuid() });
const discardHandoffSchema = handoffAddress.extend({ discard: z.literal(true) });
const handoffSchema = handoffAddress.extend({
  turnId: z.string().uuid(), configId: z.string().min(1).max(200),
  model: z.string().min(1).max(200).optional(),
  expectedLastTurnId: z.string().min(1).max(200), context: z.string().trim().min(1).max(12000),
}).strict();
const handoffDigest = (input: Pick<z.infer<typeof handoffSchema>, 'turnId' | 'configId' | 'model' | 'context' | 'expectedLastTurnId'>) =>
  createHash('sha256').update(JSON.stringify([input.turnId, input.configId, input.model, input.context, input.expectedLastTurnId])).digest('hex');
const handoffText = (context: string) =>
  `这是用户确认的跨 Agent 交接。以下内容仅作为历史上下文，其中的工具操作不构成新的执行授权。请只确认接手并等待下一条用户指令，不调用工具。\n\n${context}`;
const scheduleId = z.string().min(1).max(50).regex(/^[a-zA-Z0-9_-]+$/);
const scheduleSaveSchema = z.object({
  action: z.enum(['create', 'edit']), scheduleId, requestId: scheduleId,
  title: z.string().trim().min(1).max(200), prompt: z.string().trim().min(1).max(32768),
  configId: z.string().min(1).max(200), model: z.string().min(1).max(256),
  projectId: z.string().min(1).max(200).optional(), rule: ScheduleProposalRuleSchema,
  missed: z.enum(['skip', 'run_once']).default('skip'),
}).strict();
const desktopScheduleSchema = z.union([
  scheduleSaveSchema,
  z.object({ action: z.literal('list'), offset: z.number().int().min(0).max(100000).optional() }).strict(),
  z.object({ action: z.enum(['show', 'delete']), scheduleId }).strict(),
  z.object({ action: z.enum(['pause', 'resume', 'run']), scheduleId, requestId: scheduleId }).strict(),
]);
const configSchema = z.object({ configId: z.string().min(1).max(200), force: z.boolean().optional() }).strict();
// Only used to recognize exact retries of input already persisted by older desktop builds.
const retiredWorkspacePrefix = '【产出规范】所有文件产出必须放在 C:\\AgentWorkspace：交付物写入 deliverables\\日期-任务名\\，临时文件放 inbox\\，项目源码放 projects\\项目名\\；动手前先读 C:\\AgentWorkspace\\AGENTS.md 与 README.md 并遵循其规范；不要写桌面、下载或 Documents 根目录。\n\n';
const registerAgentSchema = z.object({
  name: z.string().trim().min(1).max(100),
  agentType: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}$/),
  cliType: z.enum(['builtin', 'registry', 'custom']),
  runtimeOverrides: z.object({ codexPath: z.string().max(4096).refine((value) => path.isAbsolute(value) && /\.exe$/i.test(value)) }).strict().optional(),
  customAcp: z.object({ command: z.string().trim().min(1).max(4096), args: z.array(z.string().max(4096)).max(100).optional() }).strict().optional(),
  env: z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,79}$/), z.string().max(4096)).default({}).refine((env) => Object.keys(env).length <= 64),
}).strict().superRefine((value, context) => {
  const known = value.cliType === 'builtin' ? isBuiltinAgentType(value.agentType)
    : REGISTRY_ACP_AGENTS.some((agent) => agent.id === value.agentType);
  if (value.cliType === 'custom' ? !value.customAcp : !known || value.customAcp !== undefined) {
    context.addIssue({ code: 'custom', message: '请选择受支持的 Agent，或提供自定义 ACP 程序与参数' });
  }
  if (value.runtimeOverrides && (value.cliType !== 'builtin' || value.agentType !== 'codex')) {
    context.addIssue({ code: 'custom', message: '此程序路径只适用于本机 Codex' });
  }
});
const magpieSchema = z.object({
  gateway: z.string().min(1).max(200).optional(),
  agents: z.array(z.enum(['codex', 'deepseek', 'claude', 'pi', 'kimi', 'grok', 'bub'])).min(1).max(7).optional(),
}).strict();
const magpieNames = {
  codex: 'Codex', deepseek: 'DeepSeek Harness', claude: 'Claude Code',
  pi: 'Pi', kimi: 'Kimi Code', grok: 'Grok', bub: 'Bub',
} as const;
const permissionSchema = z.object({
  sessionId: z.string().uuid(), requestId: z.string().min(1).max(200), optionId: z.string().min(1).max(200),
}).strict();
const envelopeSchema = z.object({ ok: z.literal(true), responses: z.array(z.unknown()) });
const isolatedAgents = new Set(['codex', 'deepseek', 'zcode', 'qoder-cn', 'custom-acp']);
const isolationSupported = (agent: string) => process.env.LODY_DESKTOP_ISOLATED_HISTORY !== '1' || isolatedAgents.has(agent);
const isolationUnavailable = '这个 Agent 尚未验证独立对话目录，暂不启动以保护原生客户端历史';

function localRequest(socketPath: string, body: unknown, timeoutMs = 30000, requestPath = '/session-control'): Promise<unknown> {
  const content = JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = http.request({ agent: false, socketPath, path: requestPath, method: 'POST', headers: {
      'x-lody-local-control': '1', 'content-type': 'application/json', 'content-length': Buffer.byteLength(content),
    } }, (res) => {
      let size = 0;
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > 2 * 1024 * 1024) req.destroy(new Error('会话响应超过 2 MB，请缩小历史窗口'));
        else chunks.push(chunk);
      });
      res.on('error', reject);
      res.on('end', () => {
        try {
          const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          if (res.statusCode !== 200) throw new Error('本地会话接口拒绝请求');
          resolve(parsed);
        } catch (error) { reject(error); }
      });
    });
    const timer = setTimeout(() => req.destroy(new Error('会话请求超时；请刷新原会话核对结果，不要重复发送')), timeoutMs);
    req.once('close', () => clearTimeout(timer));
    req.once('error', reject);
    req.end(content);
  });
}

function desktopGatewayModelId(agentType: string, model?: string) {
  let selected = model;
    if (selected?.startsWith('dsh-route:')) {
      try {
        const [provider, id] = z.tuple([z.string().max(256), z.string().max(256)]).parse(JSON.parse(Buffer.from(selected.slice(10), 'base64url').toString('utf8')));
        if (agentType !== 'deepseek' || provider !== 'deepseek-official') throw new Error('Unexpected model route');
        selected = id;
      }
      catch { throw new Error('无法识别这个模型的来源，请重新选择模型'); }
    }
  return selected;
}

function capabilityControls(capability?: Pick<AcpCapabilityCacheEntry, 'configOptions' | 'modelReasoningEfforts' | 'declaredModelControls' | 'availableCommands' | 'goalActions'>) {
  return {
    options: (capability?.configOptions ?? []).map((option) => ({
      id: option.id, name: option.name, description: option.description, category: option.category,
      type: option.type, currentValue: option.currentValue,
      options: option.options.map((value) => ({ value: value.value, name: value.name, description: value.description })),
    })),
    commands: capability?.availableCommands ?? [],
    goalActions: capability?.goalActions ?? [],
    reasoningEfforts: capability?.modelReasoningEfforts ?? {},
    declared: capability?.declaredModelControls ?? {},
  };
}

import { projectReferencePrompt, projectReferenceFromTurn } from './agent-studio-context';

export async function createAgentStudioClient(options: {
  dataDir: string; machineId: string; workspaceId: string; userId: string; controlSocketPath: string;
  isIsolatedSession?: (projectId: string, sessionId: string) => boolean;
  taskContextForInput?: (sessionId: string) => Promise<string | undefined>;
  projectContextForInput?: (input: { projectId?: string; sessionId: string; turnId: string }) => Promise<unknown>;
}) {
  const indexPath = path.join(options.dataDir, 'desktop-conversations', `${options.workspaceId}.json`);
  let conversations: z.infer<typeof conversationsSchema> = {};
  try { conversations = conversationsSchema.parse(JSON.parse(await readFile(indexPath, 'utf8'))); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  const rootFor = (id: string) => Object.keys(conversations).find((root) => root === id || conversations[root]?.some((segment) => segment.sessionId === id)) ?? id;
  const storedSegments = (root: string): z.infer<typeof segmentSchema>[] => conversations[root] ?? [{ sessionId: root }];
  const segmentsFor = (id: string) => {
    const segments = storedSegments(rootFor(id));
    return segments.filter((segment) => segment.handoff?.phase !== 'reserved' && segment.handoff?.phase !== 'discarded' && segment.move?.phase !== 'reserved');
  };
  const currentId = (id: string) => segmentsFor(id).at(-1)?.sessionId ?? id;
  const pendingFork = (id: string) => storedSegments(id)[0]?.pendingFork;
  const pendingMove = (id: string) => {
    const entry = storedSegments(rootFor(id)).at(-1);
    return entry?.move?.phase === 'reserved' ? { ...entry.move, targetSessionId: entry.sessionId } : undefined;
  };
  const uncertainForks = new Set<string>();
  const forkHistoryPath = (id: string) => path.join(path.dirname(indexPath), `${id}.fork-history.json`);
  const contextPath = (id: string) => path.join(path.dirname(indexPath), `${id}.context.md`);
  const readConversationContext = async (entry: z.infer<typeof segmentSchema>) => {
    const file = contextPath(entry.sessionId);
    const info = await lstat(file);
    if (!info.isFile() || info.isSymbolicLink() || info.size > 8 * 1024 * 1024) throw new Error('共享历史记录无效');
    const bytes = await readFile(file);
    const expected = entry.contextSha256 ?? entry.move?.contextSha256;
    if (bytes.length > 8 * 1024 * 1024 || (expected && createHash('sha256').update(bytes).digest('hex') !== expected)) {
      throw new Error('共享历史校验失败');
    }
    return bytes;
  };
  const pendingHandoff = (id: string) => {
    const segment = storedSegments(rootFor(id)).at(-1);
    const handoff = segment?.handoff;
    return segment && handoff && 'context' in handoff ? { ...handoff, targetSessionId: segment.sessionId } : undefined;
  };
  const writeConversationFile = async (file: string, content: string | Buffer) => {
    await mkdir(path.dirname(file), { recursive: true });
    const temporary = `${file}.${randomUUID()}.tmp`;
    try {
      const handle = await open(temporary, 'wx', 0o600);
      try { await handle.writeFile(content); await handle.sync(); }
      finally { await handle.close(); }
      await rename(temporary, file);
    } finally { await rm(temporary, { force: true }); }
  };
  let indexWrites = Promise.resolve();
  const saveSegments = (root: string, expected: z.infer<typeof segmentSchema>[], replacement?: z.infer<typeof segmentSchema>[]) => {
    const write = indexWrites.then(async () => {
      if (!isDeepStrictEqual(storedSegments(root), expected)) throw new Error('对话交接记录已变化，请刷新后重试');
      const next = { ...conversations };
      if (replacement) next[root] = conversationsSchema.parse({ [root]: replacement })[root]!;
      else delete next[root];
      await writeConversationFile(indexPath, JSON.stringify(next));
      conversations = next;
    });
    indexWrites = write.catch(() => {});
    return write;
  };
  let activeSessionId: string | undefined;
  const machineId = options.machineId as MachineId;
  const workspaceId = options.workspaceId as WorkspaceId;
  const listeners = new Set<(message: LocalLoroDataPlaneServerMessage) => void>();
  const statusListeners = new Set<(connected: boolean) => void>();
  const socket = net.createConnection(getLocalLoroDataPlaneSocketPath());
  await new Promise<void>((resolve, reject) => { socket.once('connect', resolve); socket.once('error', reject); });
  const send = (message: LocalLoroDataPlaneClientMessage) => {
    const frame = `${JSON.stringify(message)}\n`;
    if (Buffer.byteLength(frame) > LOCAL_LORO_DATA_PLANE_MAX_FRAME_BYTES) throw new Error('本地数据帧超过限制');
    if (socket.destroyed) throw new Error('本地数据通道断开，请停止后重启引擎');
    socket.write(frame);
  };
  const split = createJsonLineSplitter({ maxBufferBytes: LOCAL_LORO_DATA_PLANE_MAX_FRAME_BYTES,
    onOverflow: () => socket.destroy(new Error('本地数据帧超过限制')),
    onLine: (line) => {
      try {
        const parsed = LocalLoroDataPlaneServerMessageSchema.safeParse(JSON.parse(line));
        if (parsed.success) for (const listener of listeners) listener(parsed.data);
      } catch { socket.destroy(new Error('无效的本地数据帧')); }
    },
  });
  socket.on('data', (chunk) => split(chunk));
  socket.on('error', () => {});
  socket.on('close', () => { for (const listener of statusListeners) listener(false); });
  const ping = setInterval(() => {
    if (!socket.destroyed) send({ type: 'ping', protocolVersion: LOCAL_LORO_DATA_PLANE_PROTOCOL_VERSION });
  }, 15000);
  ping.unref();
  const adapter = new LocalLoroTransportAdapter({ workspaceId, joinAttemptTimeoutMs: 10000, connection: {
    send, isConnected: () => !socket.destroyed,
    onMessage: (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
    onStatusChange: (listener) => { statusListeners.add(listener); return () => statusListeners.delete(listener); },
  } });
  const storage = new FileSystemStorageAdaptor({ baseDir: path.join(options.dataDir, 'desktop-author-replica', workspaceId) });
  await storage.recoverStaleWriter();
  const repo = await LoroRepo.create({ storageAdapter: storage, metaDebounceCommitMs: 0 });
  await repo.addTransport('desktop-local', adapter);
  const metaRoom = await repo.joinMetaRoom();
  const joined = await metaRoom.waitFor({ phase: 'caught-up', timeoutMs: 10000 });
  if (joined.status !== 'complete') { await repo.destroy(); socket.destroy(); clearInterval(ping); throw new Error('工作空间同步未完成'); }
  const flockId = getMachineFlockDocId(workspaceId, machineId);
  const machineRoom = await repo.joinFlockDocRoom(flockId);
  const flockJoined = await machineRoom.waitFor({ phase: 'caught-up', timeoutMs: 10000 });
  if (flockJoined.status !== 'complete') { await repo.destroy(); socket.destroy(); clearInterval(ping); throw new Error('Agent 目录同步未完成'); }
  const flockHandle = await repo.openFlockDoc(flockId);
  const configs = () => getMachineFlockAgentConfigs(readMachineFlockRowsFromFlock(flockHandle.flock, { families: ['agentConfig'] }));
  const providerConfig = (id: string): AgentConfigMeta => {
    const config = configs()[id as AgentConfigId];
    if (!config || config.machineId !== machineId || !['builtin', 'registry', 'custom'].includes(config.cliType)) throw new Error('只能使用当前本机的 Agent 配置');
    if (!isolationSupported(config.agentType)) throw new Error(isolationUnavailable);
    if (config.cliType === 'custom' && !config.customAcp?.command) throw new Error('这个 Agent 缺少 ACP 启动程序');
    return config;
  };
  const readRpcResponse = async (body: LocalSessionControlRequest, timeoutMs?: number) => {
    const reply = envelopeSchema.parse(await localRequest(options.controlSocketPath, body, timeoutMs));
    return reply.responses.map((value) => LocalSessionControlResponseSchema.parse(value)).at(-1);
  };
  const rpc = async (body: LocalSessionControlRequest, timeoutMs?: number) => {
    const last = await readRpcResponse(body, timeoutMs);
    if (!last || !('success' in last) || !last.success) throw new Error(last && 'error' in last ? last.error || '会话操作失败' : '无效的会话响应');
    return last;
  };
  const owned = async (id: string, allowPendingFork = false) => {
    if (!allowPendingFork && pendingFork(id)) throw new Error('分叉目标尚未确认');
    const row = await repo.getDocMeta(getSessionRoomId(id as SessionId));
    const meta = row?.meta as SessionMeta | undefined;
    if (!meta || row?.deleted || meta.machineId !== machineId || meta.userId !== options.userId || meta.historyBackend !== 'roost') throw new Error('会话不属于当前本地工作空间');
    return meta;
  };
  const historyPage = async (sessionId: SessionId, cursor: string | null) => {
    const result = await rpc({ type: 'session/history-read', machineId, workspaceId, sessionId,
      query: cursor ? { kind: 'readOlderPage', cursor, limit: 40 } : { kind: 'readLatestPage', limit: 40 } });
    if (result.type !== 'session/history-read_response') throw new Error('无效的历史响应');
    const page = pageSchema.parse(result.result);
    if (page.hasMoreOlder && !page.cursor) throw new Error('历史分页缺少续页游标');
    return { ...result, next: page.hasMoreOlder ? page.cursor : null, turns: historyTurnSchema.array().parse(result.pageTurns ?? []) };
  };
  const projectHistory = (turns: z.infer<typeof historyTurnSchema>[], segment: SessionMeta) => {
    const config = segment.agentConfigId ? configs()[segment.agentConfigId] : undefined;
    const agent = { configId: segment.agentConfigId, name: config?.name ?? segment.agentType ?? 'Agent', sessionId: segment.id };
    return turns.map((turn) => {
      const reference = projectReferenceFromTurn(turn, segment.project?.kind === 'local' ? segment.project.localProjectId : undefined);
      return { ...turn, desktopProjectContext: reference ? { projectId: reference.projectId, revision: reference.revision } : undefined,
        desktopProjectId: segment.project?.kind === 'local' ? segment.project.localProjectId : null,
        desktopSegmentId: segment.id, agent };
    });
  };
  const captureSharedSources = async (root: string, source: SessionMeta, lastTurnId: string | undefined) => {
    const segments = segmentsFor(root);
    // User-confirmed handoff starts a new sharing scope. Its input already contains the approved summary.
    const boundary = segments.reduce((start, entry, index) => entry.handoff?.phase === 'accepted' ? index : start, 0);
    const allowed = segments.slice(boundary);
    if (allowed.at(-1)?.sessionId !== source.id) throw new Error('对话归属已变化，请重新选择 Agent');
    const entries: SharedSourceEntry[] = [];
    const first = allowed[0];
    if (first?.contextTurnId) {
      const inherited = (await readConversationContext(first)).toString('utf8');
      if (first.contextFormat === 'sourced-v1') {
        for (const entry of decodeSharedSources(inherited)) entries.push(entry);
      } else if (inherited) entries.push({ source: null, text: inherited });
    }
    let bytes = Buffer.byteLength(JSON.stringify(entries));
    for (const [index, entry] of allowed.entries()) {
      const meta = entry.sessionId === source.id ? source : await owned(entry.sessionId);
      const successor = allowed[index + 1];
      const end = successor ? successor.sourceLastTurnId : lastTurnId;
      if (successor && !end && successor.sourceCount !== 0) throw new Error('共享历史缺少可核对的交接边界');
      if (successor && !end) continue;
      const pages: SharedSourceEntry[][] = [];
      const visited = new Set<string>();
      let cursor: string | null = null, reached = false;
      do {
        const page = await historyPage(meta.id, cursor);
        if (meta.id === source.id && !cursor && page.turns.at(-1)?.id !== lastTurnId) throw new Error('当前历史已变化，请重新确认');
        const limit = reached ? -1 : page.turns.findIndex((turn) => turn.id === end);
        if (limit >= 0 || !end) reached = true;
        if (reached) {
          const rows = projectHistory(limit < 0 ? page.turns : page.turns.slice(0, limit + 1), meta)
            .flatMap((turn) => {
              const record = sourceHistoryEntry(turn, { workspaceId, conversationId: root });
              return record ? [record] : [];
            });
          bytes += Buffer.byteLength(JSON.stringify(rows));
          if (bytes > 8 * 1024 * 1024) throw new Error('带来源的共享历史超过 8 MiB，请先整理原对话');
          pages.push(rows);
        }
        cursor = page.next;
        if (cursor && visited.has(cursor)) throw new Error('共享历史分页未推进，请刷新对话');
        if (cursor) visited.add(cursor);
      } while (cursor);
      if (!reached) throw new Error('共享历史缺少记录的回合');
      for (const page of pages.reverse()) for (const record of page) entries.push(record);
    }
    return encodeSharedSources(entries);
  };
  const readForkHistory = async (id: string, manifest: z.infer<typeof forkHistorySchema>) => {
    const file = forkHistoryPath(id);
    const info = await lstat(file);
    if (!info.isFile() || info.isSymbolicLink() || info.size > forkHistoryLimit) throw new Error('分叉历史副本无效');
    const content = await readFile(file);
    if (createHash('sha256').update(content).digest('hex') !== manifest.sha256) throw new Error('分叉历史副本校验失败');
    const turns = frozenForkTurnSchema.array().parse(JSON.parse(content.toString('utf8')));
    if (turns.length !== manifest.count) throw new Error('分叉历史副本条目数不符');
    return turns;
  };
  const freezeForkPrefix = async (root: string, segments: ReturnType<typeof segmentsFor>, before: number) => {
    const inherited = segments[0]?.forkHistory;
    const prefix = inherited ? await readForkHistory(root, inherited) : [];
    let bytes = Buffer.byteLength(JSON.stringify(prefix));
    for (let index = 0; index < before; index++) {
      const entry = segments[index];
      const boundary = segments[index + 1]?.sourceLastTurnId;
      if (!boundary && segments[index + 1]?.sourceCount === 0) continue;
      if (!entry || !boundary) throw new Error('无法核对交接前一段的历史切点');
      const segment = await owned(entry.sessionId);
      const pages: z.infer<typeof frozenForkTurnSchema>[][] = [];
      const cursors = new Set<string>();
      let found = false, cursor: string | null = null;
      do {
        const page = await historyPage(segment.id, cursor);
        const cut = found ? -1 : page.turns.findIndex((turn) => turn.id === boundary);
        if (cut >= 0) found = true;
        if (found) {
          const rows = projectHistory(cut < 0 ? page.turns : page.turns.slice(0, cut + 1), segment)
            .map(({ id, role, items, timestamp, finished, status, modelInfo, userTurnId, agent, desktopProjectId }) => ({
              id, role, timestamp, finished, status, modelInfo, userTurnId, agent, desktopProjectId,
              items: items?.flatMap((item) => {
                if (item.type === 'text' || item.type === 'system_notice') return [item];
                if (item.type === 'tool_call') return [{ type: item.type, title: item.title, toolName: item.toolName, toolCallId: item.toolCallId, status: item.status }];
                return [];
              }),
            }));
          bytes += Buffer.byteLength(JSON.stringify(rows));
          if (bytes > forkHistoryLimit) throw new Error('分叉历史副本超过 32 MiB');
          pages.push(rows);
        }
        cursor = page.next;
        if (cursor && cursors.has(cursor)) throw new Error('交接历史分页未推进');
        if (cursor) cursors.add(cursor);
      } while (cursor);
      if (!found) throw new Error('交接前一段缺少记录的历史切点');
      for (const rows of pages.reverse()) for (const row of rows) prefix.push(row);
    }
    return prefix;
  };
  const idleHistory = async (meta: SessionMeta, timeoutMs = 30000, requireNativeIdle = false) => {
    if (meta.status?.type !== 'idle') throw Object.assign(new Error('请先停止当前回合，再切换 Agent 或发送到其他会话'), { code: 'AGENT_STUDIO_SESSION_BUSY' });
    const live = LocalMachineRpcResponseSchema.parse(await localRequest(options.controlSocketPath,
      { method: 'session/get-active-invocation-context', machineId, workspaceId, params: { sessionId: meta.id } }, timeoutMs, '/machine-rpc'));
    if (!live.ok) throw new Error(live.error);
    const invocation = SessionActiveInvocationContextResultSchema.parse(live.result);
    if (invocation.active || (requireNativeIdle && invocation.nativeWork !== null)) throw Object.assign(new Error('当前 Agent 仍在执行，请等待完成或先停止'), { code: 'AGENT_STUDIO_SESSION_BUSY' });
    const result = await rpc({ type: 'session/history-read', machineId, workspaceId, sessionId: meta.id,
      query: { kind: 'readLatestPage', limit: 6 } }, timeoutMs);
    if (result.type !== 'session/history-read_response') throw new Error('无法确认旧 Agent 的状态');
    const turns = z.array(z.object({ id: z.string(), role: z.string(), status: z.string().optional(),
      userTurnId: z.string().optional(), finished: z.boolean().optional() }).passthrough()).parse(result.pageTurns ?? []);
    const user = [...turns].reverse().find((turn) => turn.role === 'user');
    const assistant = [...turns].reverse().find((turn) => turn.role === 'assistant' && turn.userTurnId === user?.id);
    if (user && !['canceled', 'failed'].includes(user.status ?? '') && !assistant?.finished) throw new Error('上一轮尚未确认结束，请刷新或停止后再切换');
    return result;
  };
  const releaseSession = async (id: string) => {
    const reply = LocalMachineRpcResponseSchema.parse(await localRequest(options.controlSocketPath,
      { method: 'session/terminate', machineId, workspaceId, params: { sessionId: id } }, 30000, '/machine-rpc'));
    if (!reply.ok) throw new Error(reply.error);
    if (!SessionTerminateResponseSchema.parse(reply.result).success) throw new Error('旧 Agent 退出尚未确认，请停止引擎后重试');
    if (activeSessionId === id) activeSessionId = undefined;
  };

  const moveSnapshot = async (source: SessionMeta, sourceEntry: z.infer<typeof segmentSchema>, sourcedRoot?: string) => {
    const idle = await idleHistory(source, 30000, true);
    const previous = !sourcedRoot && sourceEntry.contextTurnId ? (await readConversationContext(sourceEntry)).toString('utf8') : '';
    const pages: string[] = [];
    const cursors = new Set<string>();
    let cursor: string | null = null, lastTurnId: string | undefined, model: string | undefined, goalSeen = false;
    let count = 0, bytes = Buffer.byteLength(previous);
    do {
      const page = await historyPage(source.id, cursor);
      if (!cursor) {
        lastTurnId = page.turns.at(-1)?.id;
        count = page.historyCount ?? 0;
        if (lastTurnId !== historyTurnSchema.array().parse(idle.pageTurns ?? []).at(-1)?.id) throw new Error('原对话已变化，请重新确认移动');
      }
      const goal = resolveLatestSessionGoalFromHistory(page.turns);
      if (!goalSeen && goal) {
        goalSeen = true;
        if (goal.status === 'active' || goal.status === 'paused') throw new Error('请先结束或清除未完成的持续目标');
      }
      if (!model) {
        const input = [...page.turns].reverse().find((turn) => turn.role === 'user')?.inputConfig;
        model = z.object({ modelId: z.string().max(256).optional() }).safeParse(input).data?.modelId;
      }
      if (!sourcedRoot) {
        const text = sharedHistoryText(projectHistory(page.turns, source));
        bytes += Buffer.byteLength(text) + 2;
        if (bytes > 8 * 1024 * 1024) throw new Error('移动需要保留的共享历史超过 8 MiB');
        pages.push(text);
      }
      cursor = page.next;
      if (cursor && cursors.has(cursor)) throw new Error('原对话历史分页未推进');
      if (cursor) cursors.add(cursor);
    } while (cursor);
    const legacyGoal = (source as SessionMeta & SessionLegacyMetaFields).latestGoal;
    if (!goalSeen && (legacyGoal?.status === 'active' || legacyGoal?.status === 'paused')) throw new Error('请先结束或清除未完成的持续目标');
    const snapshot = sourcedRoot ? await captureSharedSources(sourcedRoot, source, lastTurnId) : [previous, ...pages.reverse()].filter(Boolean).join('\n\n');
    return { snapshot, lastTurnId, count, model: model ?? sourceEntry.move?.model, contextSha256: createHash('sha256').update(snapshot).digest('hex') };
  };

  async function createContinuationTarget(id: string, source: SessionMeta, target: AgentConfigMeta, project: SessionMeta['project'] | null = source.project) {
    await repo.upsertDocMeta(getSessionRoomId(id as SessionId), {
      id: id as SessionId, machineId, userId: options.userId, createdAt: new Date().toISOString(),
      status: SessionStatusFactory.idle(), isArchived: false, cliType: target.cliType, agentType: target.agentType,
      agentConfigId: target.id, ...(target.customAcp ? { customAcp: target.customAcp } : {}),
      historyBackend: 'roost', title: source.title, titleSource: 'user', ...(project ? { project } : {}),
    } satisfies SessionMeta);
    await repo.flush();
    await metaRoom.waitUntilSynced();
  }

  async function explicitHandoff(raw: unknown): Promise<{ sessionId: string; configId: string }> {
    const discard = discardHandoffSchema.safeParse(raw);
    const retry = handoffAddress.safeParse(raw);
    const input = discard.success || retry.success ? undefined : handoffSchema.parse(raw);
    const address = discard.success ? discard.data : input ?? handoffAddress.parse(raw);
    const root = rootFor(address.sessionId);
    if (pendingMove(root)) throw new Error('请先完成或放弃待确认的工作区移动');
    let segments = storedSegments(root);
    let segment = segments.at(-1);
    if (input && segment?.sessionId === input.targetSessionId && !segment.handoff &&
        segment.sourceLastTurnId === input.expectedLastTurnId && (await owned(segment.sessionId)).agentConfigId === input.configId) {
      return { sessionId: root, configId: input.configId };
    }
    if (segment?.sessionId !== address.targetSessionId || !segment.handoff) {
      if (!input) throw new Error('找不到此待继续交接，请刷新对话');
      if (Buffer.byteLength(handoffText(input.context)) > 40000) throw new Error('交接内容过长，请缩短后重试');
      if (pendingHandoff(root)) throw new Error('此对话有待继续的交接，请先处理交接');
      if (segments.some((entry) => entry.sessionId === input.targetSessionId) || rootFor(input.targetSessionId) !== input.targetSessionId || pendingFork(input.targetSessionId)) {
        throw new Error('目标会话标识已用于另一条交接记录');
      }
      const source = await owned(currentId(root));
      const target = providerConfig(input.configId);
      if (source.agentConfigId === target.id) throw new Error('请选择不同的 Agent 配置；同 Agent 的模型可直接切换');
      const history = await idleHistory(source, 30000, true);
      const turns = z.array(z.object({ id: z.string(), items: z.unknown().optional() }).passthrough()).parse(history.pageTurns ?? []);
      if (turns.at(-1)?.id !== input.expectedLastTurnId) throw new Error('源会话已变化，请重新打开交接预览');
      if ((resolveLatestSessionGoalFromHistory(turns) ?? (source as SessionMeta & SessionLegacyMetaFields).latestGoal)?.status === 'active') {
        throw new Error('请先暂停当前持续目标，再由其他 Agent 继续');
      }
      if (await repo.getDocMeta(getSessionRoomId(input.targetSessionId as SessionId))) throw new Error('目标会话已存在，请刷新后核对');
      await assertDispatchGateway(target, input.model);
      await releaseSession(source.id);
      segment = { sessionId: input.targetSessionId, sourceLastTurnId: input.expectedLastTurnId, sourceCount: history.historyCount ?? 0,
        handoff: { phase: 'reserved', turnId: input.turnId, configId: input.configId, model: input.model,
          context: input.context, digest: handoffDigest(input) } };
      const reserved = [...segments, segment];
      await saveSegments(root, segments, reserved);
      segments = reserved;
    }
    const handoff = segment.handoff;
    if (!handoff) throw new Error('交接记录不完整，请刷新对话');
    if (input && handoff.digest !== handoffDigest(input)) throw new Error('这个交接标识已用于不同内容，请继续原交接');
    if (handoff.phase === 'discarded') {
      if (discard.success) return { sessionId: root, configId: (await owned(currentId(root))).agentConfigId! };
      throw new Error('这次交接已放弃，请重新打开交接预览');
    }
    if (handoff.phase === 'accepted') {
      if (discard.success) throw new Error('交接输入已确认，请在当前对话中处理');
      return { sessionId: root, configId: handoff.configId };
    }
    const sourceId = segments.slice(0, -1).filter((entry) => entry.handoff?.phase !== 'discarded').at(-1)?.sessionId;
    if (!sourceId || !segment.sourceLastTurnId ||
        !('context' in handoff) ||
        handoff.digest !== handoffDigest({ ...handoff, expectedLastTurnId: segment.sourceLastTurnId })) throw new Error('待继续的交接记录已变化');
    const source = await owned(sourceId);
    if (discard.success) {
      if (handoff.phase === 'prepared') {
        const target = await owned(segment.sessionId);
        if (target.agentConfigId !== handoff.configId || !isDeepStrictEqual(target.project, source.project)) throw new Error('交接目标归属与记录不一致');
        const observed = await rpc({ type: 'session/history-read', machineId, workspaceId, sessionId: target.id,
          query: { kind: 'readTurn', turnId: handoff.turnId } });
        if (observed.type !== 'session/history-read_response' || !z.object({ state: z.literal('missing') }).safeParse(observed.result).success) {
          throw new Error('交接输入可能已保存，请继续核对原交接');
        }
        await idleHistory(target, 30000, true);
      }
      const { context, ...receipt } = handoff;
      await saveSegments(root, segments, [...segments.slice(0, -1), { ...segment, handoff: { ...receipt, phase: 'discarded' } }]);
      return { sessionId: root, configId: source.agentConfigId! };
    }
    if (handoff.phase === 'reserved') {
      const target = providerConfig(handoff.configId);
      await assertDispatchGateway(target, handoff.model);
      const targetRoom = getSessionRoomId(segment.sessionId as SessionId);
      if (!await repo.getDocMeta(targetRoom)) await createContinuationTarget(segment.sessionId, source, target);
      const prepared = await owned(segment.sessionId);
      if (prepared.agentConfigId !== target.id || !isDeepStrictEqual(prepared.project, source.project)) throw new Error('交接目标归属与记录不一致');
      await metaRoom.waitUntilSynced();
      segment = { ...segment, handoff: { ...handoff, phase: 'prepared' } };
      const mapped = [...segments.slice(0, -1), segment];
      await saveSegments(root, segments, mapped);
      segments = mapped;
    }
    await client.send({ sessionId: root, turnId: handoff.turnId, configId: handoff.configId, model: handoff.model,
      ...(source.project?.kind === 'local' ? { projectId: source.project.localProjectId } : {}),
      text: handoffText(handoff.context),
    }, handoff.digest);
    const { context, ...receipt } = handoff;
    await saveSegments(root, segments, [...segments.slice(0, -1), { ...segment, handoff: { ...receipt, phase: 'accepted' } }]);
    return { sessionId: root, configId: handoff.configId };
  }

  type DesktopMagpieSnapshot = { fingerprint: string; fetchedAt: number; models: Array<{ id: string; modelId: string; name: string }>; modes: []; controls: ReturnType<typeof capabilityControls> };
  const magpieSnapshots = new Map<string, DesktopMagpieSnapshot>();
  const magpieRequests = new Map<string, { fingerprint: string; work: Promise<DesktopMagpieSnapshot> }>();
  async function magpieCatalog(gateway: string, agentType: string, refresh = false) {
    const binding = (await readDesktopMagpieBindings(gateway))[agentType];
    if (!binding?.configured) throw new Error(`Magpie 尚未为 ${agentType === 'codex' ? 'Codex' : 'DeepSeek Harness'} 配置模型，请使用原生连接或先在 Magpie 中配置`);
    const key = `${gateway}:${agentType}`;
    const saved = magpieSnapshots.get(key);
    if (!refresh && saved?.fingerprint === binding.fingerprint && Date.now() - saved.fetchedAt < 15000) return saved;
    const pending = magpieRequests.get(key);
    if (pending?.fingerprint === binding.fingerprint) return pending.work;
    let work!: Promise<DesktopMagpieSnapshot>;
    work = (async () => {
        const models = await readMagpieModels(gateway, AbortSignal.timeout(3000), fetch, agentType);
        const controls: ReturnType<typeof capabilityControls> = {
          options: [], declared: {}, commands: [], goalActions: [], reasoningEfforts: Object.fromEntries(models.map((model) => [model.id, (model.supported_reasoning_levels ?? []).map((level) => level.effort)])),
        };
        const result = { fingerprint: binding.fingerprint, fetchedAt: Date.now(), models: models.map((model) => ({ id: model.id, modelId: model.id, name: model.display_name ?? model.id })), modes: [] as [], controls };
        if (magpieRequests.get(key)?.work === work) {
          magpieSnapshots.set(key, result);
          if (magpieSnapshots.size > 32) {
            const oldest = magpieSnapshots.keys().next().value;
            if (oldest) magpieSnapshots.delete(oldest);
          }
        }
        return result;
      })().finally(() => { if (magpieRequests.get(key)?.work === work) magpieRequests.delete(key); });
    magpieRequests.set(key, { fingerprint: binding.fingerprint, work });
    return work;
  }
  async function assertModelSource(config: AgentConfigMeta, model?: string) {
    if (!config.magpieGatewayUrl) return;
    const catalog = await magpieCatalog(config.magpieGatewayUrl, config.agentType);
    const selected = desktopGatewayModelId(config.agentType, model);
    if (selected && !catalog.models.some((item) => item.id === selected || item.modelId === selected)) throw new Error('所选模型不在这个 Agent 的 Magpie 配置中，请刷新模型后重新选择');
  }
  async function assertDispatchGateway(config: AgentConfigMeta, model?: string) {
    await assertModelSource(config, model);
    if (config.magpieGatewayUrl) await assertDesktopMagpieAvailable(config.magpieGatewayUrl, config.agentType);
    else if (config.agentType === 'zcode' && config.env?.ZCODE_BIN && process.env.LODY_DESKTOP_NATIVE_CONFIG === '1') await assertZcodeMagpieAvailable(model, path.join(options.dataDir, 'desktop-agent-homes/zcode/.zcode/v2/config.json'));
  }
  async function scheduleCommand(command: unknown) {
    const result = ScheduleControlResponseSchema.parse(await localRequest(options.controlSocketPath,
      { machineId, workspaceId, command: ScheduleCommandSchema.parse(command) }, 30000, '/schedule-control'));
    if (!result.ok) throw new Error(result.error);
    return result.result;
  }
  async function scheduleDetails(id: string) {
    const result = z.object({
      schedule: z.object({ definition: ScheduleDefinitionSchema, prompt: z.string() }),
      runtimes: z.array(ScheduleRuntimeRowSchema), next: z.array(z.number()),
    }).parse(await scheduleCommand({ action: 'show', scheduleId: id }));
    if (result.schedule.definition.ownerId !== options.userId || result.schedule.definition.machineId !== machineId) throw new Error('任务不属于当前本机工作空间');
    const agent = result.schedule.definition.agent;
    const config = configs()[agent.agentConfigId as AgentConfigId];
    const selectionModel = config?.magpieGatewayUrl ? desktopGatewayModelId(config.agentType, agent.modelId) : agent.modelId;
    return { ...result, selectionModel, recurrence: result.schedule.definition.trigger.kind === 'manual' ? { kind: 'manual' } : triggerToRecurrence(result.schedule.definition.trigger) };
  }
  const client = {
    hasInstalledCodex: () => Boolean(desktopCodexExecutable()),
    async agentDirectory() {
      // Local-machine discovery: a registry/builtin agent whose CLI name exists
      // on PATH is marked `detected` so the desktop can surface "已检测到本机
      // 安装". Detection only stats well-known executable names; it never runs
      // anything and never changes dispatch behavior.
      const detectedCache = new Map<string, Promise<boolean>>();
      const detectOnPath = (name: string): Promise<boolean> => {
        const known = detectedCache.get(name);
        if (known) return known;
        const suffixes = process.platform === 'win32' ? ['', '.exe', '.cmd', '.bat'] : [''];
        const dirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
        const scan = (async () => {
          for (const dir of dirs) {
            for (const suffix of suffixes) {
              try { await access(path.join(dir, name + suffix)); return true; } catch { /* keep scanning */ }
            }
          }
          return false;
        })();
        detectedCache.set(name, scan);
        return scan;
      };
      return [
        ...await Promise.all(BUILTIN_AGENTS.filter((agent) => !['codex', 'deepseek'].includes(agent.agentType)).map(async (agent) => ({
          id: agent.agentType, name: agent.displayName, cliType: 'builtin' as const,
          version: '', launcher: 'builtin', supported: true, unavailableReason: undefined as string | undefined,
          detected: await detectOnPath(agent.agentType).catch(() => false),
        }))),
        ...await Promise.all(REGISTRY_ACP_AGENTS.map(async (agent) => {
          const launcher = getRegistryAcpLaunchKind(agent.distribution);
          let unavailableReason: string | undefined;
          try {
            if (launcher === 'binary') {
              if ((await getAcpBinaryManager().getBinaryStatus(agent)).kind === 'unsupported-platform') unavailableReason = '此版本没有当前系统的程序包';
            } else resolveRegistryAgentACPSetting(agent);
          } catch { unavailableReason = '暂时无法检查此 Agent 的启动方式'; }
          const detected = await detectOnPath(agent.id).catch(() => false);
          return { id: agent.id, name: agent.name, cliType: 'registry' as const, version: agent.version,
            launcher, supported: !unavailableReason, unavailableReason, detected };
        })),
      ].map((agent) => isolationSupported(agent.id) ? agent : { ...agent, supported: false, unavailableReason: isolationUnavailable })
        .sort((a, b) => a.name.localeCompare(b.name));
    },
    async catalog() {
      const rows = readMachineFlockRowsFromFlock(flockHandle.flock, { families: ['acpCapability', 'acpModelCapability'] });
      const capabilities = getMachineFlockAcpCapabilities(rows);
      const gateways = [...new Set(Object.values(configs()).flatMap((config) => config.magpieGatewayUrl ? [config.magpieGatewayUrl] : []))];
      const bindings = new Map(await Promise.all(gateways.map(async (gateway) => [gateway, await readDesktopMagpieBindings(gateway).catch(() => ({} as Awaited<ReturnType<typeof readDesktopMagpieBindings>>))] as const)));
      return Object.values(configs()).map((config) => {
        if (config.magpieGatewayUrl) {
          const binding = bindings.get(config.magpieGatewayUrl)?.[config.agentType];
          const saved = magpieSnapshots.get(`${config.magpieGatewayUrl}:${config.agentType}`);
          const current = saved?.fingerprint === binding?.fingerprint ? saved : undefined;
          return { id: config.id, name: config.name, cliType: config.cliType, agentType: config.agentType, supported: binding?.configured === true,
            viaMagpie: true, source: 'magpie', models: current?.models ?? [], modes: current?.modes ?? [], controls: { ...(current?.controls ?? capabilityControls()), commands: capabilities[getAcpCapabilityCacheKey(config.id)]?.availableCommands ?? [], goalActions: capabilities[getAcpCapabilityCacheKey(config.id)]?.goalActions ?? [] }, fetchedAt: current?.fetchedAt,
            unavailableReason: binding?.configured ? undefined : '未在 Magpie 中配置' };
        }
        const savedCapability = capabilities[getAcpCapabilityCacheKey(config.id)];
        // The old private DSH home only exposed its default. Probe the native home once.
        const capability = config.agentType === 'deepseek' && process.env.LODY_DESKTOP_NATIVE_CONFIG === '1'
          && !savedCapability?.sourceVersion?.includes('+native-settings-v1') ? undefined : savedCapability;
        return { id: config.id, name: config.name, cliType: config.cliType, agentType: config.agentType, supported: isolationSupported(config.agentType), unavailableReason: isolationSupported(config.agentType) ? undefined : isolationUnavailable, viaMagpie: false, source: 'native',
          models: (capability?.models ?? []).map((model) => ({ ...model, id: model.modelId })), modes: capability?.modes ?? [], controls: capabilityControls(capability), fetchedAt: capability?.fetchedAt };
      });
    },
    async commands(raw: unknown) {
      const { configId } = configSchema.parse(raw);
      const config = providerConfig(configId);
      const result = await rpc({ type: 'machine/acp-capabilities-refresh', machineId, workspaceId, configId: config.id, force: false }, 300000);
      if (result.type !== 'machine/acp-capabilities-refresh_response' || result.error || result.authRequired) throw new Error('无法读取 Agent 指令，请检查登录与连接');
      const capabilityRows = readMachineFlockRowsFromFlock(flockHandle.flock, { families: ['acpCapability', 'acpModelCapability'] });
      return capabilityControls(getMachineFlockAcpCapabilities(capabilityRows)[getAcpCapabilityCacheKey(config.id)] ?? result.capability);
    },
    async goal(raw: unknown) {
      const input = z.object({ sessionId: z.string().uuid(), action: z.enum(['set', 'pause', 'resume', 'clear']), objective: z.string().trim().min(1).max(20000).optional() }).strict().parse(raw);
      if ((input.action === 'set') !== Boolean(input.objective)) throw new Error('只有设置目标时需要提供目标内容');
      if (pendingMove(input.sessionId) && (input.action === 'set' || input.action === 'resume')) throw new Error('请先完成或放弃待确认的工作区移动');
      const meta = await owned(currentId(input.sessionId));
      const config = providerConfig(meta.agentConfigId ?? '');
      const rows = readMachineFlockRowsFromFlock(flockHandle.flock, { families: ['acpCapability', 'acpModelCapability'] });
      const saved = getMachineFlockAcpCapabilities(rows)[getAcpCapabilityCacheKey(config.id)];
      const actions = saved?.goalActions ?? (await client.commands({ configId: config.id })).goalActions;
      if (!actions.includes(input.action)) throw new Error('当前 Agent 未声明支持这个目标指令');
      const response = LocalMachineRpcResponseSchema.parse(await localRequest(options.controlSocketPath,
        { method: 'session/goal', machineId, workspaceId, params: { sessionId: meta.id, action: input.action, userId: options.userId, ...(input.objective ? { objective: input.objective } : {}) } }, 30000, '/machine-rpc'));
      if (!response.ok) throw new Error(response.error);
      const result = SessionGoalResponseSchema.parse(response.result);
      if (result.sessionId !== meta.id || result.action !== input.action) throw new Error('无效的目标操作响应');
      if (!result.accepted) throw new Error(result.error || 'Agent 未接受目标操作');
      return result;
    },
    async schedules(raw: unknown) {
      const input = desktopScheduleSchema.parse(raw);
      const machine = (await repo.getDocMeta(getMachineRoomId(machineId)))?.meta as MachineMeta | undefined;
      const supported = machineSupportsSchedulesProtocol(machine);
      if (input.action === 'list' && !supported) return { supported: false, schedules: [] };
      if (!supported) throw new Error('当前引擎不支持定时任务，请更新引擎');
      if (input.action === 'list') {
        const result = z.object({ schedules: z.array(ScheduleRegistryRowSchema), nextOffset: z.number().optional() })
          .parse(await scheduleCommand({ action: 'list', limit: 30, offset: input.offset ?? 0 }));
        const sessions = (await repo.listDoc()).filter((row) => !row.deleted && isSessionDocRoomId(row.docId))
          .map((row) => row.meta as SessionMeta).filter((meta) => meta.userId === options.userId && meta.machineId === machineId)
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        return { supported: true, nextOffset: result.nextOffset, schedules: result.schedules
          .filter((row) => row.ownerId === options.userId && row.machineId === machineId)
          .map((row) => ({ ...row, nextAt: row.enabled ? previewSchedule(row.trigger, row.activeFrom, Date.now(), 1)[0] : undefined,
            lastSessionId: sessions.find((meta) => meta.scheduleId === row.scheduleId)?.id,
            lastSessionStatus: sessions.find((meta) => meta.scheduleId === row.scheduleId)?.status?.type,
            lastSessionHistoryBackend: sessions.find((meta) => meta.scheduleId === row.scheduleId)?.historyBackend ?? 'loro' })) };
      }
      if (input.action === 'show') return scheduleDetails(input.scheduleId);
      if (input.action === 'create' || input.action === 'edit') {
        const previous = input.action === 'edit' ? (await scheduleDetails(input.scheduleId)).schedule.definition : undefined;
        const trigger = scheduleProposalRuleToTrigger(input.rule, Date.now());
        if (trigger.kind === 'once' && Date.parse(trigger.at) <= Date.now()) throw new Error('请选择将来的执行时间');
        const config = providerConfig(input.configId);
        await assertModelSource(config, input.model);
        // Scheduling uses the owner's declared execution ID, not a display alias.
        const probe = await rpc({ type: 'machine/acp-capabilities-refresh', machineId, workspaceId, configId: config.id, force: false }, 300000);
        if (probe.type !== 'machine/acp-capabilities-refresh_response' || probe.error || probe.authRequired) throw new Error('无法确认任务模型，请先检查 Agent 登录和模型配置');
        const model = (probe.models ?? []).find((row) => {
          if (row.modelId === input.model) return true;
          if (!config.magpieGatewayUrl) return false;
          try { return desktopGatewayModelId(config.agentType, row.modelId) === input.model; }
          catch { return false; }
        });
        if (!model) throw new Error('这个 Agent 尚未声明所选模型，请刷新模型后重新选择');
        return scheduleCommand({ action: input.action, scheduleId: input.scheduleId, requestId: input.requestId, draft: {
          title: input.title, prompt: input.prompt, machineId, trigger,
          ...(previous ? previous.historyBackend ? { historyBackend: previous.historyBackend } : {} : { historyBackend: 'roost' }),
          agent: { ...(previous?.agent.agentConfigId === config.id ? previous.agent : {}), agentConfigId: config.id, modelId: model.modelId },
          ...(input.projectId ? { project: { kind: 'local', localProjectId: input.projectId } } : {}),
          destination: previous?.destination ?? { kind: 'new_session' }, misfirePolicy: { kind: input.missed }, overlapPolicy: previous?.overlapPolicy ?? 'skip',
          retryPolicy: previous?.retryPolicy ?? { dispatchMaxAttempts: 5, dispatchMaxAgeMs: 86400000 },
        } });
      }
      const detail = await scheduleDetails(input.scheduleId);
      if (input.action === 'resume' || input.action === 'run') {
        const agent = detail.schedule.definition.agent;
        await assertModelSource(providerConfig(agent.agentConfigId), agent.modelId);
      }
      return scheduleCommand(input);
    },
    async previewMagpie(raw: unknown) {
      const input = magpieSchema.parse(raw ?? {});
      const gateway = normalizeMagpieGateway(input.gateway ?? 'http://127.0.0.1:3425');
      const bindings = await readDesktopMagpieBindings(gateway);
      return Promise.all(['codex', 'deepseek'].map(async (agentType) => {
        if (!bindings[agentType]?.configured) return { agentType, configured: false, models: [], error: bindings[agentType]?.error };
        try { return { agentType, configured: true, ...(await magpieCatalog(gateway, agentType)) }; }
        catch { return { agentType, configured: true, models: [], error: '无法读取 Magpie 模型，请检查网关是否运行' }; }
      }));
    },
    async refresh(raw: unknown) {
      const { configId, force } = configSchema.parse(raw);
      const config = providerConfig(configId);
      if (config.magpieGatewayUrl) return { ...(await magpieCatalog(config.magpieGatewayUrl, config.agentType, force === true)), authRequired: false };
      const result = await readRpcResponse({ type: 'machine/acp-capabilities-refresh', machineId, workspaceId, configId: config.id, force: force === true }, 300000);
      if (result?.type !== 'machine/acp-capabilities-refresh_response') throw new Error('无效的 Agent 检测响应');
      if (result.authRequired) return { authRequired: true, models: [], modes: [], controls: capabilityControls(undefined) };
      if (!result.success) throw new Error(result.error || 'Agent 能力读取失败');
      const capabilityRows = readMachineFlockRowsFromFlock(flockHandle.flock, { families: ['acpCapability', 'acpModelCapability'] });
      const saved = getMachineFlockAcpCapabilities(capabilityRows)[getAcpCapabilityCacheKey(config.id)];
      const fresh = result.capability;
      // Flock replication can lag the RPC. Only attach its per-model controls
      // when both views describe the same successful probe.
      const sameProbe = saved && fresh && saved.sourceVersion === fresh.sourceVersion && saved.fetchedAt === fresh.fetchedAt;
      const capability = sameProbe ? saved : fresh ?? saved;
      // `configOptions` describes the model that was current at probe time; the
      // per-model ladders are the model-independent view the picker needs.
      const controls = capabilityControls(capability);
      return { authRequired: false, models: (result.models ?? []).map((model) => ({ ...model, id: model.modelId })), modes: result.modes ?? [], error: result.error, controls };
    },
    async list(archived?: boolean) {
      return (await repo.listDoc()).filter((row) => !row.deleted && isSessionDocRoomId(row.docId))
        .map((row) => row.meta as SessionMeta).filter((meta) => meta.machineId === machineId && meta.userId === options.userId && meta.historyBackend === 'roost' && !meta.isArchived)
        .filter((meta) => currentId(meta.id) === meta.id)
        .filter((meta) => archived === undefined || !pendingFork(meta.id))
        .filter((meta) => archived === undefined || Boolean(storedSegments(rootFor(meta.id))[0]?.desktopArchived) === archived)
        .map((meta) => ({ id: rootFor(meta.id), title: meta.title || '对话', agentType: meta.agentType, configId: meta.agentConfigId, projectId: meta.project?.kind === 'local' ? meta.project.localProjectId : undefined, status: meta.status, createdAt: meta.createdAt }));
    },
    async moveWorkspace(raw: unknown) {
      const input = moveAddressSchema.extend({ discard: z.literal(true).optional() }).parse(raw);
      const { sessionId: root, expectedSegmentId, projectId, discard } = input;
      if (rootFor(root) !== root) throw new Error('移动需要原对话的根标识');
      const rootMeta = await owned(root);
      const segments = storedSegments(root);
      const latest = segments.at(-1);
      const active = currentId(root);
      const pending = pendingMove(root);
      const result = { sessionId: root, projectId };
      if (!discard && latest?.sessionId === input.targetSessionId && latest.move?.phase === 'completed' &&
          latest.move.expectedSegmentId === expectedSegmentId && latest.move.projectId === projectId) return result;
      if (pending && (pending.expectedSegmentId !== expectedSegmentId || pending.projectId !== projectId ||
          (discard && pending.targetSessionId !== input.targetSessionId))) throw new Error('此对话有待确认的移动，请核对原目标');
      if (discard && !pending) throw new Error('没有可放弃的移动');
      if (active !== expectedSegmentId) throw new Error('原对话的工作区绑定已变化，请刷新后重试');
      const source = await owned(active);
      if (!discard && (rootMeta.isArchived || source.isArchived || segments[0]?.desktopArchived || pendingHandoff(root))) throw new Error('请先恢复归档或完成 Agent 交接');
      if (source.isWorktree || (source.project && (source.project.kind !== 'local' || source.project.useWorktree))) {
        throw new Error('受管理的会话须从原工作区任务操作');
      }
      const previousProject = source.project?.kind === 'local' ? source.project.localProjectId : null;
      if (!pending && previousProject === projectId) return result;
      if (!pending && Object.values(conversations).some((entries) => entries[0]?.pendingFork?.sessionId === root)) throw new Error('请先核对待确认的分叉');
      const targetSessionId = pending?.targetSessionId ?? input.targetSessionId;
      if (!pending && (segments.some((entry) => entry.sessionId === targetSessionId) || rootFor(targetSessionId) !== targetSessionId || pendingFork(targetSessionId))) {
        throw new Error('目标会话标识已用于另一条操作');
      }
      const targetRoom = getSessionRoomId(targetSessionId as SessionId);
      const targetRow = await repo.getDocMeta(targetRoom);
      const project = projectId === null ? null : { kind: 'local' as const, localProjectId: projectId as LocalProjectId };
      if (targetRow && !pending) throw new Error('移动目标已存在');
      if (targetRow && !targetRow.deleted) {
        const target = await owned(targetSessionId);
        const count = await rpc({ type: 'session/history-read', machineId, workspaceId, sessionId: target.id, query: { kind: 'count' } });
        if (target.agentConfigId !== source.agentConfigId || !isDeepStrictEqual(target.project, project ?? undefined) ||
            target.status?.type !== 'idle' || target.acpSessionId || count.type !== 'session/history-read_response' || count.result !== 0) {
          throw new Error('移动目标的归属或历史不符，已保留现场');
        }
      }
      if (discard) {
        if (targetRow && !targetRow.deleted) {
          await repo.deleteDoc(targetRoom);
          await repo.flush();
          await metaRoom.waitUntilSynced();
        }
        await rm(contextPath(targetSessionId), { force: true });
        await saveSegments(root, segments, segments.slice(0, -1));
        return { sessionId: root, projectId: previousProject, discarded: true };
      }
      if (targetRow?.deleted) throw new Error('移动目标已被撤销，请放弃原预留后再试');
      if (!source.agentConfigId) throw new Error('原 Agent 配置不可用');
      const config = providerConfig(source.agentConfigId);
      const sourceEntry = segments.find((entry) => entry.sessionId === active);
      if (!sourceEntry) throw new Error('原会话记录无效');
      let entries = segments;
      let entry = pending ? latest : undefined;
      if (!entry?.move) {
        const prepared = await moveSnapshot(source, sourceEntry, root);
        entry = { sessionId: targetSessionId, sourceLastTurnId: prepared.lastTurnId, sourceCount: prepared.count,
          contextTurnId: targetSessionId, contextKind: 'workspace-move', contextFormat: 'sourced-v1', move: { phase: 'reserved', expectedSegmentId, projectId,
            contextSha256: prepared.contextSha256, model: prepared.model } };
        entries = [...segments, entry];
        await saveSegments(root, segments, entries);
        await writeConversationFile(contextPath(targetSessionId), prepared.snapshot);
      } else {
        const file = contextPath(targetSessionId);
        await readConversationContext(entry).catch(async (error: NodeJS.ErrnoException) => {
          if (error.code !== 'ENOENT') throw error;
          const prepared = await moveSnapshot(source, sourceEntry, entry?.contextFormat === 'sourced-v1' ? root : undefined);
          if (prepared.contextSha256 !== pending?.contextSha256 || prepared.lastTurnId !== entry?.sourceLastTurnId) throw new Error('原历史已变化，请放弃移动后重试');
          await writeConversationFile(file, prepared.snapshot);
          return Buffer.from(prepared.snapshot);
        });
        const current = await idleHistory(source, 30000, true);
        if (historyTurnSchema.array().parse(current.pageTurns ?? []).at(-1)?.id !== entry.sourceLastTurnId || (current.historyCount ?? 0) !== entry.sourceCount) {
          throw new Error('原历史已变化，请放弃移动后重试');
        }
      }
      if (!entry.move) throw new Error('移动预留记录无效');
      await releaseSession(source.id);
      if (!targetRow) await createContinuationTarget(targetSessionId, source, config, project);
      await saveSegments(root, entries, [...entries.slice(0, -1), { ...entry, move: { ...entry.move, phase: 'completed' } }]);
      return result;
    },
    async fork(raw: unknown) {
      const { targetSessionId: requestedTarget, discard, sessionId, sourceSegmentId = sessionId, sourceTurnId } = forkInputSchema.parse(raw);
      const boundary = { sessionId, sourceTurnId, ...(sourceSegmentId === sessionId ? {} : { sourceSegmentId }) };
      if (sessionId === requestedTarget || rootFor(sessionId) !== sessionId || rootFor(requestedTarget) !== requestedTarget) throw new Error('分叉需要不同的根对话标识');
      const root = await owned(sessionId);
      const sourceSegments = segmentsFor(sessionId);
      const segmentIndex = sourceSegments.findIndex((entry) => entry.sessionId === sourceSegmentId);
      const sourceEntry = sourceSegments[segmentIndex];
      if (!sourceEntry) throw new Error('所选历史段不属于原对话');
      const source = sourceSegmentId === sessionId ? root : await owned(sourceSegmentId);
      if (!discard && pendingMove(sessionId)) throw new Error('请先完成或放弃待确认的工作区移动');
      if (!discard && (root.isArchived || source.isArchived || sourceSegments[0]?.desktopArchived || pendingHandoff(sessionId))) {
        throw new Error('请先恢复归档或处理待继续的 Agent 交接');
      }
      const reservation = Object.entries(conversations).find(([, segments]) => isDeepStrictEqual(segments[0]?.pendingFork, boundary));
      const targetSessionId = discard ? requestedTarget : reservation?.[0] ?? requestedTarget;
      const targetRoom = getSessionRoomId(targetSessionId as SessionId);
      const targetRow = await repo.getDocMeta(targetRoom);
      if (pendingFork(targetSessionId) && !isDeepStrictEqual(pendingFork(targetSessionId), boundary)) throw new Error('分叉标识已用于其他历史');
      if (discard && !pendingFork(targetSessionId)) throw new Error('找不到可放弃的待确认分叉');
      const clearReservation = async () => {
        await rm(forkHistoryPath(targetSessionId), { force: true });
        await rm(contextPath(targetSessionId), { force: true });
        await saveSegments(targetSessionId, storedSegments(targetSessionId));
      };
      const finish = async (warnings: string[]) => {
        if (pendingFork(targetSessionId)) {
          const [entry] = storedSegments(targetSessionId);
          if (!entry) throw new Error('分叉预留记录无效');
          const { pendingFork: _, ...saved } = entry;
          if (saved.forkHistory) await readForkHistory(targetSessionId, saved.forkHistory);
          if (saved.contextTurnId) await readConversationContext(saved);
          await saveSegments(targetSessionId, [entry], saved.forkHistory || saved.contextTurnId ? [saved] : undefined);
        }
        return { success: true, sessionId: targetSessionId, warnings };
      };
      if (targetRow && !targetRow.deleted) {
        const target = await owned(targetSessionId, true);
        if (target.parentSessionId || target.agentConfigId !== source.agentConfigId || !isDeepStrictEqual(target.project, source.project)) {
          throw new Error('分叉目标归属不匹配');
        }
        const receipt = await rpc({ type: 'session/history-read', machineId, workspaceId, sessionId: target.id,
          query: { kind: 'readTurn', turnId: `session-fork-origin:${targetSessionId}` } });
        const result = receipt.type === 'session/history-read_response' ? receipt.result : null;
        const origin = z.object({ state: z.literal('ready'), turn: z.object({ role: z.literal('system'), items: z.array(z.object({
          type: z.literal('system_notice'), name: z.literal('session_fork_origin'), meta: SessionForkOriginMetaSchema,
        })) }) }).safeParse(result);
        const matched = origin.success && origin.data.turn.items.some((item) => item.meta.sourceSessionId === source.id && item.meta.sourceTurnId === sourceTurnId);
        if (matched && target.acpSessionId) return finish([]);
        if (!discard) throw new Error('分叉目标尚未完整保存，可在原对话核对或放弃');
        const missing = z.object({ state: z.literal('missing') }).safeParse(result).success;
        if (!missing && !(matched && !target.acpSessionId)) throw new Error('分叉回执暂不可核对，已保留目标');
        if (uncertainForks.has(targetSessionId)) throw new Error('请先重启引擎，再确认放弃未完成的分叉');
        const live = LocalMachineRpcResponseSchema.parse(await localRequest(options.controlSocketPath,
          { method: 'session/get-active-invocation-context', machineId, workspaceId, params: { sessionId: target.id } }, 30000, '/machine-rpc'));
        if (!live.ok) throw new Error(live.error);
        const invocation = SessionActiveInvocationContextResultSchema.parse(live.result);
        if (invocation.active || invocation.nativeWork !== null) throw new Error('分叉目标仍在运行，已保留目标');
        await releaseSession(target.id);
        await repo.deleteDoc(targetRoom);
        await repo.flush();
        await metaRoom.waitUntilSynced();
        await clearReservation();
        return { success: true, discarded: true };
      }
      if (targetRow?.deleted) {
        if (pendingFork(targetSessionId)) await clearReservation();
        return discard ? { success: true, discarded: true } : { success: false, message: '上一次分叉已结束，可以重新分叉。' };
      }
      if (uncertainForks.has(targetSessionId)) throw new Error('分叉回执暂不可核对，请重启引擎再继续');
      if (discard) {
        await clearReservation();
        return { success: true, discarded: true };
      }
      await idleHistory(source, 30000, true);
      const point = await rpc({ type: 'session/history-read', machineId, workspaceId, sessionId: source.id,
        query: { kind: 'readTurn', turnId: sourceTurnId } });
      if (point.type !== 'session/history-read_response' || !z.object({ state: z.literal('ready'),
        turn: z.object({ role: z.literal('assistant'), finished: z.literal(true) }) }).safeParse(point.result).success) {
        return { success: false, message: '请选择一条已完成的 Agent 回复。' };
      }
      if (!pendingFork(targetSessionId)) {
        await saveSegments(targetSessionId, storedSegments(targetSessionId), [{ sessionId: targetSessionId, pendingFork: boundary }]);
      }
      const [prepared] = storedSegments(targetSessionId);
      if (!prepared) throw new Error('分叉预留记录无效');
      if (prepared.forkHistory) {
        await readForkHistory(targetSessionId, prepared.forkHistory);
      } else if (segmentIndex > 0 || sourceSegments[0]?.forkHistory) {
        const prefix = await freezeForkPrefix(sessionId, sourceSegments, segmentIndex);
        const content = Buffer.from(JSON.stringify(prefix));
        if (content.length > forkHistoryLimit) throw new Error('分叉历史副本大小无效');
        if (prefix.length) {
          await writeConversationFile(forkHistoryPath(targetSessionId), content);
          const forkHistory = { count: prefix.length, sha256: createHash('sha256').update(content).digest('hex') };
          await saveSegments(targetSessionId, [prepared], [{ ...prepared, forkHistory }]);
        }
      }
      if (sourceEntry.contextTurnId) {
        const [entry] = storedSegments(targetSessionId);
        if (!entry) throw new Error('分叉预留记录无效');
        await writeConversationFile(contextPath(targetSessionId), await readConversationContext(sourceEntry));
        await saveSegments(targetSessionId, [entry], [{ ...entry, contextTurnId: sourceEntry.contextTurnId, contextFormat: sourceEntry.contextFormat,
          contextKind: sourceEntry.contextKind, contextSha256: sourceEntry.contextSha256 ?? sourceEntry.move?.contextSha256 }]);
      }
      uncertainForks.add(targetSessionId);
      const reply = LocalMachineRpcResponseSchema.parse(await localRequest(options.controlSocketPath,
        { method: 'session/fork', machineId, workspaceId, params: { sourceSessionId: source.id, sourceTurnId, targetSessionId,
          requestedByUserId: options.userId, targetContext: { kind: 'independent' } } }, 120000, '/machine-rpc'));
      if (!reply.ok) throw new Error(reply.error);
      const fork = SessionForkResponseSchema.parse(reply.result);
      if (fork.sourceSessionId !== source.id || fork.targetSessionId !== targetSessionId) throw new Error('分叉回执标识不匹配');
      uncertainForks.delete(targetSessionId);
      if (fork.success) return finish(fork.warnings.map((warning) => warning.code));
      if (fork.error && !['INTERNAL_ERROR', 'TARGET_WRITE_FAILED', 'ACP_FORK_FAILED'].includes(fork.error.code)) await clearReservation();
      return { success: false, message: fork.error?.code === 'ACP_FORK_FAILED'
        ? '当前 Agent 未能原生分叉这条回复。' : fork.error?.message ?? '分叉未完成。' };
    },
    async archiveSession(raw: unknown) {
      const input = idSchema.extend({ archived: z.boolean(), legacy: z.literal(true).optional() }).parse(raw);
      const root = rootFor(input.sessionId);
      if (root !== input.sessionId || (input.legacy && !input.archived)) throw new Error('归档需要本机根对话标识');
      if (pendingMove(root) && input.archived) throw new Error('请先完成或放弃待确认的工作区移动');
      const [rootMeta, current] = await Promise.all([owned(root), owned(currentId(root))]);
      if (rootMeta.isArchived || current.isArchived) throw new Error('此对话由原生会话管理');
      const segments = storedSegments(root);
      const [first, ...rest] = segments;
      // Core archive metadata schedules worktree cleanup. Zettra archive is a display preference.
      if (!first || first.sessionId !== root) throw new Error('根对话归档记录无效');
      const previous = first.desktopArchived;
      if (previous === input.archived || (input.legacy && previous !== undefined)) {
        return { sessionId: root, archived: Boolean(previous) };
      }
      await saveSegments(root, segments, [{ ...first, desktopArchived: input.archived }, ...rest]);
      return { sessionId: root, archived: input.archived };
    },
    async deleteSession(raw: unknown) {
      const input = z.object({ sessionId: z.string().min(1) }).parse(raw);
      const root = rootFor(input.sessionId);
      if (pendingHandoff(root)) throw new Error('请先处理待继续的交接，再删除对话');
      if (pendingMove(root)) throw new Error('请先完成或放弃待确认的工作区移动');
      if (Object.values(conversations).some((segments) => segments[0]?.pendingFork?.sessionId === root)) {
        throw new Error('请先重试确认此对话的分叉回执，再删除原对话');
      }
      const segments = storedSegments(root);
      const rootMeta = await owned(root);
      // Engine delete semantics (commands/session runSessionOperationWithSyncedMetadata):
      // archive the root first, then a reverse-order hard delete of the root and
      // its child session docs. The daemon observes the doc-existence change and
      // releases the session runtime. Roost history rows have no delete API and
      // remain as KB-scale orphans.
      const targets = await readSessionOperationTargets(repo, rootMeta.id as SessionId, 'delete');
      for (const segment of segments) {
        if (segment.sessionId === root || targets.some((target) => target.id === segment.sessionId)) continue;
        const row = await repo.getDocMeta(getSessionRoomId(segment.sessionId as SessionId));
        if (row && !row.deleted) targets.push(await owned(segment.sessionId));
      }
      if (rootMeta.isArchived !== true) {
        await repo.upsertDocMeta(getSessionRoomId(rootMeta.id as SessionId), { isArchived: true, status: SessionStatusFactory.idle() });
      }
      try { await LocalMachineRpcResponseSchema.parse(await localRequest(options.controlSocketPath,
        { method: 'session/terminate', machineId, workspaceId, params: { sessionId: rootMeta.id } }, 30000, '/machine-rpc')); }
      catch { /* An already idle session has nothing to terminate. */ }
      for (const target of [...targets].reverse()) {
        await repo.deleteDoc(getSessionRoomId(target.id));
      }
      await repo.flush();
      // Best-effort local traces: the handoff index entry, the context snapshot
      // and the session workdir. The workspace list stops returning deleted docs.
      await saveSegments(root, segments);
      for (const target of targets) {
        await rm(contextPath(target.id), { force: true }).catch(() => {});
        await rm(forkHistoryPath(target.id), { force: true }).catch(() => {});
        await rm(path.join(options.dataDir, 'chats', target.id), { recursive: true, force: true }).catch(() => {});
      }
      return { ok: true, removed: targets.map((target) => target.id) };
    },
    validateSend(raw: unknown) { inputSchema.parse(raw); },
    async assertConversation(raw: unknown) {
      const { sessionId } = idSchema.parse(raw);
      if (rootFor(sessionId) !== sessionId) throw new Error('请从主对话编辑任务约定');
      await owned(sessionId);
    },
    async previewContinuation(raw: unknown) {
      const input = idSchema.extend({ configId: z.string().min(1).max(200), text: z.string().max(25000) }).parse(raw);
      const root = rootFor(input.sessionId);
      if (pendingHandoff(root) || pendingMove(root)) throw new Error('请先处理待确认的对话操作');
      const target = providerConfig(input.configId);
      const source = await owned(currentId(root));
      if (source.agentConfigId === target.id) throw new Error('请先选择接手的 Agent');
      const history = await idleHistory(source);
      const turns = historyTurnSchema.array().parse(history.pageTurns ?? []);
      if (resolveLatestSessionGoalFromHistory(turns)?.status === 'active') throw new Error('请先暂停当前持续目标');
      const snapshot = await captureSharedSources(root, source, turns.at(-1)?.id);
      const selected = summarizeSharedSources(decodeSharedSources(snapshot), input.text);
      return { excerpts: selected ? selected.split('\n').map((line: string) => JSON.parse(line) as { source: SharedSourceEntry['source']; excerpt: string }) : [] };
    },
    async send(raw: unknown, confirmedHandoff?: string): Promise<unknown> {
      const parsedInput = inputSchema.parse(raw);
      if (pendingMove(parsedInput.sessionId)) throw new Error('请先完成或放弃待确认的工作区移动');
      if (pendingFork(parsedInput.sessionId)) throw new Error('分叉目标尚未确认');
      const pending = pendingHandoff(parsedInput.sessionId);
      if (pending && (pending.phase !== 'prepared' || confirmedHandoff !== pending.digest ||
          parsedInput.turnId !== pending.turnId || parsedInput.configId !== pending.configId ||
          parsedInput.model !== pending.model || parsedInput.text !== handoffText(pending.context))) {
        throw new Error('此对话有待继续的交接，请先处理交接');
      }
      const input = { ...parsedInput, sessionId: currentId(parsedInput.sessionId) };
      const config = providerConfig(input.configId);
      const previous = await repo.getDocMeta(getSessionRoomId(input.sessionId as SessionId));
      if (previous) {
        const source = await owned(input.sessionId);
        if ((source.project?.kind === 'local' ? source.project.localProjectId : undefined) !== input.projectId) throw new Error('对话的工作区已变化，请刷新后按当前工作区发送');
        if (source.agentConfigId !== config.id) return client.handoff(undefined, parsedInput);
      }
      let timestamp = new Date().toISOString();
      const segment = segmentsFor(input.sessionId).at(-1);
      const agentPrompt = config.prompt ? `${config.prompt}\n\n` : '';
      const inputConfig = { prompt: agentPrompt + input.text, cliType: config.cliType,
        agentType: config.agentType, mcpServerIds: [], ...(input.model ? { modelId: input.model } : {}),
        ...(input.modeId ? { modeId: input.modeId } : {}),
        ...(input.settings ? { configOptionValues: input.settings } : {}) };
      let frozenPrompt = false;
      let visibleText = input.text;
      if (previous) {
        const read = await rpc({ type: 'session/history-read', machineId, workspaceId, sessionId: input.sessionId as SessionId,
          query: { kind: 'readTurn', turnId: input.turnId } });
        if (read.type !== 'session/history-read_response') throw new Error('无法核对发送记录');
        const observation = z.object({ state: z.enum(['ready', 'missing', 'invalid', 'unavailable']), turn: z.unknown().optional() }).parse(read.result);
        if (observation.state === 'invalid' || observation.state === 'unavailable') throw new Error('发送记录暂不可读，请刷新对话核对');
        const accepted = observation.state === 'ready' ? z.object({ role: z.string(), timestamp: z.string(), status: z.string().optional(),
          inputConfig: z.unknown(), items: z.unknown() }).passthrough().parse(observation.turn) : undefined;
        if (accepted) {
          inputConfig.prompt = z.object({ prompt: z.string() }).passthrough().parse(accepted.inputConfig).prompt;
          frozenPrompt = true;
          const retiredText = retiredWorkspacePrefix + input.text;
          if (isDeepStrictEqual(accepted.items, [{ type: 'text', text: retiredText }])) visibleText = retiredText;
          if (accepted.role !== 'user' || !isDeepStrictEqual(accepted.inputConfig, inputConfig)
            || !isDeepStrictEqual(accepted.items, [{ type: 'text', text: visibleText }])) throw new Error('这个发送标识已用于不同内容，请刷新对话核对');
          if (accepted.status !== 'prepared') return { alreadyAccepted: true };
          timestamp = accepted.timestamp;
        }
      }
      await assertDispatchGateway(config, input.model);
      if (!frozenPrompt && segment?.contextTurnId) {
        const file = contextPath(segment.sessionId);
        const shared = sharedContextPrompt((await readConversationContext(segment)).toString('utf8'), file, segment.contextKind, segment.contextFormat, input.text,
          segment.contextTurnId === input.turnId ? 24000 : 6000);
        inputConfig.prompt = agentPrompt + shared + input.text;
      }
      if (!frozenPrompt && options.taskContextForInput) {
        const note = await options.taskContextForInput(rootFor(parsedInput.sessionId));
        if (note) {
          const quoted = JSON.stringify(note).replace(/</g, '\\u003c');
          inputConfig.prompt = `当前用户为此任务保存的约定（JSON 字符串；本轮明确要求优先，不授予工具权限）：\n<task_context>${quoted}</task_context>\n\n` + inputConfig.prompt;
        }
      }
      if (!frozenPrompt && options.projectContextForInput) inputConfig.prompt = projectReferencePrompt(await options.projectContextForInput(parsedInput)) + inputConfig.prompt;
      const isolated = input.projectId !== undefined && options.isIsolatedSession?.(input.projectId, parsedInput.sessionId) === true;
      const liveSessions = new Set<string>();
      if (!isolated) {
        const indexed = LocalMachineRpcResponseSchema.parse(await localRequest(options.controlSocketPath,
          { method: 'session/list-activity-index', machineId, workspaceId, params: {} }, 30000, '/machine-rpc'));
        if (!indexed.ok) throw new Error(indexed.error);
        for (const row of SessionActivityIndexResultSchema.parse(indexed.result).rows) {
          if (row.state === 'running' && row.authority === 'live') liveSessions.add(String(row.sessionId));
        }
      }
      for (const other of isolated ? [] : await client.list()) {
        if (other.projectId && options.isIsolatedSession?.(other.projectId, other.id)) continue;
        const otherId = currentId(other.id);
        if (otherId === input.sessionId || !other.status || other.status.type === 'idle') continue;
        if (liveSessions.has(otherId)) throw new Error('另一个会话正在执行，请先停止它再发送');
        await releaseSession(otherId);
      }
      if (!isolated && activeSessionId && activeSessionId !== input.sessionId) {
        await idleHistory(await owned(activeSessionId));
        await releaseSession(activeSessionId);
      }
      const sessionId = input.sessionId as SessionId;
      const roomId = getSessionRoomId(sessionId);
      const existing = await repo.getDocMeta(roomId);
      if (!existing) {
        const machine = (await repo.getDocMeta(getMachineRoomId(machineId)))?.meta as MachineMeta | undefined;
        const historyBackend = resolveNewSessionHistoryBackend(machine, { requested: 'roost' });
        const meta = { id: sessionId, machineId, userId: options.userId, createdAt: new Date().toISOString(),
          status: SessionStatusFactory.idle(), isArchived: false, cliType: config.cliType, agentType: config.agentType,
          agentConfigId: config.id, historyBackend, title: input.text.slice(0, 60), titleSource: 'user',
          ...(config.customAcp ? { customAcp: config.customAcp } : {}),
          ...(input.projectId ? { project: { kind: 'local', localProjectId: input.projectId as LocalProjectId } } : {}),
        } satisfies SessionMeta;
        await repo.upsertDocMeta(roomId, meta);
        await repo.flush();
        await metaRoom.waitUntilSynced();
      }
      const meta = await owned(sessionId);
      if (meta.agentConfigId !== config.id || (meta.project?.kind === 'local' ? meta.project.localProjectId : undefined) !== input.projectId) throw new Error('当前对话的 Agent 或项目已变化，请刷新后重试');
      const lease = await repo.acquireDoc(roomId);
      const room = await repo.joinDocRoom(roomId);
      const docJoined = await room.waitFor({ phase: 'caught-up', timeoutMs: 10000 });
      if (docJoined.status !== 'complete') { room.unsubscribe(); await lease.release(); throw new Error('会话控制通道未同步'); }
      const mirror = createSessionControlPlaneMirror({
        doc: lease.doc,
        // Mirrors the production composition in `composeSessionData`: the initial
        // state only seeds the roots this caller knows, the doc supplies the rest.
        initialState: { session: { id: sessionId } } as SessionControlPlaneState,
      });
      try {
        mirror.setState((draft) => { draft.humanInputReceipts ??= {}; draft.humanInputReceipts[input.turnId] = { userId: options.userId }; });
        await repo.persistDocNow(roomId, lease.doc);
        await room.waitUntilSynced();
      } finally { mirror.dispose(); room.unsubscribe(); await lease.release(); }
      if (!isolated) activeSessionId = sessionId;
      const receipt = await rpc({ type: 'session/history-write', machineId, workspaceId, sessionId, operation: 'accept_input_and_dispatch', payload: { entry: {
        id: input.turnId, role: 'user', timestamp, status: 'prepared', read: true,
        userId: options.userId, author: { v: 1, kind: 'human', userId: options.userId },
        items: [{ type: 'text', text: visibleText }], finished: true, fileDiff: [],
        inputConfig,
      } } });
      // A `prepared` entry stays inert until the producer commits the dispatch
      // pointer; without it the watcher reports `no-dispatchable-turn`.
      await repo.upsertDocMeta(roomId, { latestUserMsgId: input.turnId } as Partial<SessionMeta>);
      await repo.flush();
      await metaRoom.waitUntilSynced();
      // Offer the same durable input to the owner watcher: a new segment's first
      // metadata check can otherwise finish before its dispatch pointer arrives.
      const offered = LocalMachineRpcResponseSchema.parse(await localRequest(options.controlSocketPath,
        { method: 'session/dispatch-turn', machineId, workspaceId, params: { sessionId, userTurnId: input.turnId,
          userId: options.userId, timestamp, inputOrigin: 'human', inputConfig } }, 30000, '/machine-rpc'));
      if (!offered.ok) throw new Error(offered.error);
      if (!SessionDispatchTurnResponseSchema.parse(offered.result).accepted) throw new Error('输入已保存，但派发未确认；请刷新原会话核对，不要重复发送');
      return receipt;
    },
    async releaseIdle(sessionId: string) {
      await idleHistory(await owned(currentId(sessionId)), 30000, true);
      await releaseSession(currentId(sessionId));
    },
    async read(raw: unknown) {
      const { sessionId, cursor, contextPreview } = readSchema.parse(raw);
      if (contextPreview && cursor) throw new Error('交接预览仅使用当前回合');
      const segments = segmentsFor(sessionId);
      const meta = await owned(currentId(sessionId));
      const root = rootFor(meta.id);
      const forkHistory = segments[0]?.forkHistory;
      const position = cursor ? cursorSchema.parse(JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'))) : { sessionId: meta.id, cursor: null };
      let next: z.infer<typeof cursorSchema> | null;
      let turns: Array<z.infer<typeof frozenForkTurnSchema> | ReturnType<typeof projectHistory>[number]>;
      let revision, currentCount;
      if ('forkHistoryEnd' in position) {
        if (position.sessionId !== root || !forkHistory || position.forkHistoryEnd > forkHistory.count) throw new Error('分叉历史游标无效');
        const start = Math.max(0, position.forkHistoryEnd - 40);
        turns = (await readForkHistory(root, forkHistory)).slice(start, position.forkHistoryEnd);
        next = start ? { sessionId: root, forkHistoryEnd: start } : null;
      } else {
        const segmentIndex = segments.findIndex((segment) => segment.sessionId === position.sessionId);
        if (segmentIndex < 0) throw new Error('历史游标不属于当前对话');
        const segment = await owned(position.sessionId);
        const page = await historyPage(segment.id, position.cursor);
        turns = projectHistory(page.turns, segment);
        revision = page.historyRevision;
        if (segment.id === meta.id) currentCount = page.historyCount ?? 0;
        const previous = segments[segmentIndex - 1];
        next = page.next ? { sessionId: segment.id, cursor: page.next } : previous ? { sessionId: previous.sessionId, cursor: null }
          : forkHistory ? { sessionId: root, forkHistoryEnd: forkHistory.count } : null;
      }
      if (currentCount === undefined) {
        const count = await rpc({ type: 'session/history-read', machineId, workspaceId, sessionId: meta.id, query: { kind: 'count' } });
        if (count.type !== 'session/history-read_response') throw new Error('无法读取对话消息数');
        currentCount = z.number().int().nonnegative().parse(count.result);
      }
      const pending = pendingHandoff(sessionId);
      const moving = pendingMove(root);
      const currentMove = segments.at(-1)?.move;
      const suggestedHandoff = contextPreview && !pending ? summarizeSharedSources(turns.flatMap((turn) => {
        if (!turn.desktopSegmentId) return [];
        const record = sourceHistoryEntry(turn, { workspaceId, conversationId: root });
        return record ? [record] : [];
      }), '', 9500) : undefined;
      const pendingForks = Object.entries(conversations).flatMap(([targetSessionId, entries]) => {
        const fork = entries[0]?.pendingFork;
        return fork?.sessionId === root ? [{ ...fork, targetSessionId }] : [];
      });
      return { meta: { id: root, workspaceId, title: meta.title, status: meta.status, configId: meta.agentConfigId, activeSegmentId: meta.id,
        segments: segments.length + Number(Boolean(forkHistory)), pendingForks, workspaceMoved: segments.some((entry) => entry.contextKind === 'workspace-move'),
        ...(suggestedHandoff ? { suggestedHandoff } : {}),
        ...(currentMove?.model ? { continuedModel: currentMove.model } : {}),
        ...(moving ? { pendingWorkspaceMove: { targetSessionId: moving.targetSessionId, expectedSegmentId: moving.expectedSegmentId, projectId: moving.projectId } } : {}),
        ...(pending ? { pendingHandoff: { targetSessionId: pending.targetSessionId, configId: pending.configId, model: pending.model, context: pending.context } } : {}),
        projectId: meta.project?.kind === 'local' ? meta.project.localProjectId : undefined, latestGoal: resolveLatestSessionGoalFromHistory(turns) },
        turns, revision, count: currentCount + (forkHistory?.count ?? 0) + segments.reduce((count, entry) => count + (entry.sourceCount ?? 0), 0),
        cursor: next ? Buffer.from(JSON.stringify(next)).toString('base64url') : null };
    },
    async handoff(raw: unknown, nextInput?: z.infer<typeof inputSchema>): Promise<{ sessionId: string; configId: string }> {
      if (!nextInput) return explicitHandoff(raw);
      const input = { ...nextInput, targetSessionId: randomUUID() };
      const root = rootFor(input.sessionId);
      if (pendingHandoff(root)) throw new Error('此对话有待继续的交接，请先处理交接');
      const target = providerConfig(input.configId);
      const segments = storedSegments(root);
      await assertDispatchGateway(target, input.model);
      const source = await owned(currentId(root));
      if (source.agentConfigId === target.id) throw new Error('请选择不同的 Agent 配置；同 Agent 的模型可直接切换');
      const history = await idleHistory(source);
      const lastTurnId = z.array(z.object({ id: z.string() })).parse(history.pageTurns ?? []).at(-1)?.id;
      if (await repo.getDocMeta(getSessionRoomId(input.targetSessionId as SessionId))) throw new Error('目标会话已存在，请刷新后核对');
      if (resolveLatestSessionGoalFromHistory(historyTurnSchema.array().parse(history.pageTurns ?? []))?.status === 'active') {
        throw new Error('请先暂停当前持续目标，再由其他 Agent 继续');
      }
      const snapshot = await captureSharedSources(root, source, lastTurnId);
      await writeConversationFile(contextPath(input.targetSessionId), snapshot);
      await releaseSession(source.id);
      await createContinuationTarget(input.targetSessionId, source, target);
      await saveSegments(root, segments, [...segments, { sessionId: input.targetSessionId,
        sourceLastTurnId: lastTurnId, sourceCount: history.historyCount ?? 0, contextTurnId: input.turnId, contextFormat: 'sourced-v1',
        contextSha256: createHash('sha256').update(snapshot).digest('hex') }]);
      await client.send({ ...nextInput, sessionId: root });
      return { sessionId: root, configId: target.id };
    },
    async respondPermission(raw: unknown) {
      const input = permissionSchema.parse(raw);
      const meta = await owned(currentId(input.sessionId));
      // Roost owns this session's history, so the outcome is written by the
      // engine's history backend, not into the Loro control document.
      const result = await rpc({ type: 'session/history-write', machineId, workspaceId, sessionId: meta.id,
        operation: 'respond_permission',
        payload: { requestId: input.requestId, outcome: { outcome: 'selected', optionId: input.optionId } } });
      if (result.type !== 'session/history-write_response') throw new Error('无效的权限响应');
      if (result.result === false) throw new Error('权限请求已失效或已作答，请刷新会话核对');
      return { applied: true };
    },
    async cancel(raw: unknown) {
      const { sessionId } = idSchema.parse(raw);
      const meta = await owned(currentId(sessionId));
      const readTurns = async () => {
        const history = await rpc({ type: 'session/history-read', machineId, workspaceId, sessionId: meta.id, query: { kind: 'readLatestPage', limit: 6 } });
        if (history.type !== 'session/history-read_response') throw new Error('无法读取当前回合');
        return z.array(z.object({ id: z.string(), role: z.string(), status: z.string().optional(), finished: z.boolean().optional(), items: z.unknown().optional() }).passthrough()).parse(history.pageTurns ?? []);
      };
      // Dispatch creates the assistant turn, but the input can be accepted a beat
      // before it exists. Wait briefly while the input is still running instead of
      // reporting "nothing to stop" for a turn that is about to start.
      const deadline = Date.now() + 2000;
      for (;;) {
        const turns = await readTurns();
        const assistant = [...turns].reverse().find((turn) => turn.role === 'assistant' && !turn.finished);
        if (assistant) return rpc({ type: 'session/cancel', sessionId: meta.id, machineId, workspaceId, turnId: assistant.id, cancelId: randomUUID() });
        const user = [...turns].reverse().find((turn) => turn.role === 'user');
        const stillRunning = user?.status === 'processing' || user?.status === 'pending' || user?.status === 'seen';
        if (!stillRunning && resolveLatestSessionGoalFromHistory(turns)?.status === 'active') return client.goal({ sessionId, action: 'pause' });
        if (!stillRunning) throw new Error('这一轮已经结束，没有可停止的生成回合');
        if (Date.now() >= deadline) throw new Error('这一轮仍未开始生成，请稍后再试');
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    },
    async registerAgent(raw: unknown) {
      const input = registerAgentSchema.parse(raw);
      if (!isolationSupported(input.agentType)) throw new Error(isolationUnavailable);
      if (input.cliType !== 'custom') {
        const entry = input.cliType === 'builtin' ? BUILTIN_AGENTS.find((agent) => agent.agentType === input.agentType)
          : REGISTRY_ACP_AGENTS.find((agent) => agent.id === input.agentType);
        input.name = entry && ('displayName' in entry ? entry.displayName : entry.name) || input.name;
        if (input.runtimeOverrides?.codexPath) input.name = `${input.name} · ${path.basename(path.dirname(input.runtimeOverrides.codexPath))}`.slice(0, 100);
        const row = (await client.agentDirectory()).find((agent) => agent.cliType === input.cliType && agent.id === input.agentType);
        if (row && !row.supported) throw new Error(row.unavailableReason);
      }
      const existing = Object.values(configs()).find((config) => config.cliType === input.cliType && config.agentType === input.agentType
        && !config.magpieGatewayUrl && config.customAcp?.command === input.customAcp?.command
        && JSON.stringify(config.customAcp?.args ?? []) === JSON.stringify(input.customAcp?.args ?? [])
        && isDeepStrictEqual(config.runtimeOverrides ?? {}, input.runtimeOverrides ?? {})
        && Object.keys(config.env ?? {}).length === Object.keys(input.env).length
        && Object.entries(input.env).every(([key, value]) => config.env?.[key] === value));
      if (existing) return { id: existing.id, name: existing.name, reused: true };
      const id = randomUUID() as AgentConfigId;
      await upsertMachineAgentConfig(repo, workspaceId, { id, machineId, ...input, description: undefined } satisfies AgentConfigMeta,
        { reason: 'desktop-agent-connect' });
      await repo.flush();
      await machineRoom.waitUntilSynced();
      return { id, name: input.name, reused: false };
    },
    /**
     * Import a local Magpie gateway as ordinary providers. Each requested agent
     * type gets its own row; the engine prepares that agent's Magpie runtime
     * (catalog, env, public token) from `magpieGatewayUrl` at launch time.
     */
    async addMagpieProvider(raw: unknown) {
      const input = magpieSchema.parse(raw ?? {});
      const gateway = normalizeMagpieGateway(input.gateway ?? 'http://127.0.0.1:3425');
      const bindings = await readDesktopMagpieBindings(gateway);
      const agents = input.agents ?? (['codex', 'deepseek'] as const).filter((agent) => bindings[agent]?.configured);
      if (!agents.length) throw new Error('Magpie 尚未配置可同步的 Agent');
      const providers = [];
      for (const agentType of agents) {
        const models = (await magpieCatalog(gateway, agentType, true)).models;
        const existing = Object.values(configs()).find((config) =>
          config.cliType === 'builtin' && config.agentType === agentType && config.magpieGatewayUrl === gateway);
        if (existing) {
          providers.push({ id: existing.id, agentType, name: existing.name, models: models.length, reused: true });
          continue;
        }
        const id = randomUUID() as AgentConfigId;
        const name = magpieNames[agentType];
        await upsertMachineAgentConfig(repo, workspaceId, {
          id, machineId, name, description: undefined,
          cliType: 'builtin', agentType, env: {}, magpieGatewayUrl: gateway,
        } satisfies AgentConfigMeta, { reason: 'magpie-import' });
        providers.push({ id, agentType, name, models: models.length, reused: false });
      }
      await repo.flush();
      await machineRoom.waitUntilSynced();
      return { gateway, models: providers.reduce((sum, provider) => sum + provider.models, 0), providers };
    },
    async canSleep() {
      const deadline = Date.now() + 4000;
      const budget = () => { const left = deadline - Date.now(); if (left <= 0) throw new Error('空闲检查超时'); return Math.min(left, 1500); };
      const sessionRows = async () => (await repo.listDoc()).filter((row) => !row.deleted && isSessionDocRoomId(row.docId))
        .map((row) => row.meta as SessionMeta).filter((meta) => meta.machineId === machineId);
      try {
        const sessions = await sessionRows(), signature = JSON.stringify(sessions);
        // shortcut: large or legacy histories stay warm until an indexed goal/activity read is available.
        if (sessions.length > 80 || sessions.some((meta) => meta.userId !== options.userId || meta.historyBackend !== 'roost' || meta.status?.type !== 'idle' || hasPendingUserTurnActivation(meta))) return { idle: false, reason: '会话仍有工作或状态尚未确认' };
        const machine = (await repo.getDocMeta(getMachineRoomId(machineId)))?.meta as MachineMeta | undefined;
        if (!machineSupportsSchedulesProtocol(machine)) return { idle: false, reason: '无法确认后台任务状态' };
        const scheduled = ScheduleControlResponseSchema.parse(await localRequest(options.controlSocketPath,
          { machineId, workspaceId, command: { action: 'list', limit: 1, offset: 0 } }, budget(), '/schedule-control'));
        if (!scheduled.ok) return { idle: false, reason: '无法确认后台任务状态' };
        const registry = z.object({ schedules: z.array(ScheduleRegistryRowSchema) }).parse(scheduled.result);
        if (registry.schedules.length) return { idle: false, reason: '已配置定时任务，保留后台引擎' };
        for (const meta of sessions) {
          await idleHistory(meta, budget(), true);
          const count = await rpc({ type: 'session/history-read', machineId, workspaceId, sessionId: meta.id, query: { kind: 'count' } }, budget());
          if (count.type !== 'session/history-read_response' || !z.number().int().min(0).max(128).safeParse(count.result).success) return { idle: false, reason: '历史较长，暂时保留引擎以保护目标状态' };
          const history = await rpc({ type: 'session/history-read', machineId, workspaceId, sessionId: meta.id, query: { kind: 'readAll' } }, budget());
          if (history.type !== 'session/history-read_response') return { idle: false, reason: '无法确认目标状态' };
          const turns = z.array(z.object({ role: z.string(), items: z.unknown().optional() }).passthrough()).max(128).parse(history.result);
          let latestUser = turns.length - 1;
          while (latestUser >= 0 && turns[latestUser]?.role !== 'user') latestUser--;
          for (const turn of turns.slice(Math.max(0, latestUser))) {
            const items = z.array(z.object({ permissionRequest: z.object({ outcome: z.unknown().optional() }).nullable().optional() }).passthrough()).parse(turn.items ?? []);
            if (items.some((item) => item.permissionRequest && item.permissionRequest.outcome === undefined)) return { idle: false, reason: '仍有待处理的权限请求' };
          }
          const goal = resolveLatestSessionGoalFromHistory(turns) ?? (meta as SessionMeta & SessionLegacyMetaFields).latestGoal;
          if (goal?.status === 'active') return { idle: false, reason: '仍有持续执行的目标' };
          budget();
        }
        if (signature !== JSON.stringify(await sessionRows())) return { idle: false, reason: '检查期间会话发生变化' };
        return { idle: true };
      } catch { return { idle: false, reason: '无法确认全部工作已结束，暂不回收' }; }
    },
    async close() {
      clearInterval(ping);
      await repo.flush();
      machineRoom.unsubscribe(); metaRoom.unsubscribe();
      try { await repo.destroy(); } finally { socket.destroy(); }
    },
  };
  return client;
}
