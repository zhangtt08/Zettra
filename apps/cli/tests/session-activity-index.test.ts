import { describe, expect, it } from 'vitest';
import { buildSessionActivityIndex, mergeActivitySignals, type SessionActivitySignals } from '../src/session/session-activity-index';

const clock = { asOf: '2026-11-01T00:00:00.000Z', revision: 7 };
const row = (signals: SessionActivitySignals[]) => buildSessionActivityIndex(signals, clock).rows;

describe('session activity index', () => {
  it('reports the live turn context as the authoritative running row', () => {
    const [only] = row([{ sessionId: 'A', workspaceId: 'w1', configId: 'cfg', live: { turnId: 't1', sinceMs: 4200, identityAvailable: true } }]);
    expect(only).toMatchObject({ sessionId: 'A', state: 'running', authority: 'live', turnId: 't1', sinceMs: 4200 });
    expect(only!.sources).toEqual(['liveTurnContext']);
  });

  it('keeps durable inbox states visible when nothing is live', () => {
    const rows = row([
      { sessionId: 'B', inbox: { blocked: true, activeExecution: 'e1' } },
      { sessionId: 'C', inbox: { paused: true } },
      { sessionId: 'D', inbox: { unreleasedResources: true, activeExecution: 'e2' } },
    ]);
    expect(rows.map((r) => [r.sessionId, r.state, r.authority])).toEqual([['B', 'blocked', 'durable'], ['C', 'paused', 'durable'], ['D', 'blocked', 'durable']]);
    expect(rows[0]!.executionId).toBe('e1');
  });

  it('is empty for an all-idle profile and never invents a row', () => {
    expect(row([
      { sessionId: 'E', metaType: 'idle' },
      { sessionId: 'F', inbox: { paused: false, blocked: false, activeExecution: null, activeInput: null } },
    ])).toEqual([]);
  });

  it('reports disagreeing authorities as inconsistent instead of choosing one silently', () => {
    const [r] = row([{ sessionId: 'G', metaType: 'running', live: { turnId: 't9', identityAvailable: true }, inbox: { blocked: true } }]);
    expect(r!.inconsistent).toBe(true);
    expect(r!.reason).toBe('sources-disagree');
    expect(r!.state).toBe('running');
    expect(r!.authority).toBe('live');
    expect(r!.conflict).toMatchObject({ liveTurnContext: 'running', inboxRow: 'blocked', sessionMeta: 'running' });
  });

  it('turns a missing live identity into a blocked row rather than throwing the index away', () => {
    const [r] = row([{ sessionId: 'H', live: { turnId: 't0', identityAvailable: false } }]);
    expect(r!.state).toBe('blocked');
    expect(r!.reason).toBe('live-identity-unavailable');
  });

  it('exposes identifiers only: no transcript-shaped key and no long text anywhere in the payload', () => {
    const index = buildSessionActivityIndex([{
      sessionId: 'I', workspaceId: 'w', configId: 'c', projectId: 'p',
      live: { turnId: 'very-long-turn-id-which-is-still-an-identifier-not-body-text-0123456789abcdef', identityAvailable: true },
      inbox: { activeInput: 'inbox:execution-id-0123456789abcdef' },
      metaType: 'running',
    }], clock);
    const text = JSON.stringify(index);
    expect(/"(text|prompt|content|body|transcript|draft)"/.test(text)).toBe(false);
    for (const value of [...index.rows, index].flatMap((entry) => Object.values(entry as Record<string, unknown>)).filter((v): v is string => typeof v === 'string')) {
      expect(value.length, value.slice(0, 24)).toBeLessThanOrEqual(80);
    }
  });

  it('is deterministic: the same signals give the same ordered rows for two reads', () => {
    const signals: SessionActivitySignals[] = [{ sessionId: 'Z', live: { identityAvailable: true } }, { sessionId: 'Y', inbox: { blocked: true } }];
    expect(row(signals).map((r) => r.sessionId)).toEqual(['Y', 'Z']);
    expect(buildSessionActivityIndex(signals, clock)).toEqual(buildSessionActivityIndex(signals, clock));
    expect(buildSessionActivityIndex(signals, clock).asOf).toBe('2026-11-01T00:00:00.000Z');
    expect(buildSessionActivityIndex(signals, clock).revision).toBe(7);
  });
});
describe('mergeActivitySignals', () => {
  it('folds both authorities onto one session without inventing a second row', () => {
    const signals = mergeActivitySignals(
      [{ sessionId: 'A', turnId: 't1', identityAvailable: true }],
      [{ sessionId: 'A', userId: 'u', paused: false, blocked: true, activeExecution: 'e1', activeInput: null }]
    );
    expect(signals.length).toBe(1);
    expect(signals[0]).toMatchObject({ sessionId: 'A', live: { turnId: 't1' }, inbox: { blocked: true, activeExecution: 'e1' } });
  });

  it('surfaces a live/durable disagreement through the index as inconsistent', () => {
    const rows = buildSessionActivityIndex(
      mergeActivitySignals(
        [{ sessionId: 'B', turnId: 't2', identityAvailable: true }],
        [{ sessionId: 'B', userId: 'u', paused: true, blocked: false, activeExecution: null, activeInput: null }]
      )
    ).rows;
    expect(rows.length).toBe(1);
    expect(rows[0]).toMatchObject({ sessionId: 'B', inconsistent: true, authority: 'live', state: 'running' });
    expect(rows[0]!.sources).toEqual(expect.arrayContaining(['liveTurnContext', 'inboxRow']));
  });

  it('keeps a durable-only session visible with authority durable', () => {
    const rows = buildSessionActivityIndex(
      mergeActivitySignals([], [{ sessionId: 'C', userId: 'u', paused: false, blocked: true, activeExecution: 'e9', activeInput: 'inbox:e9' }])
    ).rows;
    expect(rows).toMatchObject([{ sessionId: 'C', state: 'blocked', authority: 'durable', executionId: 'e9', inputId: 'inbox:e9' }]);
  });
});