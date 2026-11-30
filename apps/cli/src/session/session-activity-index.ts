// Verifiable active-state index: one payload that says which sessions hold activity and which authority says so.
// Identifiers and states only — never message bodies, prompts, file paths or transcript content.
export type ActivitySource = 'liveTurnContext' | 'inboxRow' | 'sessionMeta';
export type ActivityState = 'running' | 'blocked' | 'paused';
export type ActivityAuthority = 'live' | 'durable' | 'metadata';

export interface SessionActivitySignals {
  sessionId: string;
  workspaceId?: string;
  configId?: string;
  projectId?: string;
  live?: { turnId?: string; sinceMs?: number; identityAvailable: boolean };
  inbox?: { paused?: boolean; blocked?: boolean; activeExecution?: string | null; activeInput?: string | null; unreleasedResources?: boolean };
  metaType?: string;
}

export interface SessionActivityRow {
  sessionId: string;
  workspaceId?: string;
  configId?: string;
  projectId?: string;
  state: ActivityState;
  sources: ActivitySource[];
  authority: ActivityAuthority;
  turnId?: string;
  inputId?: string;
  executionId?: string;
  sinceMs?: number;
  inconsistent?: true;
  conflict?: Partial<Record<ActivitySource, string>>;
  reason?: string;
}

export interface SessionActivityIndex {
  asOf: string;
  revision: number;
  rows: SessionActivityRow[];
}

const STATE_BY_INBOX = (row: NonNullable<SessionActivitySignals['inbox']>): ActivityState | undefined =>
  row.blocked ? 'blocked' : row.unreleasedResources ? 'blocked' : row.activeExecution ? 'running' : row.paused ? 'paused' : undefined;

/** Fold the live and the durable authority into one signal set per session. */
export function mergeActivitySignals(
  live: readonly { sessionId: string; turnId?: string; identityAvailable: boolean }[],
  durable: readonly { sessionId: string; userId: string; paused: boolean; blocked: boolean; activeExecution: string | null; activeInput: string | null }[]
): SessionActivitySignals[] {
  const bySession = new Map<string, SessionActivitySignals>();
  for (const row of live) {
    bySession.set(row.sessionId, { sessionId: row.sessionId, live: { turnId: row.turnId, identityAvailable: row.identityAvailable } });
  }
  for (const row of durable) {
    const inbox = { paused: row.paused, blocked: row.blocked, activeExecution: row.activeExecution, activeInput: row.activeInput };
    const existing = bySession.get(row.sessionId);
    if (existing) existing.inbox = inbox;
    else bySession.set(row.sessionId, { sessionId: row.sessionId, inbox });
  }
  return [...bySession.values()];
}

export function buildSessionActivityIndex(
  signals: readonly SessionActivitySignals[],
  clock: { asOf: string; revision: number } = { asOf: new Date().toISOString(), revision: 0 }
): SessionActivityIndex {
  const rows: SessionActivityRow[] = [];
  for (const signal of signals) {
    const found: { state: ActivityState; source: ActivitySource; authority: ActivityAuthority }[] = [];
    if (signal.live) {
      found.push({
        state: signal.live.identityAvailable ? 'running' : 'blocked',
        source: 'liveTurnContext',
        authority: 'live',
      });
    }
    const inboxState = signal.inbox ? STATE_BY_INBOX(signal.inbox) : undefined;
    if (inboxState) found.push({ state: inboxState, source: 'inboxRow', authority: 'durable' });
    if (signal.metaType && signal.metaType !== 'idle') found.push({ state: 'running', source: 'sessionMeta', authority: 'metadata' });
    if (found.length === 0) continue;

    const states = new Set(found.map((entry) => entry.state));
    const strongest = found.find((entry) => entry.authority === 'live') ?? found.find((entry) => entry.authority === 'durable') ?? found[0]!;
    const row: SessionActivityRow = {
      sessionId: signal.sessionId,
      state: strongest.state,
      sources: found.map((entry) => entry.source),
      authority: strongest.authority,
    };
    if (signal.workspaceId) row.workspaceId = signal.workspaceId;
    if (signal.configId) row.configId = signal.configId;
    if (signal.projectId) row.projectId = signal.projectId;
    if (signal.live?.turnId) row.turnId = signal.live.turnId;
    if (typeof signal.live?.sinceMs === 'number') row.sinceMs = signal.live.sinceMs;
    if (signal.inbox?.activeExecution) row.executionId = signal.inbox.activeExecution;
    if (signal.inbox?.activeInput) row.inputId = signal.inbox.activeInput;
    if (states.size > 1) {
      row.inconsistent = true;
      row.conflict = Object.fromEntries(found.map((entry) => [entry.source, entry.state]));
      row.reason = 'sources-disagree';
    }
    if (signal.live && signal.live.identityAvailable === false) {
      row.reason = row.inconsistent ? 'sources-disagree; live-identity-unavailable' : 'live-identity-unavailable';
    }
    rows.push(row);
  }
  rows.sort((a, b) => (a.sessionId < b.sessionId ? -1 : a.sessionId > b.sessionId ? 1 : 0));
  return { asOf: clock.asOf, revision: clock.revision, rows };
}
