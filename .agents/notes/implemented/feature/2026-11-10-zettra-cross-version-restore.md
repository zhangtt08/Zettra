# Zettra restore from v1.13.30

Status: implemented
Translation: current

[中文](2026-11-10-zettra-cross-version-restore.zh.md)

## Abstract

The v1.13.31 candidate prepares authenticated backups made by the distributed v1.13.30 Windows x64 runtime when the source and target profile paths match. The earlier format records a runtime digest, so the compatibility decision uses the digest computed from the published files. Preparation and activation bind the copy to the target runtime. Managed worktree records use their installed paths while their Git files are inspected inside the independent copy.

## Verification and limits

- Run `node tests/profile-cross-version.mjs <released-runtime> <candidate-runtime> <isolated-fixture-parent>` from the desktop directory. The released engine saves a local ACP conversation and a completed task with three managed worktrees. The candidate prepares and activates that backup, reopens the input and reply identities and all three Git registrations, checks for replay, and rolls back to the previous directory. The receipt binds both runtimes and the archive by SHA-256.
- Activation requires the completed preparation receipt as well as its initial claim. Preparation reads and reopens the staged project records before publishing the receipt. The installed root must match the host-owned activation path.
- The test uses private profiles and a synthetic peer. It covers the runtime transaction. Windows installer upgrades and downgrade behavior, external project relocation and cross-machine restore need their own acceptance.
