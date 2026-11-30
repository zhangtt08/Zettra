import { describe, it, expect } from 'vitest';
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  link,
  rename,
  symlink,
  open,
  realpath,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { readRestoredExecutionReview } from './restored-execution-reader';
import {
  decideRestoredExecution,
  reviewRestoredExecutionDecisions,
} from './restored-execution-decisions';

const digest = (raw: string | Uint8Array) => createHash('sha256').update(raw).digest('hex');
async function fixture() {
  const stage = await realpath(await mkdtemp(path.join(tmpdir(), 'agent-studio-archive-'))),
    data = path.join(stage, 'payload/data'),
    id = randomUUID(),
    sessionId = randomUUID(),
    records = path.join(data, 'desktop-restore-records', id);
  await mkdir(records, { recursive: true });
  const visible = '保留输入📚\n'.repeat(1500),
    frozen = 'FROZEN_INPUT\n' + visible + '\n';
  const record = {
    version: 1,
    restorationId: id,
    sessionId,
    metadata: {
      id: sessionId,
      userId: 'owner',
      machineId: 'machine',
      title: '原对话 <img src=x>',
      acpSessionId: 'DO_NOT_PROJECT_NATIVE',
    },
    control: { env: { API_KEY: 'DO_NOT_PROJECT_KEY' } },
    pendingUserIds: ['pending'],
    pendingInputs: [
      {
        id: 'pending',
        role: 'user',
        userId: 'owner',
        status: 'pending',
        items: [
          { type: 'text', text: visible },
          { type: 'image', sourcePath: 'DO_NOT_READ_ATTACHMENT' },
        ],
        inputConfig: { prompt: frozen, secret: 'DO_NOT_PROJECT_CONFIG' },
      },
    ],
    queued: [
      {
        $cid: 'queue-1',
        task: 'Retained queued task',
        userId: 'other-author',
        userTurnId: 'queued-input',
        operationId: 'queued-operation',
      },
    ],
    goal: {
      type: 'goal',
      objective: '原目标📚\n',
      status: 'active',
      threadId: 'DO_NOT_PROJECT_THREAD',
      tokenBudget: 100,
      tokensUsed: 30,
    },
  };
  const recordFile = path.join(records, sessionId + '.json'),
    indexFile = path.join(records, 'execution-review.json'),
    preparedFile = path.join(stage, 'sessions-prepared.json');
  const index = {
    version: 1,
    restorationId: id,
    executionAllowed: false,
    sessions: [
      {
        workspaceId: 'workspace',
        sessionId,
        userId: 'owner',
        machineId: 'machine',
        automaticReplayAllowed: false,
        record: { name: sessionId + '.json', sha256: '' },
        pendingInputs: [
          { inputId: 'pending', delivery: 'unknown', continuation: 'explicit-new-input' },
        ],
        queuedInputs: [
          {
            queueId: 'queue-1',
            inputId: 'queued-input',
            operationId: 'queued-operation',
            ownerMatches: false,
            continuation: 'explicit-new-input',
          },
        ],
        unfinishedAssistantIds: [],
        goal: {
          state: 'retained',
          sourceStatus: 'active',
          sourceThreadId: 'DO_NOT_PROJECT_THREAD',
          nativeResumeAllowed: false,
          continuation: 'explicit-new-goal',
          budget: {
            kind: 'finite',
            limit: 100,
            tokensUsed: 30,
            remaining: 70,
            transfer: 'unsupported',
          },
        },
      },
    ],
  };
  const prepared = {
    version: 1,
    id,
    records,
    state: 'session-controls-retired',
    activationAllowed: false,
    executionPreparationComplete: false,
    executionReview: {
      file: indexFile,
      sha256: '',
      sessions: 1,
      verified: true,
      executionAllowed: false,
    },
  };
  const saveIndex = async () => {
    const raw = JSON.stringify(index);
    await writeFile(indexFile, raw);
    prepared.executionReview.sha256 = digest(raw);
    await writeFile(preparedFile, JSON.stringify(prepared));
  };
  const save = async () => {
    const raw = JSON.stringify(record);
    await writeFile(recordFile, raw);
    index.sessions[0].record.sha256 = digest(raw);
    await saveIndex();
  };
  const expected = {
    sourceDataPath: path.join(path.dirname(stage), 'synthetic-source'),
    runtimeDigest: 'b'.repeat(64),
  };
  await writeFile(
    path.join(stage, 'stage.json'),
    JSON.stringify({
      version: 2,
      gitLayout: 'relative-worktrees-v1',
      ...expected,
      state: 'verified-not-active',
      archiveSha256: 'a'.repeat(64),
      activationAllowed: false,
    })
  );
  await writeFile(
    path.join(stage, 'sessions-preparation.json'),
    JSON.stringify({
      version: 1,
      id,
      records,
      archiveSha256: 'a'.repeat(64),
      activationAllowed: false,
    })
  );
  await save();
  const read = (query: Record<string, unknown> = {}) =>
    readRestoredExecutionReview(data, { restorationId: id, ...query }, expected);
  return {
    expected,
    stage,
    data,
    id,
    sessionId,
    records,
    record,
    index,
    prepared,
    recordFile,
    indexFile,
    preparedFile,
    visible,
    frozen,
    save,
    saveIndex,
    read,
  };
}

describe('private restored execution reader', () => {
  it('lists only verified private session metadata and projects no bindings or body', async () => {
    const f = await fixture(),
      before = await readFile(f.recordFile),
      result = await f.read();
    expect(result).toMatchObject({
      restorationId: f.id,
      executionAllowed: false,
      activationAllowed: false,
      total: 1,
      nextOffset: null,
      sessions: [
        {
          sessionId: f.sessionId,
          title: '原对话 <img src=x>',
          pendingInputs: 1,
          queuedInputs: 1,
          goal: true,
        },
      ],
    });
    expect(JSON.stringify(result)).not.toMatch(/DO_NOT_|FROZEN_INPUT|保留输入/);
    expect(await readFile(f.recordFile)).toEqual(before);
  });
  it('reads only the selected session window and verifies the next window before exposing it', async () => {
    const f = await fixture();
    const saved = new Map<string, string>();
    for (let i = 1; i < 19; i++) {
      const sessionId = randomUUID(),
        record = structuredClone(f.record),
        row = structuredClone(f.index.sessions[0]);
      record.sessionId = record.metadata.id = sessionId;
      record.metadata.title = '历史对话 ' + i;
      row.sessionId = sessionId;
      const raw = JSON.stringify(record);
      row.record = { name: sessionId + '.json', sha256: digest(raw) };
      f.index.sessions.push(row);
      saved.set(row.record.name, raw);
      await writeFile(path.join(f.records, row.record.name), raw);
    }
    f.prepared.executionReview.sessions = f.index.sessions.length;
    await f.saveIndex();
    const offPage = f.index.sessions[16].record.name;
    await writeFile(path.join(f.records, offPage), '{}');
    const first = await f.read();
    if (!('sessions' in first)) throw Error('Missing session page');
    expect(first).toMatchObject({ total: 19, offset: 0, nextOffset: 16 });
    expect(first.sessions.map((row) => row.sessionId)).toEqual(
      f.index.sessions.slice(0, 16).map((row) => row.sessionId)
    );
    await expect(f.read({ offset: 16 })).rejects.toThrow('摘要变化');
    const original = saved.get(offPage);
    if (original === undefined) throw Error('Missing original page fixture');
    await writeFile(path.join(f.records, offPage), original);
    const last = await f.read({ offset: 16 });
    if (!('sessions' in last)) throw Error('Missing session page');
    expect(last).toMatchObject({ total: 19, offset: 16, nextOffset: null });
    expect(last.sessions.map((row) => row.sessionId)).toEqual(
      f.index.sessions.slice(16).map((row) => row.sessionId)
    );
    expect(await f.read({ offset: 19 })).toMatchObject({ sessions: [], nextOffset: null });
  });
  it('pages exact Unicode input text and frozen prompts without a replacement character or config projection', async () => {
    const f = await fixture();
    for (const field of ['visible', 'frozen']) {
      let offset = 0,
        text = '';
      do {
        const result = await f.read({ sessionId: f.sessionId, field, textOffset: offset });
        expect(result).toHaveProperty('text');
        if (!('text' in result)) throw Error('Missing text page');
        text += result.text;
        expect(result).toMatchObject({
          available: true,
          kind: 'pending',
          delivery: 'unknown',
          ownerMatches: true,
        });
        expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThan(60000);
        expect(JSON.stringify(result)).not.toMatch(/DO_NOT_|sourcePath/);
        if (result.nextTextOffset === null) break;
        offset = result.nextTextOffset;
      } while (true);
      expect(text).toBe(field === 'visible' ? f.visible : f.frozen);
      expect(text).not.toContain('\uFFFD');
    }
  });
  it('keeps queued author mismatch, goal budget and old native identity separate', async () => {
    const f = await fixture(),
      queued = await f.read({ sessionId: f.sessionId, inputIndex: 1 }),
      goal = await f.read({ sessionId: f.sessionId, field: 'goal' });
    expect(queued).toMatchObject({
      kind: 'queued',
      text: 'Retained queued task',
      ownerMatches: false,
      delivery: 'not-replayed',
    });
    expect(goal).toMatchObject({
      text: '原目标📚\n',
      goal: {
        status: 'active',
        budget: { kind: 'finite', limit: 100, remaining: 70, transfer: 'unsupported' },
      },
    });
    expect(JSON.stringify(goal)).not.toContain('DO_NOT_PROJECT_THREAD');
  });
  it('does not reinterpret a missing frozen prompt or unknown pending author as empty authorized input', async () => {
    const f = await fixture();
    delete (f.record.pendingInputs[0].inputConfig as { prompt?: string }).prompt;
    delete (f.record.pendingInputs[0] as { userId?: string }).userId;
    await f.save();
    expect(await f.read({ sessionId: f.sessionId, field: 'frozen' })).toMatchObject({
      available: false,
      text: '',
      ownerMatches: false,
      delivery: 'unknown',
    });
  });
  it.each(['sourceDataPath', 'runtimeDigest', 'archiveSha256'])(
    'rejects a foreign stage %s',
    async (field) => {
      const f = await fixture(),
        file = path.join(f.stage, 'stage.json'),
        value = JSON.parse(await readFile(file, 'utf8'));
      value[field] = field === 'sourceDataPath' ? path.join(f.stage, 'foreign') : 'f'.repeat(64);
      await writeFile(file, JSON.stringify(value));
      await expect(f.read()).rejects.toThrow('来源或运行时身份');
    }
  );
  it('rejects duplicate session identities even with a matching count receipt', async () => {
    const f = await fixture();
    f.index.sessions.push({ ...f.index.sessions[0] });
    f.prepared.executionReview.sessions = 2;
    await f.saveIndex();
    await expect(f.read()).rejects.toThrow('索引身份不一致');
  });
  it.each(['record', 'index'] as const)(
    'rejects changed %s bytes before displaying success',
    async (kind) => {
      const f = await fixture(),
        file = kind === 'record' ? f.recordFile : f.indexFile;
      await writeFile(file, (await readFile(file, 'utf8')) + '\n');
      await expect(f.read({ sessionId: f.sessionId })).rejects.toThrow('摘要变化');
    }
  );
  it('rejects an escaped record path even when the index receipt was updated', async () => {
    const f = await fixture();
    f.index.sessions[0].record.name = '../foreign.json';
    await f.saveIndex();
    await expect(f.read({ sessionId: f.sessionId })).rejects.toThrow('路径不属于');
  });
  it.each(['session', 'user', 'machine', 'input', 'queue'] as const)(
    'rejects mismatched %s ownership with otherwise valid hashes',
    async (kind) => {
      const f = await fixture();
      if (kind === 'session') f.record.metadata.id = randomUUID();
      if (kind === 'user') f.record.metadata.userId = 'foreign';
      if (kind === 'machine') f.record.metadata.machineId = 'foreign';
      if (kind === 'input') f.record.pendingInputs[0].id = 'different';
      if (kind === 'queue') f.record.queued[0].$cid = 'different';
      await f.save();
      await expect(f.read({ sessionId: f.sessionId })).rejects.toThrow('归属与索引');
    }
  );
  it('does not treat an older record without saved pending bodies as empty', async () => {
    const f = await fixture();
    delete (f.record as { pendingInputs?: unknown }).pendingInputs;
    await f.save();
    await expect(f.read({ sessionId: f.sessionId })).rejects.toThrow();
  });
  it('refuses hardlinked recovery records', async () => {
    const f = await fixture();
    await link(f.recordFile, path.join(f.stage, 'hardlink.json'));
    await expect(f.read({ sessionId: f.sessionId })).rejects.toThrow('独立普通文件');
  });
  it('refuses a linked records directory without reading the target as a valid session', async () => {
    const f = await fixture(),
      target = path.join(f.stage, 'moved-records');
    await rename(f.records, target);
    await symlink(target, f.records, process.platform === 'win32' ? 'junction' : 'dir');
    await expect(f.read({ sessionId: f.sessionId })).rejects.toThrow('归属变化');
  });
  it('bounds oversized files before JSON materialization', async () => {
    const f = await fixture(),
      handle = await open(f.recordFile, 'r+');
    try {
      await handle.truncate(32 * 1024 * 1024 + 1);
    } finally {
      await handle.close();
    }
    await expect(f.read({ sessionId: f.sessionId })).rejects.toThrow('独立普通文件');
  });
  it.each([
    { sessionId: '../foreign' },
    { sessionId: randomUUID() },
    { offset: 2 },
    { sessionId: 'selected', inputIndex: 5 },
    { sessionId: 'selected', textOffset: 999999 },
    { dataDir: '/foreign' },
  ])('rejects foreign or stale selection %j', async (query) => {
    const f = await fixture(),
      selected = {
        ...query,
        ...(query.sessionId === 'selected' ? { sessionId: f.sessionId } : {}),
      };
    await expect(f.read(selected)).rejects.toThrow();
  });
});

describe('staged restored execution decisions', () => {
  async function arrange() {
    const f = await fixture();
    const view = await f.read({ sessionId: f.sessionId });
    if (!('sessionId' in view)) throw Error('Missing selected record');
    const request = {
      restorationId: f.id,
      sessionId: f.sessionId,
      inputIndex: 0,
      target: 'input' as const,
      requestId: randomUUID(),
      expectedIndexSha256: view.indexSha256,
      expectedRecordSha256: view.recordSha256,
      expectedDecisionSha256: null,
      choice: 'keep-paused' as string,
      acknowledgeUnknownDelivery: false,
    };
    const save = (change: Record<string, unknown> = {}) =>
      decideRestoredExecution(f.data, { ...request, ...change }, f.expected);
    const review = (field = 'visible') =>
      reviewRestoredExecutionDecisions(
        f.data,
        { restorationId: f.id, sessionId: f.sessionId, field },
        f.expected
      );
    const decisionFile = path.join(f.records, 'execution-decisions', f.sessionId + '-input-0.json');
    return { ...f, request, saveDecision: save, reviewDecision: review, decisionFile };
  }
  it('saves and reopens an inactive choice without changing original records or reusing an input identity', async () => {
    const f = await arrange(),
      before = await readFile(f.recordFile);
    const saved = await f.saveDecision({ choice: 'new-input', acknowledgeUnknownDelivery: true });
    expect(saved).toMatchObject({
      executionAllowed: false,
      activationAllowed: false,
      decision: {
        choice: 'new-input',
        attachmentReviewRequired: true,
        budgetProtocolRequired: false,
      },
    });
    expect(saved.decision.newInputId).toMatch(/^[a-f0-9-]{36}$/);
    expect(saved.decision.newInputId).not.toBe('pending');
    expect(await f.reviewDecision('frozen')).toMatchObject({
      decision: saved.decision,
      decisionSha256: saved.decisionSha256,
    });
    expect(await readFile(f.recordFile)).toEqual(before);
    expect(JSON.stringify(saved)).not.toMatch(/DO_NOT_|FROZEN_INPUT|保留输入/);
  });
  it('returns the same committed identity after an uncertain reply, but rejects a changed request with the same ID', async () => {
    const f = await arrange(),
      change = { choice: 'new-input', acknowledgeUnknownDelivery: true };
    const saved = await f.saveDecision(change),
      raw = await readFile(f.decisionFile);
    expect(await f.saveDecision(change)).toEqual(saved);
    expect(await readFile(f.decisionFile)).toEqual(raw);
    await expect(f.saveDecision({ choice: 'exclude' })).rejects.toThrow('同一恢复请求身份');
    expect(await readFile(f.decisionFile)).toEqual(raw);
  });
  it('requires the current digest for edits and creates a distinct new identity for an explicitly changed plan', async () => {
    const f = await arrange(),
      first = await f.saveDecision({ choice: 'new-input', acknowledgeUnknownDelivery: true });
    await expect(f.saveDecision({ requestId: randomUUID(), choice: 'exclude' })).rejects.toThrow(
      '已被更新'
    );
    const excluded = await f.saveDecision({
      requestId: randomUUID(),
      choice: 'exclude',
      expectedDecisionSha256: first.decisionSha256,
    });
    expect(excluded.decision.newInputId).toBeNull();
    const next = await f.saveDecision({
      requestId: randomUUID(),
      choice: 'new-input',
      acknowledgeUnknownDelivery: true,
      expectedDecisionSha256: excluded.decisionSha256,
    });
    expect(next.decision.newInputId).not.toBe(first.decision.newInputId);
    expect(next.decision.previousDecisionSha256).toBe(excluded.decisionSha256);
  });
  it('requires explicit unknown-delivery acknowledgement and refuses unknown authors or missing frozen input', async () => {
    const f = await arrange();
    await expect(f.saveDecision({ choice: 'new-input' })).rejects.toThrow('可能已执行');
    Reflect.deleteProperty(f.record.pendingInputs[0], 'userId');
    await f.save();
    const view = await f.read({ sessionId: f.sessionId });
    if (!('sessionId' in view)) throw Error('Missing selected record');
    await expect(
      f.saveDecision({
        choice: 'new-input',
        acknowledgeUnknownDelivery: true,
        expectedIndexSha256: view.indexSha256,
        expectedRecordSha256: view.recordSha256,
      })
    ).rejects.toThrow('原作者');
    f.record.pendingInputs[0].userId = 'owner';
    Reflect.deleteProperty(f.record.pendingInputs[0].inputConfig, 'prompt');
    await f.save();
    const after = await f.read({ sessionId: f.sessionId });
    if (!('sessionId' in after)) throw Error('Missing selected record');
    await expect(
      f.saveDecision({
        choice: 'new-input',
        acknowledgeUnknownDelivery: true,
        expectedIndexSha256: after.indexSha256,
        expectedRecordSha256: after.recordSha256,
      })
    ).rejects.toThrow('冻结输入');
  });
  it('preserves a foreign queue author and permits only a passive disposition for it', async () => {
    const f = await arrange();
    await expect(f.saveDecision({ inputIndex: 1, choice: 'new-input' })).rejects.toThrow('原作者');
    expect(await f.saveDecision({ inputIndex: 1, choice: 'exclude' })).toMatchObject({
      decision: { newInputId: null, source: { inputIndex: 1 } },
    });
  });
  it('requires an explicit new goal budget and records finite/unlimited choices without transferring old usage', async () => {
    const f = await arrange();
    for (const tokenBudget of [undefined, 0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      await expect(
        f.saveDecision({ target: 'goal', choice: 'new-goal', tokenBudget })
      ).rejects.toThrow();
    }
    const finite = await f.saveDecision({
      target: 'goal',
      inputIndex: 1,
      choice: 'new-goal',
      tokenBudget: 70,
    });
    expect(finite.decision).toMatchObject({
      newTokenBudget: 70,
      budgetProtocolRequired: true,
      source: { target: 'goal', inputIndex: null },
    });
    const reopened = await f.reviewDecision('goal');
    expect(reopened).toMatchObject({
      decision: finite.decision,
      goal: { budget: { limit: 100, tokensUsed: 30, remaining: 70 } },
    });
    const unlimited = await f.saveDecision({
      target: 'goal',
      requestId: randomUUID(),
      expectedDecisionSha256: finite.decisionSha256,
      choice: 'new-goal',
      tokenBudget: null,
    });
    expect(unlimited.decision).toMatchObject({
      newTokenBudget: null,
      budgetProtocolRequired: false,
    });
    expect(unlimited.decision.newInputId).not.toBe(finite.decision.newInputId);
    expect(f.record.goal.tokenBudget).toBe(100);
  });
  it('does not turn completed or unreadable goal history into new work', async () => {
    const f = await arrange();
    f.record.goal.status = 'complete';
    f.index.sessions[0].goal.sourceStatus = 'complete';
    f.index.sessions[0].goal.continuation = 'history-only';
    await f.save();
    const view = await f.read({ sessionId: f.sessionId, field: 'goal' });
    if (!('sessionId' in view)) throw Error('Missing selected record');
    await expect(
      f.saveDecision({
        target: 'goal',
        choice: 'new-goal',
        tokenBudget: null,
        expectedIndexSha256: view.indexSha256,
        expectedRecordSha256: view.recordSha256,
      })
    ).rejects.toThrow('已结束');
    expect(
      await f.saveDecision({
        target: 'goal',
        choice: 'keep-paused',
        expectedIndexSha256: view.indexSha256,
        expectedRecordSha256: view.recordSha256,
      })
    ).toMatchObject({ decision: { newInputId: null } });
  });
  it('refuses stale source/index proof before creating a decision', async () => {
    const f = await arrange();
    await expect(f.saveDecision({ expectedRecordSha256: '0'.repeat(64) })).rejects.toThrow(
      '来源摘要'
    );
    await expect(f.saveDecision({ expectedIndexSha256: '0'.repeat(64) })).rejects.toThrow(
      '来源摘要'
    );
    f.record.pendingInputs[0].inputConfig.prompt = 'changed';
    await writeFile(f.recordFile, JSON.stringify(f.record));
    await expect(f.saveDecision()).rejects.toThrow('摘要变化');
  });
  it('rejects a damaged existing decision rather than treating it as absent or replacing it', async () => {
    const f = await arrange();
    await f.saveDecision();
    const saved = JSON.parse(await readFile(f.decisionFile, 'utf8'));
    saved.choice = 'exclude';
    await writeFile(f.decisionFile, JSON.stringify(saved));
    const raw = await readFile(f.decisionFile);
    await expect(f.reviewDecision()).rejects.toThrow('内容摘要');
    await expect(f.saveDecision({ requestId: randomUUID(), choice: 'exclude' })).rejects.toThrow(
      '内容摘要'
    );
    expect(await readFile(f.decisionFile)).toEqual(raw);
  });
  it('refuses hardlinked decision files and linked decision directories', async () => {
    const f = await arrange(),
      saved = await f.saveDecision(),
      bytes = await readFile(f.decisionFile);
    await link(f.decisionFile, path.join(f.stage, 'outside-decision.json'));
    await expect(
      f.saveDecision({
        requestId: randomUUID(),
        choice: 'exclude',
        expectedDecisionSha256: saved.decisionSha256,
      })
    ).rejects.toThrow('独立普通文件');
    expect(await readFile(f.decisionFile)).toEqual(bytes);
    const g = await arrange(),
      external = path.join(g.stage, 'foreign-decisions');
    await mkdir(external);
    await symlink(
      external,
      path.join(g.records, 'execution-decisions'),
      process.platform === 'win32' ? 'junction' : 'dir'
    );
    await expect(g.saveDecision()).rejects.toThrow('归属');
    expect(await readFile(g.recordFile)).toBeDefined();
  });
  it('rejects renderer paths, cross-target actions and implicit budgets at the strict request boundary', async () => {
    const f = await arrange();
    for (const change of [
      { dataDir: f.stage },
      { target: 'input', choice: 'new-goal', tokenBudget: null },
      { target: 'goal', choice: 'new-input' },
      { choice: 'exclude', tokenBudget: null },
      { expectedDecisionSha256: 'invalid' },
    ]) {
      await expect(f.saveDecision(change)).rejects.toThrow();
    }
  });
  it('bounds decision files before parsing rather than accepting a large valid-JSON suffix', async () => {
    const f = await arrange();
    await f.saveDecision();
    await writeFile(f.decisionFile, (await readFile(f.decisionFile, 'utf8')) + ' '.repeat(16384));
    await expect(f.reviewDecision()).rejects.toThrow('独立普通文件');
  });
});
