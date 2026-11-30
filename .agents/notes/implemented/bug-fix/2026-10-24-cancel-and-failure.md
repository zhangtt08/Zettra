# Make stop and failure observable in the desktop client

Status: implemented
Translation: current

[中文](2026-10-24-cancel-and-failure.zh.md)

## Abstract

The stop button reached the engine, but nothing proved what happened next, an
early stop could be answered with "there is no generating turn", and a provider
failure was recorded as its own `system` turn that the window never read. The
client now waits briefly for the assistant turn that dispatch creates while the
input is still running, and reports a determinate result instead of guessing. The
page renders a cancelled turn as "已停止这一轮", shows the engine's failure reason
verbatim, and never retries an unknown send. Two real-engine checks and 23 DOM
assertions pass. Stopping after the model has already streamed text could not be
verified today: the account hit its Codex usage limit during this work.

## Evidence

- Cancelling ~400ms after `chatSend` returned `success: true`, then the history
  settled to `user: canceled`, `assistant: finished` (0 items) and session status
  `idle`, with no unfinished assistant entry.
- A provider failure produced a third turn: `role: "system"` carrying
  `system_notice name: "chat_failed"` with `meta.message` ("You've hit your usage
  limit…") and `meta.reason` ("acp_internal_error"). The earlier renderer only
  looked inside assistant turns and fell back to a generic message.
- The account's usage limit was reached at ~17:10 on 2026-10-24, so no further
  model output was available for a mid-stream stop.

## Decisions

- `cancel()` polls the last page for up to 2s while the newest user turn is still
  `processing`/`pending`/`seen`. Dispatch creates the assistant entry a beat after
  the input is accepted; reporting "nothing to stop" in that window was wrong.
  Once the input is terminal it fails immediately with "这一轮已经结束".
- The page renders turns by role: `system` turns contribute only their failure
  notice (reason shown verbatim), `user` turns add a stopped note when cancelled,
  assistant turns keep the streaming caret. A failed turn is never drawn as
  generating.
- Nothing is resent automatically. An unknown send keeps its text in the error and
  tells the user to verify the original turn.

## Verification

- `tests/cancel-and-failure.mjs` against the real engine: the initialization stop
  settles with no unfinished assistant entry; a failed turn records its reason
  once, keeps exactly one user turn, and stays at one input after settling.
- `tests/ui-harness` grew to 23 assertions: the stopped note, the provider reason
  rendered verbatim, no caret on a failed turn, and a rejected send producing
  exactly one `chatSend`.
- 0.3.2 launch check passed; the window itself was verified by the 0.3.1 native
  smoke run (12/12) because this round changed only page rendering and the cancel
  helper.

## Limits

- Mid-stream stop (text already streamed, then cancel) was attempted with Codex and DSH through Magpie and did not reproduce: one DSH read returned 4638 streamed characters with `finished: false`, but the cancel reached the engine after the turn had already settled, and the client reported "这一轮已经结束" rather than claiming a stop. See `_artifacts/releases/Agent-Studio-v0.3.5-windows-x64/mid-stream-cancel-note.json`. It needs a
  re-run of `chat-integration.mjs` once the account has quota; that script's last
  passing report predates the limit.
- The 2s wait covers dispatch latency, not a stalled daemon; after it the answer is
  a determinate "still not generating" error, not a retry.
- Cancel of a turn that has a pending permission request is covered by the same
  path but was not exercised separately.
