import { Effect, Layer } from 'effect';
import { ExecutionJournal } from '../inbox/execution-owner';
import { INBOX_INLINE_MEMBERS } from '../inbox/model';
import { windowsJobPattern } from '../inbox/recovery';
import type { InboxSqlite } from '../inbox/sqlite';

export const executionJournalLayer = (sql: InboxSqlite) => {
  const job = process.platform === 'win32' && process.env.LODY_DESKTOP_NATIVE_CONFIG === '1'
    ? process.env.ZETTRA_OWNED_JOB
    : undefined;
  const io = <A>(f: () => A) => Effect.try({ try: f, catch: (cause) => cause });
  return Layer.succeed(ExecutionJournal, {
    record: (i, id, identity) => io(() => sql.registerResources(i, id, identity)),
    confirm: (i, id) => io(() => sql.confirmReleased(i, id)),
    members: (batch) => io(() => sql.members(batch, 0, INBOX_INLINE_MEMBERS)),
    identity: (roots, complete) => ({
      platform: process.platform,
      roots: [...new Set([process.pid, ...roots])],
      complete,
      ...(job && windowsJobPattern.test(job) ? { windowsJob: job } : {}),
    }),
  });
};
