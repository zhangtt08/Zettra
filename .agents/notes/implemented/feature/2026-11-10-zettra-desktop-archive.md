# Zettra desktop conversation archive

Status: implemented
Translation: current

[中文](2026-11-10-zettra-desktop-archive.zh.md)

## Abstract

The engine stores the desktop archive decision on the root conversation in its existing desktop index. Archived conversations leave the workspace sidebar and remain visible in Settings. Restoring a conversation makes the same conversation visible in its original workspace. Both actions preserve the conversation history and execution ownership.

## Ownership and migration

- The engine keeps desktop archive visibility separate from its native session archive flag. The native flag schedules Git worktree cleanup. Desktop archive is a visibility preference and can be set while a task runs.
- The renderer accepts both legacy ID strings and legacy objects with IDs. It attempts migration for conversations the engine can verify and removes a legacy marker after acknowledgement. A matched marker stays visible in Settings if migration fails. Unmatched markers remain available for reconciliation with later data.
- An explicit restore persists a false decision. Later migration of a stale local marker respects that decision. The root ID continues to represent the conversation after an Agent handoff. The existing encrypted backup includes the index.
