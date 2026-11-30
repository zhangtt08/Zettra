import { describe, expect, it, vi } from 'vitest';
import type {
  MessageQueueItem,
  SessionHistoryInput,
  SessionId,
  SessionForkOperation,
  SessionQueuePromotionRecord,
} from '@lody/shared';
import { LoroDoc } from 'loro-crdt';
import { LoroRepo } from 'loro-repo';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { getSessionRoomId, getPendingUserTurnActivationId, resolveSessionAcpTargetId, resolveLatestSessionGoalFromHistory, type ACPSessionId } from '@lody/shared';
import { createRoostNodeSessionBackendFactory } from './roost-node-session';
import { findNextDispatchableUserTurn } from './session-dispatch-logic';
import { subscribeSessionChanges } from '@/lib/loro/doc';
import { SessionDocument, type RestoredSessionSnapshot } from '@/lib/loro/doc';
import { restoredExecutionReview } from '@/lib/loro/restored-execution-review';
import {
  createSessionBackend,
  registerSessionBackendFactory,
  SessionBackendUnavailableError,
  resolveSessionBackendKind,
  type SessionBackend,
} from './session-backend';
import {
  defineSessionBackendContract,
  type QueuePromotionFailurePoint,
} from '../../tests/session-backend-contract';

const queueItem = {
  $cid: 'queue-cid-1',
  task: 'hello',
  userId: 'user-1',
  userTurnId: 'turn-1',
  operationId: 'queue:turn-1',
  timestamp: '2026-09-30T00:00:00.000Z',
  acpSessionConfig: {},
} as unknown as MessageQueueItem;

const userEntry: SessionHistoryInput = {
  id: 'turn-1',
  role: 'user',
  timestamp: queueItem.timestamp,
  userId: 'user-1',
  status: 'pending',
  items: [{ type: 'text', text: 'hello' }],
};

describe.each(['loro', 'roost'] as const)('offline restored %s execution', kind => {
  const fixture = async (autoRead = false) => {
    const repo = await LoroRepo.create({});
    const sessionId = randomUUID() as SessionId;
    const temporary = await mkdtemp(path.join(tmpdir(), 'studio-restore-session-'));
    const factory = kind === 'roost' ? createRoostNodeSessionBackendFactory({ dbPath: path.join(temporary, 'history.sqlite3'), seed: new Uint8Array(32).fill(9) }) : undefined;
    await repo.upsertDocMeta(getSessionRoomId(sessionId), { id: sessionId, historyBackend: kind, machineId: 'machine', userId: 'owner', status: { type: 'running' }, acpSessionId: 'native-before-restore', latestUserMsgId: 'pending', processingUserMsgId: 'pending' });
    const doc = new SessionDocument(repo, sessionId, async () => undefined, undefined, factory);
    await doc.initOffline(undefined, { historyBackend: kind, skipAutoRead: !autoRead });
    const backend = await createSessionBackend(doc);
    await backend.appendHistoryTurn({ id: 'completed-user', role: 'user', timestamp: userEntry.timestamp, status: 'handled', read: true, items: [{ type: 'text', text: 'Preserve this completed input' }], fileDiff: [] });
    await backend.appendHistoryTurn({ id: 'completed-assistant', role: 'assistant', timestamp: userEntry.timestamp, userTurnId: 'completed-user', finished: true, endedAt: 1, items: [{ type: 'text', text: 'Preserve this completed answer' }], fileDiff: [] });
    await backend.appendHistoryTurn({ ...userEntry, id: 'pending', status: 'pending', inputConfig: { prompt: '冻结输入📚\n'.repeat(128), modelId: 'synthetic-frozen-model' }, items: [...userEntry.items ?? [], { type: 'image', imageId: 'synthetic-image', fileName: '待核对图片.png', mimeType: 'image/png', sizeBytes: 4, storageSessionId: sessionId }], fileDiff: [] });
    await backend.appendHistoryTurn({ id: 'unfinished', role: 'assistant', userTurnId: 'pending', timestamp: userEntry.timestamp, items: [{ type: 'goal', threadId: 'native-goal', objective: 'Synthetic unfinished objective', status: 'active' }], fileDiff: [] });
    await backend.applyHistoryAction({ kind: 'permission-request', requestId: 'restore-permission', request: { toolCall: { toolCallId: 'restore-tool', title: 'Synthetic read', kind: 'read' }, options: [{ optionId: 'deny', kind: 'reject_once', name: 'No' }] } });
    await doc.pushMessageQueue({ ...queueItem, userTurnId: 'queued-restore-input', task: 'Preserve this queued input' });
    await doc.applyAcpRuntimeConfigPatch('pending', { acpSessionId: 'native-before-restore' as ACPSessionId, modelId: 'synthetic-model' });
    return { repo, doc, backend, close: async () => { await doc.destroy({ preserveStatus: true }); await repo.destroy(); } };
  };

  it('retires execution after preserving input receipts without changing completed history', async () => {
    const f = await fixture();
    try {
      const before = await f.backend.readHistory();
      const pending = await f.backend.readTurn('pending');
      if (pending.state !== 'ready') throw new Error('Missing authoritative pending input');
      let preserved: RestoredSessionSnapshot | undefined;
      const result = await f.doc.retireRestoredExecution(randomUUID(), 1800000000000, async snapshot => { preserved = snapshot; });
      expect(preserved).toHaveProperty('pendingInputs', [pending.turn]);
      expect(preserved?.pendingInputs[0]?.inputConfig).toMatchObject({ prompt: '冻结输入📚\n'.repeat(128), modelId: 'synthetic-frozen-model' });
      expect(preserved).toMatchObject({ metadata: { acpSessionId: 'native-before-restore' }, control: { acpRuntimeConfig: { acpSessionId: 'native-before-restore' } }, queued: [{ task: 'Preserve this queued input', userTurnId: 'queued-restore-input' }], goal: { status: 'active', objective: 'Synthetic unfinished objective' }, goalTurnId: 'unfinished', pendingUserIds: ['pending'], unfinishedAssistantIds: ['unfinished'] });
      expect(result).toEqual({ users: 1, assistants: 1, permissions: 1, queued: 1, goals: 1 });
      if (!preserved?.goal) throw new Error('Missing restored review fixture');
      const original = structuredClone(preserved), review = restoredExecutionReview(preserved);
      expect(review).toMatchObject({ automaticReplayAllowed: false, pendingInputs: [{ inputId: 'pending', delivery: 'unknown', continuation: 'explicit-new-input' }], queuedInputs: [{ inputId: 'queued-restore-input', ownerMatches: false }], goal: { sourceThreadId: 'native-goal', nativeResumeAllowed: false, continuation: 'explicit-new-goal', budget: { kind: 'unspecified' } } });
      expect(JSON.stringify(review)).not.toMatch(/Synthetic unfinished objective|Preserve this queued input|native-before-restore|冻结输入|synthetic-image|synthetic-frozen-model/);
      for (const [budget, used, expected] of [[100, 30, { kind: 'finite', remaining: 70 }], [100, 120, { kind: 'finite', remaining: 0 }], [0, 0, { kind: 'finite', remaining: 0 }], [100, undefined, { kind: 'finite', remaining: null }], [null, 30, { kind: 'unlimited' }], [undefined, 30, { kind: 'unspecified' }], [-1, 0, { kind: 'invalid' }], [100, -1, { kind: 'invalid' }]] as const) {
        const planned = restoredExecutionReview({ ...preserved, goal: { ...preserved.goal, tokenBudget: budget, tokensUsed: used } });
        expect(planned.goal).toMatchObject({ budget: expected, nativeResumeAllowed: false });
        if (typeof budget === 'number') expect(planned.goal).toMatchObject({ budget: { transfer: 'unsupported' } });
      }
      expect(restoredExecutionReview({ ...preserved, goal: { ...preserved.goal, tokenBudget: Number.NaN } }).goal).toMatchObject({ state: 'unreadable', continuation: 'requires-review' });
      for (const status of ['complete', 'cleared'] as const) expect(restoredExecutionReview({ ...preserved, goal: { ...preserved.goal, status } }).goal).toMatchObject({ continuation: 'history-only' });
      expect(restoredExecutionReview({ ...preserved, goal: undefined }).goal).toBeNull();
      expect(() => restoredExecutionReview({ ...preserved, metadata: { ...preserved.metadata, id: randomUUID() as SessionId } })).toThrow('ownership');
      expect(preserved).toEqual(original);
      const after = await f.backend.readHistory();
      expect(after.filter(turn => turn.id.startsWith('completed-'))).toEqual(before.filter(turn => turn.id.startsWith('completed-')));
      expect(after.find(turn => turn.id === 'pending')?.status).toBe('canceled');
      expect(after.find(turn => turn.id === 'unfinished')?.finished).toBe(true);
      expect(resolveLatestSessionGoalFromHistory(after)?.status).toBe('paused');
      expect(await f.backend.getMessageQueue()).toEqual([]);
      const meta = await f.doc.getMetaState();
      if (!meta) throw new Error('Restored session metadata disappeared');
      expect(getPendingUserTurnActivationId(meta)).toBeUndefined();
      expect(resolveSessionAcpTargetId(meta)).toBeUndefined();
      expect(meta?.status.type).toBe('idle');
      expect((await f.doc.getDocState())?.acpRuntimeConfig).toEqual({});
      expect(findNextDispatchableUserTurn(await f.backend.readDispatchHistory([]), meta)).toBeFalsy();
      const tools = after.find(turn => turn.id === 'unfinished')?.items?.filter(item => item.type === 'tool_call');
      expect(tools).toMatchObject([{ permissionRequest: { outcome: { outcome: 'cancelled' } } }]);
      await f.doc.destroy({ preserveStatus: true });
      await f.doc.initOffline(undefined, { historyBackend: kind, skipAutoRead: true });
      const reopened = await createSessionBackend(f.doc);
      expect((await f.doc.getDocState())?.acpRuntimeConfig).toEqual({});
      expect(resolveSessionAcpTargetId(await f.doc.getMetaState())).toBeUndefined();
      expect((await reopened.readHistory()).find(turn => turn.id === 'pending')?.status).toBe('canceled');
      expect(resolveLatestSessionGoalFromHistory(await reopened.readHistory())?.status).toBe('paused');
    } finally { await f.close(); }
  });

  it.each(['prepared', 'pending', 'pending_apply', 'seen', 'processing', undefined] as const)('preserves the authoritative input before retiring status %s', async status => {
    const f = await fixture();
    try {
      await f.backend.appendHistoryTurn({ ...userEntry, id: 'state-input', status, read: false, inputConfig: { prompt: '原始冻结载荷\n', modelId: 'frozen-model' }, fileDiff: [] });
      const before = await f.backend.readTurn('state-input');
      if (before.state !== 'ready') throw new Error('Missing pending-state input');
      let saved: RestoredSessionSnapshot | undefined;
      await f.doc.retireRestoredExecution(randomUUID(), 1800000000000, async snapshot => { saved = snapshot; });
      expect(saved?.pendingInputs.map(turn => turn.id)).toEqual(saved?.pendingUserIds);
      expect(saved?.pendingInputs.find(turn => turn.id === 'state-input')).toEqual(before.turn);
      expect((await f.backend.readTurn('state-input'))).toMatchObject({ state: 'ready', turn: { status: 'canceled' } });
    } finally { await f.close(); }
  });

  it.each([false, true])('retires an unmarked published fork while retaining its provenance (committed=%s)', async committed => {
    const f = await fixture();
    try {
      const operation: SessionForkOperation = { id: `session-fork:${f.doc.sessionId}`, sourceSessionId: randomUUID() as SessionId, sourceTurnId: 'completed-assistant', requestedByUserId: 'owner', targetContext: 'new-worktree', capturedHeadSha: 'a'.repeat(40), sourceWasDirty: false, state: 'preparing', phase: 'committing', createdAt: userEntry.timestamp, updatedAt: userEntry.timestamp };
      f.doc.setForkOperation(operation);
      if (committed) await f.backend.appendHistoryTurn({ id: `session-fork-origin:${f.doc.sessionId}`, role: 'system', timestamp: userEntry.timestamp, items: [{ type: 'system_notice', name: 'session_fork_origin', meta: { sourceSessionId: operation.sourceSessionId, sourceTurnId: operation.sourceTurnId, sourceTitle: 'Synthetic source' } }], fileDiff: [] });
      const completed = (await f.backend.readHistory()).filter(turn => turn.id.startsWith('completed-') || turn.id.startsWith('session-fork-origin:'));
      let saved: unknown;
      await f.doc.retireRestoredExecution(randomUUID(), 1800000000000, async snapshot => { saved = snapshot; });
      expect(saved).toMatchObject({ control: { forkOperation: operation } });
      await f.doc.destroy({ preserveStatus: true });
      await f.doc.initOffline(undefined, { historyBackend: kind, skipAutoRead: true });
      if (committed) expect(f.doc.getForkOperation()).toBeUndefined();
      else expect(f.doc.getForkOperation()).toEqual({ ...operation, state: 'failed', updatedAt: new Date(1800000000000).toISOString(), error: { code: 'INTERNAL_ERROR', message: 'The old fork controller was retired during profile restoration. Its history and files were preserved without cleanup.' } });
      const reopened = await createSessionBackend(f.doc);
      expect((await reopened.readHistory()).filter(turn => turn.id.startsWith('completed-') || turn.id.startsWith('session-fork-origin:'))).toEqual(completed);
    } finally { await f.close(); }
  });

  it('keeps old execution and queue intact when durable preservation fails', async () => {
    const f = await fixture();
    try {
      const history = await f.backend.readHistory(), queue = await f.backend.getMessageQueue(), metadata = await f.doc.getMetaState();
      await expect(f.doc.retireRestoredExecution(randomUUID(), 1800000000000, async () => { throw new Error('synthetic disk full'); })).rejects.toThrow('synthetic disk full');
      expect(await f.backend.readHistory()).toEqual(history);
      expect(await f.backend.getMessageQueue()).toEqual(queue);
      expect(await f.doc.getMetaState()).toEqual(metadata);
    } finally { await f.close(); }
  });

  it('refuses a session with a live auto-read owner', async () => {
    const f = await fixture(true);
    try {
      await expect(f.doc.retireRestoredExecution(randomUUID(), 1800000000000, async () => undefined)).rejects.toThrow('isolated offline');
      expect(resolveSessionAcpTargetId(await f.doc.getMetaState())).toBe('native-before-restore');
      expect(await f.backend.getMessageQueue()).toHaveLength(1);
    } finally { await f.close(); }
  });
});

const otherQueueItem = {
  ...queueItem,
  $cid: 'queue-cid-2',
  userTurnId: 'turn-2',
  operationId: 'queue:turn-2',
} as MessageQueueItem;

const createBackendHarness = (options: { failOnceAt?: QueuePromotionFailurePoint } = {}) => {
  const receipts: string[] = [];
  let historyRows: SessionHistoryInput[] = [];
  let queueRows: MessageQueueItem[] = [queueItem];
  let activation: string | undefined;
  const promotionRecords = new Map<string, SessionQueuePromotionRecord>();
  let failureConsumed = false;
  const failOnce = (point: QueuePromotionFailurePoint) => {
    if (options.failOnceAt !== point || failureConsumed) return;
    failureConsumed = true;
    throw new Error(`injected failure at ${point}`);
  };
  const sessionDoc = {
    sessionId: 'session-1' as SessionId,
    sessionData: {
      history: {
        readAll: () => {
          throw new Error('full history read is forbidden in this retry');
        },
        readTurn: vi.fn(async (turnId: string) => {
          const turn = [...historyRows].reverse().find((entry) => entry.id === turnId);
          return turn ? { state: 'ready' as const, turn } : { state: 'missing' as const };
        }),
        count: vi.fn(async () => historyRows.length),
        readDirectory: vi.fn(async () =>
          historyRows.map((turn, index) => ({
            turnId: turn.id,
            index,
            scalars: { role: turn.role },
          }))
        ),
      },
      commands: {
        appendTurn: vi.fn(async (entry: SessionHistoryInput) => {
          historyRows = [...historyRows, entry];
          failOnce('history_acceptance');
        }),
        applyHistoryAction: vi.fn(async () => ({ matched: true })),
        respondPermission: vi.fn(async () => true),
        replaceEditableTail: vi.fn(async () => ({ status: 'accepted' as const })),
      },
      snapshots: {
        capture: vi.fn(async () => ({ history: historyRows })),
        copyFrom: vi.fn(async (_snapshot: unknown, selection: readonly SessionHistoryInput[]) => {
          historyRows = [...selection];
        }),
      },
    },
    agentWrites: {
      openAssistantTurn: vi.fn(async () => undefined),
      applyAgentBatch: vi.fn(async () => undefined),
    },
    setPlan: vi.fn(async () => undefined),
    appendUserTurn: vi.fn(async (entry: SessionHistoryInput) => {
      historyRows = [...historyRows, entry];
    }),
    publishUserTurnActivation: vi.fn(async (turnId: string) => {
      activation = turnId;
      failOnce('activation_publication');
    }),
    getMessageQueue: vi.fn(async () => [...queueRows]),
    peekReadyMessageQueue: vi.fn(async () => queueRows[0] ?? null),
    removeMessageQueueItem: vi.fn(async (cid: string) => {
      queueRows = queueRows.filter((item) => item.$cid !== cid);
      failOnce('queue_consumption');
    }),
    getMetaState: vi.fn(async () => undefined),
    getQueuePromotionRecord: vi.fn(async (operationId: string) =>
      promotionRecords.get(operationId)
    ),
    setQueuePromotionRecord: vi.fn(
      async (_operationId: string, record: SessionQueuePromotionRecord | undefined) => {
        if (!record) {
          promotionRecords.delete(_operationId);
          return;
        }
        promotionRecords.set(_operationId, record);
        receipts.push(record.state);
        if (record.state === 'prepared') failOnce('prepared_receipt');
        if (record.state === 'history_accepted') failOnce('history_receipt');
        if (record.state === 'activation_published') failOnce('activation_receipt');
        if (record.state === 'queue_consumed') failOnce('consumed_receipt');
      }
    ),
    getSteerTurnStatuses: vi.fn(async () => undefined),
    replaceSteerTurnStatuses: vi.fn(async () => undefined),
  } as unknown as SessionDocument;
  return {
    sessionDoc,
    receipts,
    getHistoryRows: () => [...historyRows],
    getQueueRows: () => [...queueRows],
    getActivation: () => activation,
    getPromotionRecord: (operationId: string) => promotionRecords.get(operationId),
    setQueueRows: (rows: MessageQueueItem[]) => {
      queueRows = [...rows];
    },
  };
};

const createRealLoroBackendFixture = async (
  options: { failOnceAt?: QueuePromotionFailurePoint } = {}
) => {
  const repo = await LoroRepo.create({});
  const sessionDoc = new SessionDocument(
    repo,
    'loro-backend-contract' as SessionId,
    async () => undefined
  );
  await sessionDoc.initOffline(undefined, { historyBackend: 'loro' });
  const backend = await createSessionBackend(sessionDoc, { historyBackend: 'loro' });
  await sessionDoc.pushMessageQueue(queueItem);
  await sessionDoc.pushMessageQueue(otherQueueItem);

  let failureConsumed = false;
  const failOnce = (point: QueuePromotionFailurePoint) => {
    if (options.failOnceAt !== point || failureConsumed) return;
    failureConsumed = true;
    throw new Error(`injected failure at ${point}`);
  };

  const receiptFailureState: Partial<
    Record<QueuePromotionFailurePoint, SessionQueuePromotionRecord['state']>
  > = {
    prepared_receipt: 'prepared',
    history_receipt: 'history_accepted',
    activation_receipt: 'activation_published',
    consumed_receipt: 'queue_consumed',
  };
  const receiptFailurePoint = options.failOnceAt;
  if (receiptFailurePoint && receiptFailureState[receiptFailurePoint]) {
    const targetState = receiptFailureState[receiptFailurePoint];
    const original = sessionDoc.setQueuePromotionRecord.bind(sessionDoc);
    vi.spyOn(sessionDoc, 'setQueuePromotionRecord').mockImplementation(async (id, record) => {
      await original(id, record);
      if (record?.state === targetState) failOnce(receiptFailurePoint);
    });
  }

  if (options.failOnceAt === 'history_acceptance') {
    const commands = sessionDoc.sessionData.commands;
    const original = commands.appendTurn.bind(commands);
    vi.spyOn(commands, 'appendTurn').mockImplementation(async (entry) => {
      await original(entry);
      failOnce('history_acceptance');
    });
  }

  if (options.failOnceAt === 'activation_publication') {
    const original = sessionDoc.publishUserTurnActivation.bind(sessionDoc);
    vi.spyOn(sessionDoc, 'publishUserTurnActivation').mockImplementation(async (turnId) => {
      await original(turnId);
      failOnce('activation_publication');
    });
  }

  if (options.failOnceAt === 'queue_consumption') {
    const original = sessionDoc.removeMessageQueueItem.bind(sessionDoc);
    vi.spyOn(sessionDoc, 'removeMessageQueueItem').mockImplementation(async (cid) => {
      await original(cid);
      failOnce('queue_consumption');
    });
  }

  return {
    backend,
    queueItem,
    entry: userEntry,
    readCopies: async (turnId: string) =>
      (await backend.readHistory()).filter((row) => row.id === turnId),
    readQueueCids: async () => (await backend.getMessageQueue()).map((item) => item.$cid),
    readActivation: async () => (await backend.getMetaState())?.latestUserMsgId,
    readPromotionRecord: (operationId: string) => backend.getQueuePromotionRecord(operationId),
    dispose: async () => {
      await sessionDoc.destroy({ preserveStatus: true });
      await repo.destroy();
    },
  };
};

defineSessionBackendContract('Loro', async (options) => {
  const harness = createBackendHarness(options);
  harness.setQueueRows([queueItem, otherQueueItem]);
  const backend = await createSessionBackend(harness.sessionDoc);
  return {
    backend,
    queueItem,
    entry: userEntry,
    readCopies: async (turnId) => harness.getHistoryRows().filter((entry) => entry.id === turnId),
    readQueueCids: async () => harness.getQueueRows().map((item) => item.$cid),
    readActivation: async () => harness.getActivation(),
    readPromotionRecord: async (operationId) => harness.getPromotionRecord(operationId),
  };
});

defineSessionBackendContract('Loro with real CRDT history', createRealLoroBackendFixture);

describe('session backend selection', () => {
  it('routes document subscriptions through the bound backend history port', () => {
    const listener = vi.fn();
    const unsubscribeControl = vi.fn();
    const unsubscribeHistory = vi.fn();
    const backend = {
      subscribeHistory: vi.fn(() => unsubscribeHistory),
    } as unknown as Pick<SessionBackend, 'subscribeHistory'>;
    const sessionDoc = {
      backend,
      subscribeAll: vi.fn(),
      subscribeControl: vi.fn(() => unsubscribeControl),
      getSessionBackend() {
        return this.backend;
      },
    } as unknown as SessionDocument;

    const unsubscribe = subscribeSessionChanges(sessionDoc, listener);

    expect(sessionDoc.subscribeAll).not.toHaveBeenCalled();
    expect(sessionDoc.subscribeControl).toHaveBeenCalledWith(listener);
    expect(backend.subscribeHistory).toHaveBeenCalledWith(listener);
    unsubscribe();
    expect(unsubscribeControl).toHaveBeenCalledOnce();
    expect(unsubscribeHistory).toHaveBeenCalledOnce();
  });

  it('defaults legacy metadata to Loro and keeps one backend per opened document', async () => {
    const { sessionDoc } = createBackendHarness();
    const first = await createSessionBackend(sessionDoc);

    expect(resolveSessionBackendKind(undefined)).toBe('loro');
    expect(await createSessionBackend(sessionDoc, { historyBackend: 'loro' })).toBe(first);
    await expect(createSessionBackend(sessionDoc, { historyBackend: 'roost' })).rejects.toThrow(
      /backend changed/
    );
  });

  it('fails closed when a Roost document has no registered adapter', async () => {
    const { sessionDoc } = createBackendHarness();
    await expect(
      createSessionBackend(sessionDoc, { historyBackend: 'roost' })
    ).rejects.toBeInstanceOf(SessionBackendUnavailableError);
  });

  it('uses a registered async factory once per opened session', async () => {
    const { sessionDoc } = createBackendHarness();
    const backend = { kind: 'roost' } as unknown as SessionBackend;
    const factory = vi.fn(async () => backend);
    const unregister = registerSessionBackendFactory('roost', factory);
    try {
      const [first, second] = await Promise.all([
        createSessionBackend(sessionDoc, { historyBackend: 'roost' }),
        createSessionBackend(sessionDoc, { historyBackend: 'roost' }),
      ]);
      expect(first).toBe(backend);
      expect(second).toBe(backend);
      expect(factory).toHaveBeenCalledTimes(1);
    } finally {
      unregister();
    }
  });

  it('retries factory initialization after a failed open', async () => {
    const { sessionDoc } = createBackendHarness();
    const backend = { kind: 'roost' } as unknown as SessionBackend;
    const factory = vi
      .fn()
      .mockRejectedValueOnce(new Error('open failed'))
      .mockResolvedValue(backend);
    const unregister = registerSessionBackendFactory('roost', factory);
    try {
      await expect(createSessionBackend(sessionDoc, { historyBackend: 'roost' })).rejects.toThrow(
        'open failed'
      );
      await expect(createSessionBackend(sessionDoc, { historyBackend: 'roost' })).resolves.toBe(
        backend
      );
      expect(factory).toHaveBeenCalledTimes(2);
    } finally {
      unregister();
    }
  });

  it('binds an explicitly selected backend before an offline document can default to Loro', async () => {
    const sessionId = 'explicit-backend-session' as SessionId;
    const sessionDoc = new SessionDocument(
      {
        openPersistedDoc: vi.fn(async () => ({ doc: new LoroDoc() })),
        getDocMeta: vi.fn(async () => undefined),
        upsertDocMeta: vi.fn(async () => undefined),
        flush: vi.fn(async () => undefined),
      } as never,
      sessionId,
      vi.fn(async () => undefined),
      { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never
    );
    const backend = {
      kind: 'roost',
      initialize: vi.fn(async () => undefined),
    } as unknown as SessionBackend;
    const factory = vi.fn(() => backend);
    const unregister = registerSessionBackendFactory('roost', factory);
    try {
      await sessionDoc.initOffline(undefined, { historyBackend: 'roost' });
      expect(factory).toHaveBeenCalledWith(sessionDoc, { historyBackend: 'roost' });
      expect(sessionDoc.getSessionBackend()).toBe(backend);
    } finally {
      unregister();
      await sessionDoc.destroy({ preserveStatus: true });
    }
  });

  it('does not compose a Loro history surface for an explicitly selected Roost document', async () => {
    const sessionId = 'roost-without-loro-history' as SessionId;
    const sessionDoc = new SessionDocument(
      {
        openPersistedDoc: vi.fn(async () => ({ doc: new LoroDoc() })),
        getDocMeta: vi.fn(async () => undefined),
        upsertDocMeta: vi.fn(async () => undefined),
        flush: vi.fn(async () => undefined),
      } as never,
      sessionId,
      vi.fn(async () => undefined),
      { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never
    );
    const backend = {
      kind: 'roost',
      initialize: vi.fn(async () => undefined),
    } as unknown as SessionBackend;
    const unregister = registerSessionBackendFactory('roost', () => backend);
    try {
      await sessionDoc.initOffline(undefined, { historyBackend: 'roost' });
      expect(() => sessionDoc.sessionData).toThrow(/not initialized/);
      expect(sessionDoc.getSessionBackend()).toBe(backend);
    } finally {
      unregister();
      await sessionDoc.destroy({ preserveStatus: true });
    }
  });
});

describe('Loro queue promotion', () => {
  it('uses caller-provided history evidence instead of scanning the full conversation', async () => {
    const { sessionDoc, receipts } = createBackendHarness();
    const backend = await createSessionBackend(sessionDoc);

    const result = await backend.promoteQueuedTurn({
      item: queueItem,
      entry: userEntry,
      existingEntry: userEntry,
      operationId: 'queue:turn-1',
    });

    expect(result).toMatchObject({ status: 'already-applied', operationId: 'queue:turn-1' });
    expect(sessionDoc.sessionData.commands.appendTurn).not.toHaveBeenCalled();
    expect(sessionDoc.sessionData.history.readTurn).not.toHaveBeenCalled();
    expect(sessionDoc.removeMessageQueueItem).toHaveBeenCalledWith('queue-cid-1');
    expect(receipts).toEqual(['activation_published', 'queue_consumed']);
  });

  it('resumes after activation failure without appending the user turn twice', async () => {
    const { sessionDoc, receipts } = createBackendHarness();
    const publish = vi
      .spyOn(sessionDoc, 'publishUserTurnActivation')
      .mockRejectedValueOnce(new Error('activation unavailable'))
      .mockResolvedValue(undefined);
    const backend = await createSessionBackend(sessionDoc);

    await expect(
      backend.promoteQueuedTurn({
        item: queueItem,
        entry: userEntry,
        operationId: 'queue:turn-1',
      })
    ).rejects.toThrow('activation unavailable');

    await backend.promoteQueuedTurn({
      item: queueItem,
      entry: userEntry,
      existingEntry: userEntry,
      operationId: 'queue:turn-1',
    });

    expect(sessionDoc.sessionData.commands.appendTurn).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledTimes(2);
    expect(receipts).toEqual([
      'prepared',
      'history_accepted',
      'activation_published',
      'queue_consumed',
    ]);
  });

  it('keeps unrelated queue rows in place when consuming the promoted row', async () => {
    const { sessionDoc, setQueueRows } = createBackendHarness();
    setQueueRows([queueItem, otherQueueItem]);
    const backend = await createSessionBackend(sessionDoc);

    await backend.promoteQueuedTurn({
      item: queueItem,
      entry: userEntry,
      operationId: 'queue:turn-1',
    });

    await expect(backend.getMessageQueue()).resolves.toEqual([otherQueueItem]);
  });
});
