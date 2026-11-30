import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, rename } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import path from 'node:path';
import { z } from 'zod';
import {
  readRestoredExecutionReview,
  readRestoredJson,
  verifyRestoredDirectory,
} from './restored-execution-reader';

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const budget = z.number().int().positive().max(Number.MAX_SAFE_INTEGER).nullable();
const choice = z.enum(['keep-paused', 'exclude', 'new-input', 'new-goal']);
export const RestoredDecisionRequestSchema = z
  .object({
    restorationId: z.string().uuid(),
    sessionId: z.string().uuid(),
    inputIndex: count.default(0),
    target: z.enum(['input', 'goal']),
    requestId: z.string().uuid(),
    expectedIndexSha256: digest,
    expectedRecordSha256: digest,
    expectedDecisionSha256: digest.nullable(),
    choice,
    acknowledgeUnknownDelivery: z.boolean().default(false),
    tokenBudget: budget.optional(),
  })
  .strict()
  .superRefine((request, context) => {
    if (
      (request.choice === 'new-input' && request.target !== 'input') ||
      (request.choice === 'new-goal' && request.target !== 'goal') ||
      (request.choice === 'new-goal'
        ? request.tokenBudget === undefined
        : request.tokenBudget !== undefined)
    ) {
      context.addIssue({ code: 'custom', message: '恢复安排与所选内容或明确的新预算不匹配' });
    }
  });
const sourceSchema = z
  .object({
    restorationId: z.string().uuid(),
    sessionId: z.string().uuid(),
    target: z.enum(['input', 'goal']),
    inputIndex: count.nullable(),
    indexSha256: digest,
    recordSha256: digest,
  })
  .strict();
const decisionSchema = z
  .object({
    version: z.literal(1),
    source: sourceSchema,
    requestId: z.string().uuid(),
    requestSha256: digest,
    previousDecisionSha256: digest.nullable(),
    choice,
    acknowledgeUnknownDelivery: z.boolean(),
    newInputId: z.string().uuid().nullable(),
    newTokenBudget: budget.optional(),
    budgetProtocolRequired: z.boolean(),
    attachmentReviewRequired: z.boolean(),
    executionAllowed: z.literal(false),
    activationAllowed: z.literal(false),
  })
  .strict()
  .superRefine((decision, context) => {
    if (
      ['new-input', 'new-goal'].includes(decision.choice) !== (decision.newInputId !== null) ||
      (decision.choice === 'new-goal'
        ? decision.newTokenBudget === undefined || decision.source.target !== 'goal'
        : decision.newTokenBudget !== undefined) ||
      (decision.choice === 'new-input' && decision.source.target !== 'input') ||
      decision.budgetProtocolRequired !==
        (decision.choice === 'new-goal' && decision.newTokenBudget !== null) ||
      (decision.attachmentReviewRequired && decision.choice !== 'new-input')
    ) {
      context.addIssue({ code: 'custom', message: '保存的恢复安排含不一致的身份或预算' });
    }
  });
type Selected = Extract<
  Awaited<ReturnType<typeof readRestoredExecutionReview>>,
  { sessionId: string }
>;
type Source = z.infer<typeof sourceSchema>;
type Expected = { sourceDataPath: string; runtimeDigest: string };
const hash = (text: string) => createHash('sha256').update(text).digest('hex');
const missing = (error: unknown) =>
  typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT';
function sourceOf(record: Selected, target: 'input' | 'goal'): Source {
  return {
    restorationId: record.restorationId,
    sessionId: record.sessionId,
    target,
    inputIndex: target === 'goal' ? null : record.inputIndex,
    indexSha256: record.indexSha256,
    recordSha256: record.recordSha256,
  };
}
function location(data: string, source: Source) {
  const directory = path.join(
    data,
    'desktop-restore-records',
    source.restorationId,
    'execution-decisions'
  );
  return {
    directory,
    file: path.join(
      directory,
      source.sessionId +
        '-' +
        (source.target === 'goal' ? 'goal' : 'input-' + source.inputIndex) +
        '.json'
    ),
  };
}
async function current(data: string, source: Source) {
  const { directory, file } = location(data, source);
  try {
    await verifyRestoredDirectory(directory);
    const saved = await readRestoredJson(file, 16384),
      decision = decisionSchema.parse(saved.value);
    const originalRequest = RestoredDecisionRequestSchema.parse({
      restorationId: decision.source.restorationId,
      sessionId: decision.source.sessionId,
      inputIndex: decision.source.inputIndex ?? 0,
      target: decision.source.target,
      requestId: decision.requestId,
      expectedIndexSha256: decision.source.indexSha256,
      expectedRecordSha256: decision.source.recordSha256,
      expectedDecisionSha256: decision.previousDecisionSha256,
      choice: decision.choice,
      acknowledgeUnknownDelivery: decision.acknowledgeUnknownDelivery,
      ...(decision.choice === 'new-goal' ? { tokenBudget: decision.newTokenBudget } : {}),
    });
    if (hash(JSON.stringify(originalRequest)) !== decision.requestSha256)
      throw Error('恢复安排内容摘要不一致，请保留文件重新核对');
    if (!isDeepStrictEqual(decision.source, source))
      throw Error('恢复安排的来源记录已变化，请保留副本重新核对');
    return { decision, decisionSha256: saved.sha256 };
  } catch (error) {
    if (missing(error)) return { decision: null, decisionSha256: null };
    throw error;
  }
}

/** Sole staged Host custody is supplied by the SDK; this opens no execution owner. */
export async function reviewRestoredExecutionDecisions(
  data: string,
  query: unknown,
  expected: Expected
) {
  const record = await readRestoredExecutionReview(data, query, expected);
  if (!('sessionId' in record)) return record;
  const source = sourceOf(record, record.field === 'goal' ? 'goal' : 'input');
  const saved = await current(data, source);
  const after = await readRestoredExecutionReview(data, query, expected);
  if (!('sessionId' in after) || !isDeepStrictEqual(sourceOf(after, source.target), source))
    throw Error('恢复记录在安排读取期间变化');
  return { ...record, ...saved };
}

/** Persist an inactive arrangement, not a queue entry, native resume or dispatch authorization. */
export async function decideRestoredExecution(data: string, raw: unknown, expected: Expected) {
  const request = RestoredDecisionRequestSchema.parse(raw);
  if (request.target === 'goal') request.inputIndex = 0;
  const query = {
    restorationId: request.restorationId,
    sessionId: request.sessionId,
    inputIndex: request.inputIndex,
    field: request.target === 'goal' ? 'goal' : 'frozen',
  };
  const readSelected = async () => {
    const record = await readRestoredExecutionReview(data, query, expected);
    if (!('sessionId' in record)) throw Error('恢复安排缺少所选记录');
    if (
      record.indexSha256 !== request.expectedIndexSha256 ||
      record.recordSha256 !== request.expectedRecordSha256
    )
      throw Error('恢复来源摘要已变化，请重新核对后保存安排');
    return record;
  };
  const record = await readSelected(),
    source = sourceOf(record, request.target),
    prior = await current(data, source);
  const requestSha256 = hash(JSON.stringify(request));
  const receipt = (saved: NonNullable<typeof prior.decision>, decisionSha256: string) => ({
    restorationId: request.restorationId,
    sessionId: request.sessionId,
    target: request.target,
    inputIndex: source.inputIndex,
    indexSha256: source.indexSha256,
    recordSha256: source.recordSha256,
    decision: saved,
    decisionSha256,
    executionAllowed: false as const,
    activationAllowed: false as const,
  });
  if (prior.decision && prior.decisionSha256 && prior.decision.requestId === request.requestId) {
    if (prior.decision.requestSha256 !== requestSha256)
      throw Error('同一恢复请求身份的内容不同，请重新核对');
    return receipt(prior.decision, prior.decisionSha256);
  }
  if (prior.decisionSha256 !== request.expectedDecisionSha256)
    throw Error('恢复安排已被更新，请重新读取后再修改');
  if (request.target === 'input' ? record.kind === 'none' : record.goal === null)
    throw Error('所选记录没有可安排的输入或目标');
  if (request.choice === 'new-input') {
    if (!record.ownerMatches || !record.available || record.totalCharacters === 0)
      throw Error('原作者或冻结输入无法确认，不能安排新输入');
    if (record.delivery === 'unknown' && !request.acknowledgeUnknownDelivery)
      throw Error('请明确确认原输入可能已执行，另建输入可能重复工作');
  }
  if (
    request.choice === 'new-goal' &&
    (!record.available ||
      record.totalCharacters === 0 ||
      record.goal?.continuation !== 'explicit-new-goal')
  )
    throw Error('原目标不可读或已结束，不能安排为新目标');
  const decision = decisionSchema.parse({
    version: 1,
    source,
    requestId: request.requestId,
    requestSha256,
    previousDecisionSha256: request.expectedDecisionSha256,
    choice: request.choice,
    acknowledgeUnknownDelivery: request.acknowledgeUnknownDelivery,
    newInputId: ['new-input', 'new-goal'].includes(request.choice) ? randomUUID() : null,
    ...(request.choice === 'new-goal' ? { newTokenBudget: request.tokenBudget } : {}),
    budgetProtocolRequired: request.choice === 'new-goal' && request.tokenBudget !== null,
    attachmentReviewRequired: request.choice === 'new-input' && record.otherItems > 0,
    executionAllowed: false,
    activationAllowed: false,
  });
  const { directory, file } = location(data, source);
  try {
    await mkdir(directory, { mode: 0o700 });
  } catch (error) {
    if (
      !(typeof error === 'object' && error !== null && 'code' in error && error.code === 'EEXIST')
    )
      throw error;
  }
  await verifyRestoredDirectory(directory);
  const temporary = path.join(directory, '.decision-' + randomUUID() + '.tmp'),
    rawDecision = JSON.stringify(decision);
  if (Buffer.byteLength(rawDecision) > 16384) throw Error('恢复安排过大');
  const handle = await open(temporary, 'wx', 0o600);
  try {
    await handle.writeFile(rawDecision);
    await handle.sync();
  } finally {
    await handle.close();
  }
  await readSelected();
  const latest = await current(data, source);
  if (latest.decisionSha256 !== prior.decisionSha256)
    throw Error('恢复安排保存期间变化，未替换现有安排');
  await verifyRestoredDirectory(directory);
  // A failed/unconfirmed temporary file is retained; it is never an execution input.
  await rename(temporary, file);
  const committed = await current(data, source);
  if (!committed.decision || committed.decisionSha256 !== hash(rawDecision))
    throw Error('恢复安排持久保存未确认，请重新读取');
  await readSelected();
  return receipt(committed.decision, committed.decisionSha256);
}
