import { MessageContentSchema, type SessionGoalMessage } from '@lody/shared';
import type { RestoredSessionSnapshot } from './doc';

function goalBudget(goal: SessionGoalMessage) {
  const limit = goal.tokenBudget, used = goal.tokensUsed;
  if ((limit != null && (!Number.isFinite(limit) || limit < 0)) ||
      (used !== undefined && (!Number.isFinite(used) || used < 0))) {
    return { kind: 'invalid' as const, transfer: 'unsupported' as const };
  }
  if (limit === undefined) return { kind: 'unspecified' as const, transfer: 'requires-review' as const };
  if (limit === null) return { kind: 'unlimited' as const, tokensUsed: used ?? null, transfer: 'explicit-new-goal' as const };
  // The current goal-control protocol cannot set a remaining budget on a new native goal.
  return { kind: 'finite' as const, limit, tokensUsed: used ?? null,
    remaining: used === undefined ? null : Math.max(0, limit - used), transfer: 'unsupported' as const };
}

/** A private recovery index, not authorization to requeue an old input or resume native work. */
export function restoredExecutionReview(snapshot: RestoredSessionSnapshot) {
  if (snapshot.sessionId !== snapshot.metadata.id) throw new Error('Restored review session ownership does not match');
  const parsed = snapshot.goal === undefined ? undefined : MessageContentSchema.safeParse(snapshot.goal);
  const goal = parsed?.success && parsed.data.type === 'goal' ? parsed.data : undefined;
  return {
    sessionId: snapshot.sessionId,
    userId: snapshot.metadata.userId,
    machineId: snapshot.metadata.machineId,
    automaticReplayAllowed: false as const,
    pendingInputs: snapshot.pendingUserIds.map(inputId => ({ inputId, delivery: 'unknown' as const, continuation: 'explicit-new-input' as const })),
    queuedInputs: snapshot.queued.map(item => ({ queueId: item.$cid,
      ...(item.userTurnId ? { inputId: item.userTurnId } : {}),
      ...(item.operationId ? { operationId: item.operationId } : {}),
      ownerMatches: item.userId === snapshot.metadata.userId,
      continuation: 'explicit-new-input' as const })),
    unfinishedAssistantIds: [...snapshot.unfinishedAssistantIds],
    goal: snapshot.goal === undefined ? null : goal ? {
      state: 'retained' as const, sourceStatus: goal.status, sourceThreadId: goal.threadId,
      nativeResumeAllowed: false as const,
      continuation: ['complete', 'cleared'].includes(goal.status) ? 'history-only' as const : 'explicit-new-goal' as const,
      budget: goalBudget(goal),
    } : { state: 'unreadable' as const, nativeResumeAllowed: false as const, continuation: 'requires-review' as const },
  };
}
