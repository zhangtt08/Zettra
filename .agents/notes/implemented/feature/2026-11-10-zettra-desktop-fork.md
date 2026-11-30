# Zettra independent conversation forks

Status: implemented
Translation: current

[中文](2026-11-10-zettra-desktop-fork.zh.md)

## Abstract

The desktop can fork at a completed reply in any owned Agent segment. The existing Core fork service copies the selected segment through that boundary, records the origin and asks the selected Agent to create a native session. A desktop fork is an independent root in the same registered local workspace. Deleting the original conversation leaves the fork available.

## Ownership and recovery

- The desktop passes its verified local owner to the existing Machine RPC. Core resolves the registered work directory and rejects a detached worktree for an independent fork. The ordinary shared and new-worktree fork modes keep their existing behavior.
- The desktop index reserves the target before Core runs. Core commits the selected history before it publishes the native session identity. The matching origin and native identity confirm the original target. Incomplete targets stay hidden. Explicit discard requires the saved reservation, an absent or incomplete origin proof and a quiescent owner. An unavailable or mismatched receipt leaves the target pending. Backup and source deletion wait for reconciliation.
- Earlier segments are frozen at their recorded handoff boundaries and stored as a digest-checked, paged desktop snapshot. It retains visible text, reply attribution and tool summaries. The snapshot is outside the Agent replay store, and automatic handoff excludes it from model input. A copied reply remains a display record. The selected provider must support native fork at the requested boundary. The historical snapshot is capped at 32 MiB.
