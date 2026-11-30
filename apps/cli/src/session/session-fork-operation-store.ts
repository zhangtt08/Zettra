import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { mkdir, readdir, readFile, rename, rm, writeFile, lstat, realpath } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { AgentConfigCliTypeSchema, ProjectRefSchema, type SessionId } from '@lody/shared';
import { getLodyDataDir } from '@lody/shared/node/installation-profile';

/**
 * Machine-local discovery index for in-flight worktree-fork operations.
 *
 * A preparing fork target deliberately publishes no Session meta until its final
 * commit (half-finished sessions must stay invisible), so the repo meta index
 * cannot answer "which forks were interrupted by a restart". Without this store
 * the only way to find them is opening every historical Session Doc — each open
 * joins the doc's room and pulls its stream, which stalls startup and hammers
 * the Streams backend once a workspace accumulates thousands of sessions
 * (see ../lib/loro/AGENTS.md).
 *
 * Fork compensation must run at startup, before any same-target retry can
 * arrive — a retry that adopts a crashed saga's worktree would inherit a stale
 * captured HEAD. Three disciplines make recovery race-safe:
 *
 * 1. `withForkOperationLock` serializes accept/saga-finalize/recovery per
 *    target session, and recovery RE-READS the marker inside the lock — acting
 *    on the directory-listing snapshot would roll back a fork that a retry just
 *    restarted.
 * 2. Process liveness comes from the service's in-memory active-operation set,
 *    not timestamps — clock skew or a NaN `createdAt` can never make a live
 *    operation look interrupted (or hide an interrupted one forever).
 * 3. Terminal state is judged from the target doc itself, with the same
 *    criteria the client's PendingWorktreeForkObserver uses (a failed receipt,
 *    or a cleared flag plus the cloned history's origin notice) — never from
 *    the meta record, whose write is not flush-atomic with the doc's. The saga
 *    commits doc writes first and publishes meta last so a durable
 *    `acpSessionId` implies the doc writes are durable too. A crash in that
 *    gap (doc landed, meta missing) is repaired by republishing meta from the
 *    marker — which is why the marker carries `title`, `branchName` (recorded
 *    by the saga once git answers), and the cleanup payload.
 *
 * The cleanup payload mirrors everything `SessionManager.cleanupForkWorktree`
 * needs, so recovery never opens the SOURCE doc either.
 *
 * Write lifecycle (fail-closed): the accept path records a marker BEFORE it
 * persists the target doc's `forkOperation`, so any durable preparing operation
 * always has a marker; the saga clears the marker after its final
 * commit/rollback persists.
 *
 * Known boundary: markers from another workspace or a former machine identity
 * are skipped (never deleted) — a workspace deletion or machine-id change
 * leaves the file behind. They are tiny and bounded by fork count; reclaiming
 * them safely needs owner confirmation we don't have locally.
 *
 * Storage is one JSON file per target session under `~/.lody/session-fork-operations/` (dir 0o700),
 * atomic tmp+rename writes (0o600), strict schema, unreadable entries skipped.
 */

const SESSION_FORK_OPERATION_MARKER_VERSION = 1;

const SessionForkOperationCleanupSchema = z
  .object({
    project: ProjectRefSchema,
    repoFullName: z.string().min(1).optional(),
    branch: z.string().min(1).optional(),
    workdir: z.string().min(1).optional(),
    requesterUserId: z.string().min(1),
    agentConfigId: z.string().min(1),
    cliType: AgentConfigCliTypeSchema,
    agentType: z.string().min(1),
  })
  .strict();

const SessionForkOperationMarkerSchema = z
  .object({
    version: z.literal(SESSION_FORK_OPERATION_MARKER_VERSION),
    workspaceId: z.string().min(1),
    machineId: z.string().min(1),
    targetSessionId: z.string().min(1),
    operationId: z.string().min(1),
    /** Diagnostic only — never a liveness input (see header). */
    createdAt: z.string().min(1),
    /** Target session title, for republishing meta after a mid-commit crash. */
    title: z.string().min(1),
    /** History backend selected by the source session, for crash-safe target repair. */
    historyBackend: z.enum(['loro', 'roost']).optional(),
    /**
     * The worktree's real branch name, recorded by the saga once git answers.
     * Absent on markers whose saga never reached the commit block.
     */
    branchName: z.string().min(1).optional(),
    cleanup: SessionForkOperationCleanupSchema,
  })
  .strict();

export type SessionForkOperationCleanup = z.infer<typeof SessionForkOperationCleanupSchema>;
export type SessionForkOperationMarker = z.infer<typeof SessionForkOperationMarkerSchema>;

export type SessionForkOperationStore = {
  record(marker: SessionForkOperationMarker): Promise<void>;
  read(targetSessionId: SessionId): Promise<SessionForkOperationMarker | null>;
  clear(targetSessionId: SessionId): Promise<void>;
  list(): Promise<SessionForkOperationMarker[]>;
};

function getStoreRoot(): string {
  return path.join(getLodyDataDir(), 'session-fork-operations');
}

function getMarkerPath(targetSessionId: SessionId): string {
  const key = createHash('sha256').update(targetSessionId).digest('hex');
  return path.join(getStoreRoot(), `${key}.json`);
}

export type RestoredForkMarkerSnapshot = {
  root: string;
  exists: boolean;
  files: Array<{ name: string; sha256: string; base64: string; marker?: SessionForkOperationMarker }>;
};

/** Strict read for an authenticated separate-stage owner, never the live recovery scanner. */
export async function inspectRestoredForkMarkers(scope: {
  workspaceIds: readonly string[]; machineId: string; userId: string;
}): Promise<RestoredForkMarkerSnapshot> {
  const root = getStoreRoot();
  if (!path.isAbsolute(root)) throw new Error('Restored fork markers need an absolute data root');
  try {
    const stat = await lstat(root);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Restored fork marker directory is not independent');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { root, exists: false, files: [] };
    throw error;
  }
  const workspaces = new Set(scope.workspaceIds), files: RestoredForkMarkerSnapshot['files'] = [];
  let bytes = 0;
  for (const name of (await readdir(root)).sort()) {
    const stat = await lstat(path.join(root, name));
    const active = /^[a-f0-9]{64}\.json$/.test(name);
    const temporary = /^[a-f0-9]{64}\.json\.\d+\.[a-f0-9-]{36}\.tmp$/.test(name);
    if ((!active && !temporary) || !stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) throw new Error('Restored fork marker has an unsupported name or file identity');
    bytes += stat.size;
    if (stat.size > 1024 * 1024 || bytes > 32 * 1024 * 1024) throw new Error('Restored fork marker index exceeds its bounded inspection size');
    const raw = await readFile(path.join(root, name));
    if (raw.byteLength !== stat.size) throw new Error('Fork marker changed during restore inspection');
    const file: RestoredForkMarkerSnapshot['files'][number] = { name, sha256: createHash('sha256').update(raw).digest('hex'), base64: raw.toString('base64') };
    if (active) {
      const marker = SessionForkOperationMarkerSchema.parse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw)));
      z.string().uuid().parse(marker.targetSessionId);
      if (path.basename(getMarkerPath(marker.targetSessionId as SessionId)) !== name || !workspaces.has(marker.workspaceId) || marker.machineId !== scope.machineId || marker.cleanup.requesterUserId !== scope.userId) throw new Error('Restored fork marker ownership does not match the catalog');
      file.marker = marker;
    }
    // Interrupted temporary writes are preserved verbatim but never treated as accepted work.
    files.push(file);
  }
  return { root, exists: true, files };
}

/** Target docs must already be preserved, retired and reopened under the same stage Host lease. */
export async function quarantineRestoredForkMarkers(
  snapshot: RestoredForkMarkerSnapshot,
  destination: string,
  scope: { workspaceIds: readonly string[]; machineId: string; userId: string }
): Promise<{ markers: number; files: number; directory?: string }> {
  if (snapshot.root !== getStoreRoot() || !path.isAbsolute(destination)) throw new Error('Fork marker quarantine does not belong to the staged data root');
  const relative = path.relative(path.dirname(snapshot.root), destination).split(path.sep).join('/');
  if (!/^desktop-restore-records\/[a-f0-9-]{36}\/fork-markers$/.test(relative)) throw new Error('Fork marker quarantine needs its private restore record directory');
  const recordId = z.string().uuid().parse(relative.split('/')[1]);
  if (!isDeepStrictEqual(snapshot, await inspectRestoredForkMarkers(scope))) throw new Error('Fork markers changed during restore preparation');
  if (!snapshot.exists) return { markers: 0, files: 0 };
  const data = await realpath(path.dirname(snapshot.root));
  const parent = path.dirname(destination), expected = path.join(data, 'desktop-restore-records', recordId);
  if ((await lstat(parent)).isSymbolicLink() || (await realpath(parent)).toLowerCase() !== expected.toLowerCase()) throw new Error('Fork marker recovery directory is not independent');
  await mkdir(destination, { mode: 0o700 }); // Exclusive claim; preserve any prior partial quarantine.
  const directory = path.join(destination, 'queue');
  await rename(snapshot.root, directory);
  if ((await inspectRestoredForkMarkers(scope)).exists) throw new Error('Old fork marker queue is still active');
  for (const file of snapshot.files) if (createHash('sha256').update(await readFile(path.join(directory, file.name))).digest('hex') !== file.sha256) throw new Error('Quarantined fork evidence does not match its preserved snapshot');
  return { markers: snapshot.files.filter(file => file.marker).length, files: snapshot.files.length, directory };
}

function readMarkerFile(markerPath: string): Promise<SessionForkOperationMarker | null> {
  return readFile(markerPath, 'utf8')
    .then((content) => {
      const parsed = SessionForkOperationMarkerSchema.safeParse(JSON.parse(content) as unknown);
      return parsed.success ? parsed.data : null;
    })
    .catch(() => null);
}

export function createFileSessionForkOperationStore(): SessionForkOperationStore {
  return {
    async record(marker) {
      const markerPath = getMarkerPath(marker.targetSessionId as SessionId);
      await mkdir(path.dirname(markerPath), { recursive: true, mode: 0o700 });
      const temporaryPath = `${markerPath}.${process.pid}.${randomUUID()}.tmp`;
      await writeFile(temporaryPath, `${JSON.stringify(marker)}\n`, {
        encoding: 'utf8',
        mode: 0o600,
      });
      await rename(temporaryPath, markerPath);
    },

    async read(targetSessionId) {
      return await readMarkerFile(getMarkerPath(targetSessionId));
    },

    async clear(targetSessionId) {
      await rm(getMarkerPath(targetSessionId), { force: true });
    },

    async list() {
      let entries: string[];
      try {
        entries = await readdir(getStoreRoot());
      } catch {
        return [];
      }
      const markers: SessionForkOperationMarker[] = [];
      for (const entry of entries) {
        if (!entry.endsWith('.json')) {
          continue;
        }
        const marker = await readMarkerFile(path.join(getStoreRoot(), entry));
        if (marker) {
          markers.push(marker);
        }
      }
      return markers;
    },
  };
}

/**
 * Serializes marker read-check-act sequences per fork target within this
 * process.
 * Accept, saga finalize, and startup recovery all mutate the same marker/doc
 * pair for a target; the lock plus an under-lock re-read is what keeps a
 * same-target retry from being rolled back as "interrupted".
 */
const forkOperationLocks = new Map<string, Promise<unknown>>();

export async function withForkOperationLock<T>(
  targetSessionId: SessionId,
  fn: () => Promise<T>
): Promise<T> {
  const previous = forkOperationLocks.get(targetSessionId) ?? Promise.resolve();
  const run = previous.then(fn);
  const tail = run.then(
    () => undefined,
    () => undefined
  );
  forkOperationLocks.set(targetSessionId, tail);
  try {
    return await run;
  } finally {
    if (forkOperationLocks.get(targetSessionId) === tail) {
      forkOperationLocks.delete(targetSessionId);
    }
  }
}
