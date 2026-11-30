# Commit the dispatch pointer for desktop-authored input

Status: implemented
Translation: current

[中文](2026-10-24-desktop-dispatch-pointer.zh.md)

## Abstract

The desktop client wrote every user input to the session history with
`status: 'prepared'` and then waited for a reply, but the engine never started a
turn: its watcher reported `no-dispatchable-turn`. A `prepared` entry is
deliberately inert until the producer commits a dispatch pointer in the session
metadata, which the desktop author never did. The client now writes
`latestUserMsgId` after the history write is accepted. With that pointer the real
engine dispatches the turn, spawns Codex, sends the prompt and streams progress.
The turn then stops at the agent's first tool-permission request, because the
desktop client still has no permission response path; that is the next unit, not
a property of this fix.

## Evidence

`desktop/agent-studio/runtime/state/chat-integration/logs/2026-10-24.log`:

- First run, after `session/history-write ... operation: accept_input_and_dispatch`
  resolved: `end name=dispatch.maybe_handle_session ... outcome=no-dispatchable-turn`.
  History reads kept succeeding, so the write itself was fine.
- After the pointer was added: the same watcher continued the session,
  `AgentClient.prompt called (acpSessionId=...)` followed, and the engine moved to
  `status.type=requestPermission` for a `Read file` tool call.

`findNextDispatchableUserTurn` documents the rule: a `prepared` entry is returned
only when `entry.id === getPendingUserTurnActivationId(meta)`, which reads
`processingUserMsgId`, then `latestUserMsgId` vs `lastHandledUserMsgId`, then
`steerTurnStatuses`.

## Decision

After the accepted `accept_input_and_dispatch`, `send()` upserts
`{ latestUserMsgId: turnId }` into the session meta, flushes the repo and waits
for the room to sync. Order matters: the pointer is only meaningful once the
entry exists, and it must not be set before the write is accepted. No queue or
`processingUserMsgId` is involved, so concurrent sends keep the engine's own
ordering rules.

## Limits

- The permission request is answered through the history backend now; see
  [Answer a tool permission through the session history backend](2026-10-24-desktop-permission-response.md).
  The desktop UI still does not render those requests.
- Only one send path (no queue, no steering) is exercised; `chatCancel` still
  cannot stop a turn that has no unfinished assistant entry yet.
- Restart recovery and cross-restart context have not been reached in a run that
  got past the permission step.
