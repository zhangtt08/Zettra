# Zettra conversation workspace moves

Status: implemented
Translation: current

[中文](2026-11-10-zettra-workspace-move.zh.md)

## Abstract

An idle desktop conversation can move to a registered local workspace or return to its default workspace. Its visible root and past Agent segments retain their identities and project attribution. The move creates a fresh segment for the same Agent. The next user input starts the provider in the new work directory.

## Ownership and recovery

- The bridge validates the destination registration and directory and leaves managed task workspaces with their owners. The previous segment stays attached to its own project. Active work and unresolved goals, handoffs or forks must settle first.
- The desktop index reserves the target, source boundary and snapshot digest. The original workspace stays active until a verified empty destination segment is committed. A retry uses the saved identity, and explicit discard removes only an owned empty destination. A pending move excludes sending, conflicting operations and profile backup.
- The new segment receives historical text already visible to its Agent or shared with that Agent. Older display-only fork copies remain outside replay. The 8 MiB snapshot limit fails before the move is reserved. Historical paths and tool activity are context for the user’s next input. The move itself writes no project file and invokes no model.
