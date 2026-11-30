import { describe, expect, it, vi } from 'vitest';
import { Loro } from 'loro-crdt';
import { createSessionMirror, type SessionForkOperation, type SessionId } from '@lody/shared';
import type { LoroRepo, RepoDocHandle } from 'loro-repo';
import type { Logger } from '@/utils/logger';
import { SessionDocument } from './doc';
import type { RestoredForkTargetSnapshot } from './doc';
import { LoroRepo as DiskRepo } from 'loro-repo';
import { SqliteRepoStore } from 'loro-repo/storage/sqlite';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { getSessionRoomId } from '@lody/shared';
import { createSessionBackend } from '@/session/session-backend';
import { createRoostNodeSessionBackendFactory } from '@/session/roost-node-session';
import type { SessionForkOperationMarker } from '@/session/session-fork-operation-store';

const createDocument = () => {
  const doc = new SessionDocument({} as LoroRepo, 'fork-target' as SessionId, async () => {}, {
    debug: vi.fn(),
    trace: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  } as unknown as Logger);
  const loro = new Loro();
  doc.handle = { doc: loro } as RepoDocHandle;
  doc.mirror = createSessionMirror({
    doc: loro,
    initialState: {
      session: { id: doc.sessionId },
      history: [],
    },
  });
  return doc;
};

const operation = (phase: SessionForkOperation['phase']): SessionForkOperation => ({
  id: 'session-fork:fork-target',
  sourceSessionId: 'fork-source' as SessionId,
  sourceTurnId: 'assistant-turn-1',
  requestedByUserId: 'user-1',
  targetContext: 'new-worktree',
  capturedHeadSha: 'a'.repeat(40),
  sourceWasDirty: false,
  state: 'preparing',
  phase,
  createdAt: '2026-09-08T00:00:00.000Z',
  updatedAt: '2026-09-08T00:00:00.000Z',
});

describe.each(['loro', 'roost'] as const)('offline restored %s fork target', kind => {
  async function fixture(options: { published?: boolean; origin?: boolean; clearFlag?: boolean; failed?: boolean; autoRead?: boolean } = {}) {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'studio-restored-fork-target-'));
    const target = randomUUID() as SessionId, source = randomUUID() as SessionId;
    const sentinel = path.join(directory, 'preserved-worktree-file'); await writeFile(sentinel, 'SYNTHETIC_WORKTREE_KEEP');
    const marker: SessionForkOperationMarker = { version: 1, workspaceId: 'workspace', machineId: 'machine', targetSessionId: target, operationId: `session-fork:${target}`, title: 'Synthetic copied fork', createdAt: '2026-10-30T00:00:00.000Z', historyBackend: kind, branchName: 'retained-branch', cleanup: { project: { kind: 'local', localProjectId: 'synthetic-project' }, branch: 'source-branch', workdir: directory, requesterUserId: 'owner', agentConfigId: 'synthetic-agent', cliType: 'builtin', agentType: 'codex' } };
    const accepted: SessionForkOperation = { ...operation('preparing-worktree'), id: marker.operationId, sourceSessionId: source, requestedByUserId: 'owner', ...(options.failed ? { state: 'failed', error: { code: 'WORKTREE_CREATE_FAILED', message: 'Original durable failure' } } : {}) };
    const open = async () => {
      const store = new SqliteRepoStore({ path: path.join(directory, 'repo.sqlite3') });
      let repo: DiskRepo;
      try { repo = await DiskRepo.create({ storageAdapter: store.storage, metaDebounceCommitMs: 0 }); }
      catch (error) { store.close(); throw error; }
      const factory = kind === 'roost' ? createRoostNodeSessionBackendFactory({ dbPath: path.join(directory, 'history.sqlite3'), seed: new Uint8Array(32).fill(11) }) : undefined;
      const doc = new SessionDocument(repo, target, async () => { await repo.flush(); }, undefined, factory);
      await doc.initOffline({ session: { id: target } }, { historyBackend: kind, skipAutoRead: !options.autoRead });
      return { repo, doc };
    };
    let owned = await open();
    if (options.published) await owned.repo.upsertDocMeta(getSessionRoomId(target), { id: target, machineId: 'machine', userId: 'owner', historyBackend: kind, status: { type: 'idle' }, acpSessionId: 'original-native-id' });
    owned.doc.setForkOperation(accepted);
    const backend = await createSessionBackend(owned.doc, { historyBackend: kind });
    await backend.appendHistoryTurn({ id: 'completed-answer', role: 'assistant', timestamp: marker.createdAt, finished: true, endedAt: 1, items: [{ type: 'text', text: 'Preserve the original copied answer' }], fileDiff: [] });
    if (options.origin) await backend.appendHistoryTurn({ id: `session-fork-origin:${target}`, role: 'system', timestamp: marker.createdAt, finished: true, items: [{ type: 'system_notice', name: 'session_fork_origin', meta: { sourceSessionId: source, sourceTurnId: accepted.sourceTurnId, sourceTitle: 'Synthetic source' } }], fileDiff: [] });
    if (options.clearFlag) owned.doc.setForkOperation(undefined);
    await owned.repo.flush();
    return { get repo() { return owned.repo; }, get doc() { return owned.doc; }, marker, accepted, sentinel, backend,
      async reopen() { await owned.doc.destroy({ preserveStatus: true }); await owned.repo.destroy(); owned = await open(); },
      async close() { await owned.doc.destroy({ preserveStatus: true }); await owned.repo.destroy(); await rm(directory, { recursive: true, force: true }); },
    };
  }

  it.each(['preparing-worktree', 'running-setup', 'starting-agent', 'committing'] as const)('retires the hidden %s operation without publishing it or touching files/history', async phase => {
    const f = await fixture();
    try {
      f.doc.setForkOperation({ ...f.accepted, phase }); const before = await f.backend.readHistory();
      let saved: RestoredForkTargetSnapshot | undefined;
      expect(await f.doc.retireRestoredForkTarget(f.marker, 1800000000000, async snapshot => { saved = snapshot; })).toEqual({ sessionId: f.doc.sessionId, state: 'interrupted', hidden: true });
      expect(saved?.operation).toEqual({ ...f.accepted, phase }); expect(await f.backend.readHistory()).toEqual(before);
      await f.reopen(); expect(f.doc.getForkOperation()).toMatchObject({ state: 'failed', phase, error: { code: 'INTERNAL_ERROR' } });
      if (!saved) throw new Error('Missing fork target recovery snapshot'); await f.doc.verifyRestoredForkTarget(saved, 'interrupted');
      expect((await f.doc.getMetaState())?.id).toBeUndefined(); expect(await readFile(f.sentinel, 'utf8')).toBe('SYNTHETIC_WORKTREE_KEEP');
    } finally { await f.close(); }
  });

  it.each([false, true])('preserves a committed hidden fork and republishes idle metadata (flag cleared=%s)', async clearFlag => {
    const f = await fixture({ origin: true, clearFlag });
    try {
      const before = await f.backend.readHistory();
      let saved: RestoredForkTargetSnapshot | undefined;
      expect(await f.doc.retireRestoredForkTarget(f.marker, 1800000000000, async snapshot => { saved = snapshot; })).toMatchObject({ state: 'completed', hidden: false });
      await f.reopen(); expect(f.doc.getForkOperation()).toBeUndefined();
      if (!saved) throw new Error('Missing completed fork recovery snapshot'); await f.doc.verifyRestoredForkTarget(saved, 'completed');
      expect(await f.doc.getMetaState()).toMatchObject({ id: f.doc.sessionId, userId: 'owner', machineId: 'machine', status: { type: 'idle' }, historyBackend: kind, branchName: 'retained-branch' });
      expect((await f.doc.getMetaState())?.acpSessionId).toBeUndefined();
      expect(await (await createSessionBackend(f.doc, { historyBackend: kind })).readHistory()).toEqual(before);
      expect(await readFile(f.sentinel, 'utf8')).toBe('SYNTHETIC_WORKTREE_KEEP');
    } finally { await f.close(); }
  });

  it('preserves an explicit metadata backend when an older marker omits it', async () => {
    const f = await fixture({ origin: true });
    try {
      await f.repo.upsertDocMeta(getSessionRoomId(f.doc.sessionId), { historyBackend: kind });
      const { historyBackend: _backend, ...legacyMarker } = f.marker;
      expect(await f.doc.retireRestoredForkTarget(legacyMarker, 1800000000000, async () => {})).toMatchObject({ state: 'completed', hidden: false });
      await f.reopen();
      expect((await f.doc.getMetaState())?.historyBackend).toBe(kind);
      const backend = await createSessionBackend(f.doc, { historyBackend: kind });
      expect((await backend.readTurn(`session-fork-origin:${f.doc.sessionId}`)).state).toBe('ready');
    } finally { await f.close(); }
  });

  it('retains an existing failure receipt exactly', async () => {
    const f = await fixture({ failed: true });
    try { expect(await f.doc.retireRestoredForkTarget(f.marker, 1800000000000, async () => {})).toMatchObject({ state: 'failed', hidden: true }); await f.reopen(); expect(f.doc.getForkOperation()).toEqual(f.accepted); }
    finally { await f.close(); }
  });

  it('keeps target controls and metadata intact if durable preservation fails', async () => {
    const f = await fixture({ origin: true });
    try { const before = await f.doc.getMetaState(); await expect(f.doc.retireRestoredForkTarget(f.marker, 1800000000000, async () => { throw new Error('Synthetic fork record failure'); })).rejects.toThrow('record failure'); await f.reopen(); expect(f.doc.getForkOperation()).toEqual(f.accepted); expect(await f.doc.getMetaState()).toEqual(before); }
    finally { await f.close(); }
  });

  it('does not overwrite a newer target state changed during preservation', async () => {
    const f = await fixture();
    try { await expect(f.doc.retireRestoredForkTarget(f.marker, 1800000000000, async () => { f.doc.setForkOperation({ ...f.accepted, phase: 'starting-agent' }); })).rejects.toThrow('changed during restore preservation'); expect(f.doc.getForkOperation()).toMatchObject({ state: 'preparing', phase: 'starting-agent' }); }
    finally { await f.close(); }
  });

  it('rejects a live reader, foreign marker and conflicting operation without replacing its receipt', async () => {
    const f = await fixture({ autoRead: true });
    try { await expect(f.doc.retireRestoredForkTarget(f.marker, 1800000000000, async () => {})).rejects.toThrow('isolated offline'); }
    finally { await f.close(); }
    const isolated = await fixture({ published: true });
    try {
      await expect(isolated.doc.retireRestoredForkTarget({ ...isolated.marker, machineId: 'another-machine' }, 1800000000000, async () => {})).rejects.toThrow('owner');
      await expect(isolated.doc.retireRestoredForkTarget({ ...isolated.marker, operationId: 'another-operation' }, 1800000000000, async () => {})).rejects.toThrow('disagree');
      expect(isolated.doc.getForkOperation()).toEqual(isolated.accepted);
    } finally { await isolated.close(); }
  });
});

describe('SessionDocument fork operation', () => {
  it('clears the root map after commit and permits a later fork operation', () => {
    const doc = createDocument();

    doc.setForkOperation(operation('preparing-worktree'));
    doc.setForkOperation(operation('committing'));

    expect(() => doc.setForkOperation(undefined)).not.toThrow();
    expect(doc.getForkOperation()).toBeUndefined();
    expect(doc.handle?.doc.getMap('forkOperation').toJSON()).toEqual({});

    doc.setForkOperation(operation('preparing-worktree'));
    expect(doc.getForkOperation()).toEqual(operation('preparing-worktree'));
  });
});
