import { createHash } from 'node:crypto';
import { lstat, open, realpath } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import path from 'node:path';
import { z } from 'zod';

const digestSchema = z.string().regex(/^[a-f0-9]{64}$/),
  idSchema = z.string().min(1);
const offsetSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
export const RestoredReviewQuerySchema = z
  .object({
    restorationId: z.string().uuid(),
    sessionId: z.string().uuid().optional(),
    offset: offsetSchema.default(0),
    inputIndex: offsetSchema.default(0),
    textOffset: offsetSchema.default(0),
    field: z.enum(['visible', 'frozen', 'goal']).default('visible'),
  })
  .strict();
const budgetSchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('finite'),
      limit: z.number().finite().nonnegative(),
      tokensUsed: z.number().finite().nonnegative().nullable(),
      remaining: z.number().finite().nonnegative().nullable(),
      transfer: z.literal('unsupported'),
    })
    .strict(),
  z
    .object({
      kind: z.literal('unlimited'),
      tokensUsed: z.number().finite().nonnegative().nullable(),
      transfer: z.literal('explicit-new-goal'),
    })
    .strict(),
  z.object({ kind: z.literal('unspecified'), transfer: z.literal('requires-review') }).strict(),
  z.object({ kind: z.literal('invalid'), transfer: z.literal('unsupported') }).strict(),
]);
const goalSchema = z
  .union([
    z
      .object({
        state: z.literal('retained'),
        sourceStatus: z.string(),
        sourceThreadId: z.string(),
        nativeResumeAllowed: z.literal(false),
        continuation: z.enum(['history-only', 'explicit-new-goal']),
        budget: budgetSchema,
      })
      .strict(),
    z
      .object({
        state: z.literal('unreadable'),
        nativeResumeAllowed: z.literal(false),
        continuation: z.literal('requires-review'),
      })
      .strict(),
  ])
  .nullable();
const indexRowSchema = z
  .object({
    workspaceId: idSchema,
    sessionId: z.string().uuid(),
    userId: idSchema,
    machineId: idSchema,
    automaticReplayAllowed: z.literal(false),
    record: z.object({ name: z.string(), sha256: digestSchema }).strict(),
    pendingInputs: z.array(
      z
        .object({
          inputId: idSchema,
          delivery: z.literal('unknown'),
          continuation: z.literal('explicit-new-input'),
        })
        .strict()
    ),
    queuedInputs: z.array(
      z
        .object({
          queueId: idSchema,
          inputId: idSchema.optional(),
          operationId: idSchema.optional(),
          ownerMatches: z.boolean(),
          continuation: z.literal('explicit-new-input'),
        })
        .strict()
    ),
    unfinishedAssistantIds: z.array(idSchema),
    goal: goalSchema,
  })
  .strict();
const indexSchema = z
  .object({
    version: z.literal(1),
    restorationId: z.string().uuid(),
    sessions: z.array(indexRowSchema).max(100000),
    executionAllowed: z.literal(false),
  })
  .strict();
const recordSchema = z
  .object({
    version: z.literal(1),
    restorationId: z.string().uuid(),
    sessionId: z.string().uuid(),
    metadata: z
      .object({
        id: z.string().uuid(),
        userId: idSchema,
        machineId: idSchema,
      title: z.string().nullish(),
      })
      .passthrough(),
    pendingUserIds: z.array(idSchema),
    pendingInputs: z.array(
      z
        .object({
          id: idSchema,
          role: z.literal('user'),
          userId: idSchema.optional(),
          items: z
            .array(z.object({ type: z.string(), text: z.string().optional() }).passthrough())
            .optional(),
          inputConfig: z.record(z.string(), z.unknown()).optional(),
        })
        .passthrough()
    ),
    queued: z.array(
      z
        .object({
          $cid: idSchema,
          task: z.string(),
          userId: idSchema,
          userTurnId: idSchema.optional(),
          operationId: idSchema.optional(),
        })
        .passthrough()
    ),
    goal: z.unknown().optional(),
  })
  .passthrough();
const absolutePath = z.string().refine((value) => path.isAbsolute(value) && !value.includes('\0'));
const preparedSchema = z
  .object({
    version: z.literal(1),
    id: z.string().uuid(),
    records: absolutePath,
    state: z.literal('session-controls-retired'),
    activationAllowed: z.literal(false),
    executionPreparationComplete: z.literal(false),
    executionReview: z
      .object({
        file: absolutePath,
        sha256: digestSchema,
        sessions: offsetSchema,
        verified: z.literal(true),
        executionAllowed: z.literal(false),
      })
      .passthrough(),
  })
  .passthrough();
const claimSchema = z
  .object({
    version: z.literal(1),
    id: z.string().uuid(),
    records: absolutePath,
    archiveSha256: digestSchema,
    activationAllowed: z.literal(false),
  })
  .strict();
const samePath = (a: string, b: string) =>
  process.platform === 'win32'
    ? path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase()
    : path.resolve(a) === path.resolve(b);
const stamp = (s: Awaited<ReturnType<typeof lstat>>) => [
  s.dev,
  s.ino,
  s.size,
  s.mtimeMs,
  s.ctimeMs,
];
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

async function directory(file: string) {
  const stat = await lstat(file);
  if (!stat.isDirectory() || stat.isSymbolicLink() || !samePath(await realpath(file), file))
    throw Error('恢复目录归属变化，未跟随链接');
}
async function readJson(file: string, maximum = 32 * 1024 * 1024) {
  if (!samePath(await realpath(path.dirname(file)), path.dirname(file)))
    throw Error('恢复记录父目录归属变化');
  const before = await lstat(file);
  if (
    !before.isFile() ||
    before.isSymbolicLink() ||
    before.nlink !== 1 ||
    before.size > maximum
  )
    throw Error('恢复记录不是支持的独立普通文件');
  const handle = await open(file, 'r');
  try {
    if (!isDeepStrictEqual(stamp(await handle.stat()), stamp(before)))
      throw Error('恢复记录打开期间变化');
    // shortcut: recovery documents are bounded at 32 MiB; stream catalogs before supporting larger records.
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of handle.createReadStream({
      autoClose: false,
      start: 0,
      end: maximum,
    })) {
      size += chunk.length;
      if (size > maximum) throw Error('恢复记录过大，未截断为有效记录');
      chunks.push(chunk);
    }
    if (
      !isDeepStrictEqual(stamp(await handle.stat()), stamp(before)) ||
      !isDeepStrictEqual(stamp(await lstat(file)), stamp(before))
    )
      throw Error('恢复记录读取期间变化');
    const raw = Buffer.concat(chunks);
    return { value: JSON.parse(raw.toString('utf8')) as unknown, sha256: sha(raw) };
  } finally {
    await handle.close();
  }
}
const preview = (text: string, limit = 160) => Array.from(text).slice(0, limit).join('');

/** A disk-only projection under the caller's staged Host lease; no history/Agent owner is opened. */
export async function readRestoredExecutionReview(
  data: string,
  raw: unknown,
  expected: { sourceDataPath: string; runtimeDigest: string }
) {
  const query = RestoredReviewQuerySchema.parse(raw),
    stage = path.dirname(path.dirname(data));
  if (
    !path.isAbsolute(data) ||
    path.basename(data) !== 'data' ||
    path.basename(path.dirname(data)) !== 'payload' ||
    !/^agent-studio-archive-[A-Za-z0-9]{6}$/.test(path.basename(stage))
  )
    throw Error('只能审阅独立恢复副本');
  for (const file of [
    stage,
    path.join(stage, 'payload'),
    data,
    path.join(data, 'desktop-restore-records'),
    path.join(data, 'desktop-restore-records', query.restorationId),
  ])
    await directory(file);
  const records = path.join(data, 'desktop-restore-records', query.restorationId),
    preparedFile = path.join(stage, 'sessions-prepared.json');
  const savedPrepared = await readJson(preparedFile),
    savedClaim = await readJson(path.join(stage, 'sessions-preparation.json')),
    prepared = preparedSchema.parse(savedPrepared.value),
    claim = claimSchema.parse(savedClaim.value);
  if (
    prepared.id !== query.restorationId ||
    claim.id !== query.restorationId ||
    !samePath(prepared.records, records) ||
    !samePath(claim.records, records) ||
    !samePath(prepared.executionReview.file, path.join(records, 'execution-review.json'))
  )
    throw Error('恢复声明与所选副本不匹配');
  const savedStage = await readJson(path.join(stage, 'stage.json'));
  const stageReceipt = z
    .object({
      version: z.literal(2),
      gitLayout: z.literal('relative-worktrees-v1'),
      sourceDataPath: absolutePath,
      runtimeDigest: digestSchema,
      state: z.literal('verified-not-active'),
      archiveSha256: digestSchema,
      activationAllowed: z.literal(false),
    })
    .passthrough()
    .parse(savedStage.value);
  if (
    claim.archiveSha256 !== stageReceipt.archiveSha256 ||
    !samePath(stageReceipt.sourceDataPath, expected.sourceDataPath) ||
    stageReceipt.runtimeDigest !== expected.runtimeDigest
  )
    throw Error('恢复归档来源或运行时身份不匹配');
  const indexFile = path.join(records, 'execution-review.json'),
    savedIndex = await readJson(indexFile);
  if (savedIndex.sha256 !== prepared.executionReview.sha256)
    throw Error('恢复审阅索引摘要变化，请保留副本重新核对');
  const index = indexSchema.parse(savedIndex.value);
  if (
    index.restorationId !== query.restorationId ||
    index.sessions.length !== prepared.executionReview.sessions ||
    new Set(index.sessions.map((row) => row.sessionId)).size !== index.sessions.length
  )
    throw Error('恢复审阅索引身份不一致');
  const recordProofs: Array<{ file: string; sha256: string }> = [];
  const readRecord = async (row: z.infer<typeof indexRowSchema>) => {
    if (row.record.name !== row.sessionId + '.json') throw Error('恢复记录路径不属于所选对话');
    const saved = await readJson(path.join(records, row.record.name));
    if (saved.sha256 !== row.record.sha256) throw Error('恢复输入记录摘要变化，请保留副本重新核对');
    const record = recordSchema.parse(saved.value);
    if (
      record.restorationId !== query.restorationId ||
      record.sessionId !== row.sessionId ||
      record.metadata.id !== row.sessionId ||
      record.metadata.userId !== row.userId ||
      record.metadata.machineId !== row.machineId ||
      !isDeepStrictEqual(
        record.pendingUserIds,
        row.pendingInputs.map((item) => item.inputId)
      ) ||
      !isDeepStrictEqual(
        record.pendingInputs.map((item) => item.id),
        record.pendingUserIds
      ) ||
      new Set(record.pendingUserIds).size !== record.pendingUserIds.length ||
      !isDeepStrictEqual(
        record.queued.map((item) => ({
          queueId: item.$cid,
          ...(item.userTurnId ? { inputId: item.userTurnId } : {}),
          ...(item.operationId ? { operationId: item.operationId } : {}),
          ownerMatches: item.userId === record.metadata.userId,
          continuation: 'explicit-new-input',
        })),
        row.queuedInputs
      )
    )
      throw Error('恢复输入或作者归属与索引不一致');
    recordProofs.push({ file: path.join(records, row.record.name), sha256: saved.sha256 });
    return record;
  };
  const base = {
    restorationId: query.restorationId,
    indexSha256: savedIndex.sha256,
    executionAllowed: false,
    activationAllowed: false,
  };
  let result;
  if (!query.sessionId) {
    if (query.offset > index.sessions.length) throw Error('恢复对话页已失效');
    const sessions = [];
    for (const row of index.sessions.slice(query.offset, query.offset + 16)) {
      const record = await readRecord(row);
      sessions.push({
        sessionId: row.sessionId,
        title: preview(record.metadata.title || '未命名对话'),
        pendingInputs: row.pendingInputs.length,
        queuedInputs: row.queuedInputs.length,
        goal: row.goal !== null,
      });
    }
    result = {
      ...base,
      offset: query.offset,
      total: index.sessions.length,
      nextOffset:
        query.offset + sessions.length < index.sessions.length
          ? query.offset + sessions.length
          : null,
      sessions,
    };
  } else {
    const row = index.sessions.find((item) => item.sessionId === query.sessionId);
    if (!row) throw Error('所选对话不属于恢复副本');
    const record = await readRecord(row),
      totalInputs = record.pendingInputs.length + record.queued.length;
    if (query.inputIndex >= Math.max(totalInputs, 1)) throw Error('所选恢复输入不存在');
    const pending = record.pendingInputs[query.inputIndex],
      queued =
        query.inputIndex >= record.pendingInputs.length
          ? record.queued[query.inputIndex - record.pendingInputs.length]
          : undefined;
    const objective = z.object({ objective: z.string() }).passthrough().safeParse(record.goal);
    let text = '',
      available = true;
    if (query.field === 'goal') {
      available = objective.success;
      text = objective.success ? objective.data.objective : '';
    } else if (pending) {
      available = query.field !== 'frozen' || typeof pending.inputConfig?.prompt === 'string';
      text =
        query.field === 'frozen'
          ? typeof pending.inputConfig?.prompt === 'string'
            ? pending.inputConfig.prompt
            : ''
          : (pending.items ?? [])
              .flatMap((item) =>
                item.type === 'text' && typeof item.text === 'string' ? [item.text] : []
              )
              .join('\n');
    } else if (queued) text = queued.task;
    else available = false;
    const characters = Array.from(text);
    if (query.textOffset > characters.length) throw Error('所选正文页已失效');
    const page = characters.slice(query.textOffset, query.textOffset + 4096).join('');
    const goal =
      row.goal === null
        ? null
        : row.goal.state === 'retained'
          ? {
              status: row.goal.sourceStatus,
              continuation: row.goal.continuation,
              budget: row.goal.budget,
            }
          : {
              status: 'unreadable',
              continuation: 'requires-review',
              budget: { kind: 'invalid', transfer: 'unsupported' },
            };
    const otherItems = (pending?.items ?? []).filter((item) => item.type !== 'text');
    result = {
      ...base,
      sessionId: row.sessionId,
      title: preview(record.metadata.title || '未命名对话'),
      recordSha256: row.record.sha256,
      totalInputs,
      inputIndex: query.inputIndex,
      kind: pending ? 'pending' : queued ? 'queued' : 'none',
      sourceId: preview(pending?.id ?? queued?.$cid ?? '', 128),
      delivery: pending ? 'unknown' : queued ? 'not-replayed' : 'none',
      ownerMatches: pending
        ? pending.userId === record.metadata.userId
        : queued
          ? queued.userId === record.metadata.userId
          : false,
      field: query.field,
      available,
      text: page,
      textOffset: query.textOffset,
      nextTextOffset: query.textOffset + 4096 < characters.length ? query.textOffset + 4096 : null,
      totalCharacters: characters.length,
      contentSha256: sha(Buffer.from(text)),
      otherItems: otherItems.length,
      itemTypes: [...new Set(otherItems.map((item) => preview(item.type, 32)))].slice(0, 16),
      goal,
    };
  }
  for (const proof of recordProofs)
    if ((await readJson(proof.file)).sha256 !== proof.sha256)
      throw Error('恢复原记录在审阅期间变化');
  for (const file of [
    stage,
    path.join(stage, 'payload'),
    data,
    path.join(data, 'desktop-restore-records'),
    records,
  ])
    await directory(file);
  if (
    (await readJson(indexFile)).sha256 !== savedIndex.sha256 ||
    (await readJson(preparedFile)).sha256 !== savedPrepared.sha256
  )
    throw Error('恢复审阅期间索引或声明变化，未发布旧结果');
  if (
    (await readJson(path.join(stage, 'sessions-preparation.json'))).sha256 !== savedClaim.sha256 ||
    (await readJson(path.join(stage, 'stage.json'))).sha256 !== savedStage.sha256
  )
    throw Error('恢复审阅期间来源声明变化，未发布旧结果');
  if (Buffer.byteLength(JSON.stringify(result)) > 60000)
    throw Error('恢复审阅结果超过当前通道限制');
  return result;
}

export { readJson as readRestoredJson, directory as verifyRestoredDirectory };
