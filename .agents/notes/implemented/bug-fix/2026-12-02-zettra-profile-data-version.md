# Restore Zettra backups using the profile data version

Status: implemented
Translation: current
[简体中文](2026-12-02-zettra-profile-data-version.zh.md)

## Abstract

The encrypted archive carried a build digest, so a rebuild could prevent restoring unchanged data. New backups authenticate an explicit profile data version alongside the existing build provenance. Before preparing a copy, the receiver checks the declared data version or, for older backups, matches a verified released digest. Final activation still binds preparation to the receiving runtime.

The cross-version test restores actual older runtime backups containing an ACP conversation, its durable input and three managed worktrees. It reopens the result and rolls back without sending prompts again. It also verifies a compatible data version across distinct builds and rejects an unsupported version even if the build digest matches.
