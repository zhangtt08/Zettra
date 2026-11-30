# Answer a tool permission through the session history backend

Status: implemented
Translation: current

[中文](2026-10-24-desktop-permission-response.zh.md)

## Abstract

Once a real turn reached its first tool call, the desktop client could not
answer the agent's permission request, so the turn waited until the permission
timeout. The first implementation wrote the outcome into the Loro control
document and the engine refused it: these sessions use the Roost history
backend, which owns the history, so a local document write finds no tool call to
update. The client now sends `session/history-write` with the `respond_permission`
operation and lets the engine's backend write the outcome. The real acceptance run
answers one `Read file` prompt with a one-shot grant and then completes all four
checks, including a restart and a context-bearing follow-up.

## Evidence

- Attempt one returned `权限请求已失效或已作答` with `applied: false`: the Loro
  document had no matching `permissionRequest`, because `historyBackend` is
  `roost` for these sessions.
- The engine wraps both paths in `updatePermissionOutcomeInHistory`: a bound
  backend's `respondPermission` when one resolves, the document command
  otherwise. `session/history-write` already exposes the operation
  (`respond_permission`) and the CLI handler validates `requestId` + `outcome`.
- After switching to the RPC, `desktop/agent-studio/tests/chat-integration.mjs`
  reports `{ ok: true, checks: [capability probe, real model reply, restart
  recovery, context after restart] }` (evidence copied to
  `_artifacts/logs/chat-integration-pass/`).

## Decision

`respondPermission` validates ownership, then calls the control RPC with
`{ requestId, outcome: { outcome: 'selected', optionId } }`. It never writes the
author document for this purpose and never picks an option itself: the caller
supplies `optionId`, and a `result === false` is reported as
"expired or already answered" instead of being retried.

The acceptance harness stands in for the user and only accepts a one-shot grant
(`allow_once`, falling back to `allow_session` when offered); it refuses to run
when no allow option exists. That is a test decision, not product behavior — the
desktop UI still has to display the request and let the user choose.

## Limits

- The desktop UI does not render permission requests yet; only the bridge action
  and the Rust whitelist entry exist, and the Rust binary needs a rebuild before
  the packaged app can call `chatPermission`.
- `chatCancel` is unchanged and remains untested against a live turn; the cancel
  path from the handoff (no assistant entry yet) is still unproven.
- The harness answers; a human-facing timeout, queueing and "denied" outcomes are
  not exercised.
