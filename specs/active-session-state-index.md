# Active session state index

Status: landed (2026-11-03)
Translation: current

[中文](active-session-state-index.zh.md)

Delivery-list line 12 asks for long-history behaviour plus "an extensible verifiable active-state
index". The history half is measured (81 sessions / 208 stored turns restart in 1.4 s with no
history fan-out, `schedule-retention-v0250-9.json`). The index half does not exist. This spec
records what was audited, what the contract should be, and what must be true before the line can be
checked. It does not describe shipped behaviour.

## What exists today (audited, with locations)

Four different things currently mean "this session is active", and none of them can be asked in bulk:

- `meta.status.type` in the session document, values `running` / `initializing` /
  `requestPermission` / `idle` (`packages/shared/src/schema.ts:132-135`). `chatList` carries it per
  session after reading every document (`apps/cli/src/agent-studio-client.ts:782-787`).
- The authoritative live turn context, `getActiveInvocationContext(sessionId)`
  (`apps/cli/src/session/session-execution-service.ts:5193`), backed by the in-memory map
  `turnRuntimeBySession` (`:1016`). Its RPC is `session/get-active-invocation-context` with a
  single-session parameter (`packages/shared/src/local-machine-rpc.ts:175`). There is no bulk
  variant, and nothing survives a process restart.
- Per-turn status written into the stored row (`setDispatchProcessing`,
  `session-execution-service.ts:5204-5217`), surfaced to callers as `AGENT_STUDIO_SESSION_BUSY`
  ("当前 Agent 仍在执行", `agent-studio-client.ts:554-568`) and re-derived by the UI from polled
  `chatRead` pages (`desktop/agent-studio/ui/app.js:663-670`).
- `inbox_sessions` columns `paused` / `blocked` / `active_execution` / `active_input`
  (`apps/cli/src/orchestration/inbox/sqlite.ts:102-105`), queried only by
  `(workspace_id, session_id)` point lookups (`:232`, `:794`, `:1000`). The one index in that file
  is the uniqueness index `inbox_live_input` (`:133`); nothing indexes activity.

Answering "which of N sessions are busy" therefore costs N RPC round trips (measured: mean 0.8 ms per call, min 0.53, max 2.28, p95 1.18; 81 calls serially in 64.7 ms; the 30 s figure is a timeout ceiling, not the cost)
(`agent-studio-client.ts:830-839`, throwing "另一个会话正在执行，请先停止它再发送" on the first hit).
After a restart there is no list of turns that were in flight; the watcher repairs them one session
at a time, only when that session is touched next
(`apps/cli/src/session/session-dispatch-watcher.ts:3183-3204`, which states at `:3173` that the
in-memory terminal record is gone). `last-shutdown.json` records only `{confirmed, exitCode}`
(`desktop/agent-studio/runtime/bridge.mjs:35`). Schedules are the counter-example: they already
have an activity index `schedule_runs_workspace_state` and a state-filtered query
(`apps/cli/src/lib/schedules/schedule-store.ts:68`, `:100`).

## Contract

One read-only query, e.g. `machine/session-activity-index`, returning one row per session that is
non-idle, blocked, has an unreleased inbox execution, or has a due schedule, each row carrying:

- `sessionId`, `workspaceId`, `configId`, `projectId` — identity only, no transcript content.
- `state` plus `source`, where `source` says which authority produced it (`sessionMeta` |
  `liveTurnContext` | `inboxRow` | `schedule`). A row whose sources disagree must be reported as
  `inconsistent` with the conflicting values, not silently resolved.
- `turnId` / `inputId` when known, and `sinceMs` for how long it has held that state.
- `authority`: `live` when it came from the in-memory context, `durable` when it came from stored
  metadata or the inbox row.
- `asOf` and a `revision` so a caller can detect that the index moved between two reads.

The same payload must answer the restart question: after an engine start, the index has to list the
sessions whose turn was left unfinished, marked `authority: durable` with the reason the live
context is unavailable, so an operator can see the reconciliation backlog instead of learning it by
opening each session.

Cost target: a single query, backed by a local index, no per-session RPC. Concretely: add a
`session_id`-covering index for active inbox rows mirroring the schedules design, keep the session
metadata scan (it is already O(metadata) at start per `session-dispatch-logic.ts:123`), and read the
live context from the same in-memory map for the sessions it knows.


## Implementation seams (mapped 2026-11-01, read-only, nothing shipped)

- Request entry to copy: `packages/shared/src/local-machine-rpc.ts:175` (the single-session `session/get-active-invocation-context`); result schema `packages/shared/src/local-machine-rpc.ts:71`, joined into the response union at `packages/shared/src/local-machine-rpc.ts:394` behind `packages/shared/src/local-machine-rpc.ts:426`.
- Server dispatch: `apps/cli/src/lib/message-handler.ts:6644` — the case builds a `type`-tagged result and calls `getActiveInvocationContext` / `getNativeWork`; it carries no per-session ownership check, so a bulk case must stay confined to the service instance the envelope already selected.
- Live authority: `apps/cli/src/session/session-execution-service.ts:1016` is the in-memory map; `apps/cli/src/session/session-execution-service.ts:5193` filters cancelled or release-failed runtimes and throws at `apps/cli/src/session/session-execution-service.ts:5214` when identity is missing — a bulk variant must turn that into a row, not a refusal of the whole index.
- Durable authority: `apps/cli/src/orchestration/inbox/sqlite.ts:102` holds the flags, `apps/cli/src/orchestration/inbox/sqlite.ts:133` is today's only index (uniqueness), `apps/cli/src/orchestration/inbox/sqlite.ts:232` is the activity predicate used as a point lookup, and `apps/cli/src/orchestration/inbox/sqlite.ts:1055` is the one bulk read that already exists (`blocked=1` only). The index precedent to mirror is `apps/cli/src/lib/schedules/schedule-store.ts:68`.
- Caller to convert: `apps/cli/src/agent-studio-client.ts:839` loops every non-idle session, pays one RPC each (measured mean 0.8 ms; the 30 s figure is a timeout ceiling, not the cost) and refuses with the text at `apps/cli/src/agent-studio-client.ts:843`; the release call inside that loop must keep its exact behaviour.
- Other surfaces that print or consume the same fact and must move together: `apps/cli/src/mcp/lody-mcp-server.ts:1125`, `e2e/src/support/pages/agent-role-page.ts:274`, `desktop/agent-studio/tests/parallel-integration.mjs:84`, `desktop/agent-studio/tests/idle-gateway-integration.mjs:60`.
- Test conventions: per-method parse legs in `packages/shared/tests/local-machine-rpc.test.ts:39` (there is no method-enumeration guard), store legs over `better-sqlite3` and `mkdtempSync` in `apps/cli/src/orchestration/inbox/inbox.test.ts:5`, run per file with `corepack pnpm exec vitest run <file>`.
## Landed so far (updated 2026-11-03)

`apps/cli/src/session/session-activity-index.ts` implements, and `apps/cli/tests/session-activity-index.test.ts` proves in 10 legs, the row semantics of this contract: one row per authority that knows the session, precedence live > durable > metadata, disagreement reported as `inconsistent` with a `conflict` map instead of a silent choice, a missing live identity reported as `state: blocked` rather than an exception for the whole read, an empty row set for an all-idle profile, deterministic ordering, and identifiers only in the payload. The transport is fully wired since 2026-11-02/03: request/response schemas in `packages/shared/src/local-machine-rpc.ts` (`session/list-activity-index`), the dispatch case in `apps/cli/src/lib/message-handler.ts`, the converted caller in `apps/cli/src/agent-studio-client.ts` (one index query replaces the per-session RPC loop in the send path; the release call keeps its exact behaviour), the bulk durable read `InboxSqlite.activityStates` (served by the composite primary key, proven by an EXPLAIN QUERY PLAN leg in `apps/cli/src/orchestration/inbox/inbox-activity-query.test.ts`), and the live/durable authority methods on the execution service. Acceptance legs 1-4 all pass (see below), recorded in `desktop/agent-studio/runtime/state/activity-scale/report-v110f-20261103.json`.

## Non-goals

This is not a permission sandbox, not a scheduler, and not an inference layer: it reports what the
four authorities already say. It must not widen the ownership checks that currently refuse
cross-session reads — the index exposes identifiers and states, never message bodies or file
contents. It must not mark a turn finished; that stays with the existing release/confirm path, and
the unconfirmed-release refusal (`INBOX_EXECUTION_BLOCKED`) keeps its exact behaviour.

## Acceptance (all four legs pass, 2026-11-03)

1. Unit tests: 10 legs in `apps/cli/tests/session-activity-index.test.ts` plus 4 inbox legs in `apps/cli/src/orchestration/inbox/inbox-activity-query.test.ts` — rows from each authority, `inconsistent` on disagreement, empty index for all-idle, identifiers only (a leg asserts the stored `config_json` body never reaches the caller).
2. Scale test: `desktop/agent-studio/tests/activity-scale-integration.mjs` builds 81 real private conversations; one bulk RPC returns the same single live invocation the 81 serial per-session RPCs find, and the payload contains no conversation content.
3. Restart test: the gauge hard-kills the bridge mid-turn, restarts it, and the index lists the interrupted session as a `durable` row (inbox authority) before any session is opened; a restarted engine never claims live authority for the killed turn.
4. Cost proof: measured in the same gauge on the v110 runtime — 81 serial RPCs 46.3 ms vs one bulk RPC 1.55 ms (`report-v110f-20261103.json`, `timings`).

With these recorded, delivery-list line 12's index half is complete; the line's remaining text is the chatRead 40-turn page question, which the ledger tracks separately.
