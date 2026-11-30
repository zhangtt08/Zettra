import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { InboxSqlite } from './sqlite';

const PRIVATE_BODY = 'PRIVATE-BODY-never-escapes';
const insert = (db: Database.Database, workspaceId: string, sessionId: string, flags: { paused?: boolean; blocked?: boolean; exec?: string | null; input?: string | null }) =>
  db
    .prepare(
      'INSERT INTO inbox_sessions (workspace_id, session_id, user_id, revision, paused, blocked, active_execution, active_input, config_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
    )
    .run(workspaceId, sessionId, 'user-1', 0, flags.paused ? 1 : 0, flags.blocked ? 1 : 0, flags.exec ?? null, flags.input ?? null, JSON.stringify({ prompt: PRIVATE_BODY }));

const open = (workspaceId: string) => {
  const db = new Database(':memory:');
  InboxSqlite.migrate(db);
  return { db, inbox: new InboxSqlite(db) };
};

const ACTIVITY_SQL = 'SELECT session_id, user_id, paused, blocked, active_execution, active_input FROM inbox_sessions WHERE workspace_id=? AND (paused=1 OR blocked=1 OR active_execution IS NOT NULL) ORDER BY session_id, user_id';

describe('Inbox durable activity bulk read for the session activity index', () => {
  it('reports each durable flag and skips sessions with no activity', () => {
    const { db, inbox } = open('w1');
    insert(db, 'w1', 's-idle', {});
    insert(db, 'w1', 's-paused', { paused: true });
    insert(db, 'w1', 's-blocked', { blocked: true });
    insert(db, 'w1', 's-running', { exec: 'exec-1', input: 'inbox:exec-1' });
    const rows = inbox.activityStates('w1');
    expect(rows.map((row) => row.sessionId)).toEqual(['s-blocked', 's-paused', 's-running']);
    expect(rows.find((row) => row.sessionId === 's-running')).toMatchObject({ activeExecution: 'exec-1', activeInput: 'inbox:exec-1', blocked: false, paused: false });
    expect(rows.find((row) => row.sessionId === 's-blocked')!.blocked).toBe(true);
    expect(rows.find((row) => row.sessionId === 's-paused')!.paused).toBe(true);
    db.close();
  });

  it('stays inside the requested workspace', () => {
    const { db, inbox } = open('w1');
    insert(db, 'w1', 'mine', { exec: 'e' });
    insert(db, 'other-workspace', 'theirs', { blocked: true });
    expect(inbox.activityStates('w1').map((row) => row.sessionId)).toEqual(['mine']);
    expect(inbox.activityStates('nobody').length).toBe(0);
    db.close();
  });

  it('exposes identifiers only: the stored config_json never reaches the caller', () => {
    const { db, inbox } = open('w1');
    insert(db, 'w1', 's1', { exec: 'e1', input: 'inbox:e1' });
    const rows = inbox.activityStates('w1');
    expect(JSON.stringify(rows).includes(PRIVATE_BODY)).toBe(false);
    for (const row of rows) expect(Object.keys(row).sort()).toEqual(['activeExecution', 'activeInput', 'blocked', 'paused', 'sessionId', 'userId']);
    db.close();
  });

  it('measures which index really serves the activity query: the composite primary key already does', () => {
    const { db } = open('w1');
    for (let i = 0; i < 240; i += 1) insert(db, 'w1', `session-${String(i).padStart(4, '0')}`, {});
    db.prepare('UPDATE inbox_sessions SET active_execution=?, active_input=? WHERE session_id=?').run('e7', 'inbox:e7', 'session-0007');
    db.prepare('UPDATE inbox_sessions SET blocked=1 WHERE session_id=?').run('session-0131');
    const plan = (db.prepare(`EXPLAIN QUERY PLAN ${ACTIVITY_SQL}`).all('w1') as { detail: string }[]).map((row) => row.detail).join(' | ');
    // A dedicated (workspace_id, paused, blocked, active_execution) index was tried first: it produced the same
    // plan, because the primary key already seeks by workspace_id, so it was dropped rather than kept as write cost.
    expect(plan).toMatch(/SEARCH inbox_sessions USING INDEX sqlite_autoindex_inbox_sessions_1 \(workspace_id=\?\)/);
    expect(plan).not.toMatch(/SCAN inbox_sessions/);
    db.close();
  });
});
