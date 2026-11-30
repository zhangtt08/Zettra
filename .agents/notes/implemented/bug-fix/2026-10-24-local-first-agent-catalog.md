# Reach a real agent catalog on the local-only first run

Status: implemented
Translation: current

[中文](2026-10-24-local-first-agent-catalog.zh.md)

## Abstract

The open-source build starts in local platform mode with no cloud peer, and in
that mode it never created its builtin Codex/Claude provider rows: registration
was only triggered by a cloud remote-bridge attach, and the Machine Flock sync
that gates the write demanded a remote-transport confirmation a local-only
machine cannot produce. The desktop bridge therefore listed an empty chat
catalog, which is where the previous acceptance run stopped. Registration now
starts from local startup, and the Flock coordinator that the platform owner
constructs decides whether a resolved sync is authoritative locally. The desktop
host also waits for the implicit workspace catalog before reporting the engine
ready, because a first run against an empty data directory provisions it after
the sockets are already healthy. On a fresh data directory the real engine now
lists one Codex config and probes seven models with `authRequired: false`; a real
model turn, restart recovery and cross-restart context remain the acceptance for
the chat phases.

## Evidence

The last recorded run (`desktop/agent-studio/runtime/state/chat-integration/logs/2026-10-24.log`)
showed `Starting in local platform mode`, `Loro meta room status: detached`,
`Streams RPC disabled: cloud Streams port unavailable`, and no `[agent-config]`
line at all. Three facts explain the empty catalog:

1. `Lody.startBuiltinAgentRegistration()` was reachable only from
   `Lody.attachRemoteBridge()`. Local mode never attaches a remote bridge.
2. With the call in place, `Lody.registerAgent()` still deferred registration
   until `hasCompletedInitialMetaSync()`, which the local-first create resolves
   as `false` and no transport ever upgrades.
3. `MachineFlockSyncCoordinator` treated a resolved `syncOnce()` as unconfirmed
   unless `report.transports.length > 0`, so `ensureBuiltinAgentConfigs` bailed
   out even when it ran.

Each step was individually deliberate — they defend cloud workspaces against
registering before remote metadata has converged. The defect is that the same
gate was the only path for a platform with no remote to converge.

A separate first-run defect surfaced while verifying: `bridge.mjs waitForReady`
treated a healthy probe socket as "engine ready", but an empty data directory
provisions the implicit local workspace a few milliseconds later. The desktop
host then read a missing `workspace-catalog.json` and failed the whole start.

## Decision

- `Lody.start()` starts builtin registration directly when
  `cloudPort.kind === 'local'`; the cloud path keeps starting it from the bridge
  attach. `registerAgent()` skips the initial-meta-sync wait on that platform
  only. The local write is the authority; there is nothing to converge with.
- The Flock confirmation policy is a property of the coordinator instance, not of
  a call, because callers share one in-flight attempt and whichever call starts it
  decides the boolean the others receive (observed: a `machine-row-write` sync
  started in the same millisecond answered `false` for the registration caller).
  `LoroDocumentManager.create({ localPlatform })` builds the coordinator with
  `requireRemoteConfirmation: false`; cloud keeps the default `true`.
- `bridge.mjs` now polls `health()` **and** `identity()` inside the existing
  45-second deadline before reporting ready, so readiness means the catalog the
  host actually reads exists.

## Blast radius

| Question | Answer |
| --- | --- |
| Trigger | Every start on the local platform; the readiness race on any empty data directory. |
| Spread | Only local mode passes `requireRemoteConfirmation: false` and only local startup registers outside a bridge attach. Cloud registration still waits for attach plus meta sync. |
| Recovery | Registration keeps its existing bounded retry (`10s` doubling to `5min`) on failure; the bridge keeps the deadline and then reports the timeout. No new retained state. |
| Base behavior | Local mode previously registered nothing and still reported `chatReady: true`; now it registers and, on an empty directory, may take a few hundred ms longer to start. |
| Hazard | The Flock doc is only locally durable on the local platform, so accepting its resolution cannot claim a cloud confirmation that was never attempted. Cloud callers still require a successful `streams` route. |
| Dependencies | The author replica joins the same machine Flock room through the local data plane, so rows written at startup are visible to `chatCatalog` without an extra sync. |
| Results | A failed local sync (`report.ok === false`) is still unconfirmed and still schedules retries; the new debug line names the local-authority acceptance. |

## Verification

- `pnpm --filter lody run typecheck` passes (the previously unverified source fixes
  plus these edits).
- `machine-flock-sync-coordinator.test.ts`: two added cases (local authority
  accepts a resolved zero-transport sync; a failed report stays unconfirmed). The
  first was mutation-checked: restoring the old `transports.length > 0 && ok`
  expression turns it red and leaves the other three green.
- Rebuilt `build:bundle`, staged with `sync-cli-dist.mjs` and `prepare-runtime.mjs`.
- Fresh data directory, real engine: `chatCatalog` returned
  `[{ name: "Codex", agentType: "codex" }]` and `chatRefresh` returned
  `authRequired: false`, 7 models, 4 modes.

## Limits

- The catalog and capability probe are proven; the real turn, stop, restart
  recovery and cross-restart context are covered by
  `desktop/agent-studio/tests/chat-integration.mjs`, not by this note.
- `bridge.mjs status()` still returns `chatReady: true` after health + identity
  without reading the catalog, so it does not distinguish "engine running" from
  "usable Codex config present". Left as the next readiness split rather than
  claiming evidence it does not have.
- Only the local platform was exercised here; the cloud path relies on the
  unchanged defaults.
