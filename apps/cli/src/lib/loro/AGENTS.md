# apps/cli/src/lib/loro — Loro repo/runtime layer

`CLAUDE.md` is a symlink to this file. Edit `AGENTS.md` only.

## Mirrors over synced docs tolerate unknown root keys

Synced Mirrors use `ignoreUnknownProperties: true`; unknown roots must not block writes.
Test: `packages/shared/tests/session-doc-forward-compat.test.ts`.

SessionDocument Mirror is control-only. HistoryWriter writes; SessionData reads.
`session-agent-writes.ts` uses shared planners, never UI ports or a second writer.
Replacement rules: [shared](../../../../../packages/shared/AGENTS.md#session-history).

## Opening a doc pulls its stream

`getOrCreateSessionDoc()` joins and pulls its room at `SessionDocument.init()`;
the manager cache retains it until `cleanSessionDoc`. Opening is not a cheap read.

Rules:

- Renderer metadata is imported into the meta Flock with no transport; the
  metadata live monitor must start at repo init (`ready()`), or
  `getDocMeta` stays stale and dispatch misses `latestUserMsgId`.
- Never open every room from `listAliveRoomIds` or another workspace-wide
  enumeration: historical rooms flood startup and Streams.
- Bulk/startup/recovery scans must first filter to candidates through indexes
  that do not join rooms: `repo.getDocMeta(roomId)` meta records, the `e/`
  existence index (`lib/loro/repo-existence.ts`), or a purpose-built local index
  (example: `session/session-fork-operation-store.ts`). Open docs only for the
  filtered candidates, under a concurrency bound (`mapWithConcurrency`, 4).
- Inspection cleanup requires sole ownership: the shared cache has **no refcounting**.
  `cleanSessionDoc`/`destroy` disposes all holders, and `watchedSessions` blocks
  re-subscription. Otherwise leave the doc cached. Never directly unload a live
  wrapper (`SessionDocument.destroy` owns its binding), or write teardown status/meta
  for hidden docs such as unfinished fork targets.

Room enumeration follows the metadata activation index: `../../session/AGENTS.md`.

`getOrCreateSessionDoc(..., { skipAutoRead: true })` affects only newly initialized
wrappers. Use it for observation in an isolated command manager, never to change
a cached execution wrapper's policy. Read-only release must preserve status;
see [observe scopes](../../commands/session-observe-runtime.ts).

`offlineMaintenance` requires sole staged ownership, never a live wrapper.
Preserve exact pending turns in digest-bound records before retirement, never
indexes/summaries. Use canonical backends/manager cleanup and reopen to verify;
no startup, activation or replay. Staged plans bind source/prior digests and retry IDs; retain delivery/budget evidence. Machine
retirement uses canonical Flock deletion, never executors. Relocate only
registered archived worktrees; preserve legacy/Flock rows and opaque JSON without
resolving source directories.

## Streams cursors are replica-bound

Daemon/commands share `repo.sqlite3`, not replicas: Meta/Flock cursors use `createRepoStreamsPersistence`, LoroDoc cursors from
`createDocumentRemoteCursorStore` (shared rows: daemon only). No shared
`remoteCursorStore` or schedule-only `onPersist*`. Test:
`tests/cli-streams-replica-checkpoints.test.ts`.

## Shared ACP runtime config contains no secrets

`SessionDocument.applyAcpRuntimeConfigPatch` is the durable boundary for the
workspace-shared runtime baseline. It must remove every option id matched by
`isSensitiveAcpConfigOptionId`, even when an upstream caller already filtered the
ACP response; otherwise a future agent can persist and broadcast credential-like
selector values to collaborators.

## Presence is ephemeral and partitioned by origin

Read [presence contracts](../../../../../.agents/docs/cli-lib-loro-presence.md) before changes:
origin stores and session ownership. Intent: `specs/loro-ephemeral-presence-channel.md`.

The workspace's ONE serial queue carries machine heartbeats. Publish only from a
timer, lifecycle transition or navigation; never stream/progress/chunk callbacks.
Bound every field in shared presence schemas. Same-key coalescing does not bound
distinct keys or in-flight writes; `(phase, detail)` dedupe is not a rate limit.
Safe fields only; barriers are not exact heartbeat/peer receipts. Joined/close
does not prove fresh delivery/POST cleanup. Never write periodic doc-meta lastSeen or
lastRunningSeen; write meta timestamps only at status transitions. MachineMeta.lastSeen
is retired even at registration. Online checks use presence; null from
getOnlineMachineIds means unknown, never offline.

`session-active-presence.ts` owns native Turn leases, Clock heartbeats and latched
stall signals. Only its lease release clears presence; incidental lifecycle clears
cannot retire a Turn. Its Legacy entry owns execution/analytics. Intent:
`specs/session-initialization-deadline.md`.

`workspace-presence.ts` owns Scopes; `presence-replica.ts` is synchronous.
Only Legacy entries execute. No kernel Promise/timers,
extra runtime or POST/SSE queue. Failed release retains work/Cause/owner and
fences its generations; the registry retires it, never blocking the workspace.
Close joins completion. Revoke preserves local
production. CLI owns registry/token Scopes; workspace token users share one kernel.
`platform/presence.ts` uses the published SDK native entry.

## Device resources use `machine-monitor.ts`

Local renderer observer/snapshot state crosses protocol-v6 `machine-monitor` frames
and MUST sample without a cloud transport. Cloud observers/snapshots attach only after
the authorized remote bridge attaches, and detach on offline/revocation. Sampling is
observer-lease driven; never start OS probes permanently or persist snapshots.

## Catalog readers

Share Promise Repo; close readers first. Timeouts end waiters.
Retry baseline errors in-place. Role writes confirm remote sync.

## Machine Flock writes for this machine are local-first

After `repo.flush()`, call `LoroDocumentManager.markMachineFlockDocDirty(...)` (or use
the manager as sync scheduler); never await `handle.syncOnce()` in user/RPC paths. `machine-flock-sync-coordinator.ts` owns the live room, dirty
state, and exponential retry; request-scoped `syncOnce()` failures must not make local
project add/update flows fail after the local write is durable.

## Durable commands are scanned, not evented

`machine-flock-command-watcher.ts` owns the machine's durable COMMAND subscription
(archive/delete/delete-local-project/provider-setup), separately from the sync
coordinator's write room. Flock rows are durable, so reconnect correctness is
SCAN-based: every authoritative join rescans every queue, and join or initial-sync
failures retry with bounded backoff. Events are only low-latency wakeups and carry
`authoritative`, which gates provider setup — a stale local setup row must not outrun
a remote cancellation. Route both the event and rejoin paths through
`MessageHandler.rescanMachineCommands`; a family wired to only one of them fails
silently, because its queue stops draining. Room-status recovery uses the shared
`isRecoverableStreamsRoomStatus` ('detached' is never recoverable). Local project
removal rules live in [../AGENTS.md](../AGENTS.md).

## Streams recovery has TWO signals and they must not be recombined

`connection-recovery.ts` keeps `onStreamsOnline` cheap and unthrottled on every
health rising edge: release parked dirty Machine Flock docs (no own retry timer)
and automation queues. `onMetaRoomSynced` waits for meta catch-up, then fans out
the O(rooms) index scan at most once per `LODY_LORO_META_SYNCED_MIN_INTERVAL_MS`
(30s). Defer, never drop: bootstrap is the only retry after reconcile throws.
Only a real meta-room outage skips this floor; transport flaps do not. Health
shorter than `LODY_LORO_HEALTH_STABILITY_WINDOW_MS` (5s) charges a failed recovery
attempt instead of resetting backoff; `force` cannot clear that history.
Regression: `tests/reconnect-storm-repro.test.ts`.
