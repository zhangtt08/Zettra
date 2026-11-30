# Agent Studio conversation runtime integration

Status: proposed
Translation: current

[中文](2026-10-24-agent-studio-conversation-runtime.zh.md)

## Abstract

The implemented Tauri runtime foundation does not yet provide real desktop conversations. The proposed integration keeps the desktop's author replica separate from daemon-owned execution and history, reusing the local CRDT plane, human input receipts and Roost acceptance controls. A draft client and bridge actions exist, but the real integration check stops at an empty Codex configuration catalog, before sending a model request. Readiness, cancellation, recovery and desktop UI acceptance therefore remain unverified.

## Ownership and implementation direction

Extend the [local runtime foundation](../../implemented/architecture/2026-10-24-agent-studio-local-runtime.md) with a desktop conversation module. UI preferences and drafts remain local UI data. Session metadata and explicit human receipts are authored through a separate desktop replica and the existing local data plane; history writes stay with the selected backend's writer. Execution continues through Lody's persisted configuration and session controls rather than a second Codex chat engine. The first supported target is built-in Codex; same-Agent model changes and cross-Agent handoff follow successful single-Agent acceptance.

The draft `apps/cli/src/agent-studio-client.ts` is emitted through a new Vite entry and loaded lazily by the desktop bridge. It currently proposes local metadata authoring, capability discovery, Roost input acceptance, bounded history reads and cancellation. These interfaces and their resource ownership are still subject to verification. A health-ready engine must not imply catalog, authentication or conversation readiness; the draft bridge's unconditional `chatReady: true` is not a verified contract.

## Evidence and unresolved work

The CLI production bundle builds with the repository's 2 GiB heap constraint. The last recorded type check failed; subsequent source fixes were not rechecked and built output can lag the source. The real integration experiment reaches an empty configuration list and fails before capability refresh, prompt dispatch or an assistant response.

Source inspection suggests the local Provider bootstrap deserves priority: `Lody.registerAgent()` defers built-in configuration registration until `hasCompletedInitialMetaSync()`, while the local runtime has no cloud meta transport. This is a diagnostic lead, not a proven exclusive cause. Distinguish authoritative local initialization from remote reconciliation without weakening cloud duplicate-registration protection. Also verify the author replica's Flock observation and filters.

Remaining acceptance includes resource release on partial initialization, backpressure, close versus parallel requests, input byte limits, initialization-time cancellation, permission responses, paged history, real stream rendering and whole-desktop restart recovery. New Agent admission must wait for confirmed release of the previous execution owner; timeout alone is not termination. Future handoff transfers explicit visible-history/task state and must not claim lossless native reasoning or tool-context migration. No new release or real-chat success is asserted.
