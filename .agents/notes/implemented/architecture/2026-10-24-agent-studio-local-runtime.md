# Agent Studio: owned local runtime foundation

Status: implemented
Translation: current

[中文](2026-10-24-agent-studio-local-runtime.zh.md)

## Abstract

The Tauri shell needs a local execution owner before migrating Lody conversations and Agent handoff. The desktop now ships the source-built local Lody CLI with a pinned portable Node, starts it on demand under a Windows Job Object, and uses existing named-pipe controls for health, resources and real project registration. It refuses to adopt another daemon and verifies an empty owned process group on stop. This implements runtime ownership and projects; chat, Agent/model switching, context handoff and Magpie remain explicitly unavailable for execution.

## Decision and evidence

The [desktop package](../../../../desktop/agent-studio/README.md) extends the [Tauri shell](2026-10-24-agent-studio-tauri-shell.md) with a private JSON-lines Node bridge. Rust admits only five named operations and bounds request/response framing; WebView receives no generic process, path-reading, URL-fetching or arbitrary RPC capability. The bridge communicates with the upstream local control/probe pipes and uses the daemon's project writer rather than creating another workspace replica. UI project rows are a read-only mirror; preview drafts/messages remain separate from authoritative engine data.

The CLI is built from the checked-out local source composition and staged through upstream native-package tooling. Portable Node 24.22.1 is checksum-verified against its official release. Bundled Node/Lody/native/npm and Rust license texts accompany delivery. Runtime resources exclude credentials, transcripts and engine state. The published npm Lody distribution was found to enter a cloud-login flow and was stopped; it is excluded from the runtime manifest and bundle. Source-built standalone CLI catalog commands also reach cloud auth, so the desktop uses existing local IPC rather than relaxing the OSS cloud boundary or advertising those commands as usable local APIs.

Rust assigns the idle bridge to a kill-on-close job before its first request, covering future CLI and helper descendants. Private daemon stdin requests the existing CLI SIGINT shutdown path. Stop then terminates remaining job members and queries zero active processes before discarding ownership. A failed drain retains the job and reports failure. Window exit has a bounded cleanup lifetime followed by job closure. The upstream Windows pipe namespace is per user, independent of `LODY_DATA_DIR`; a second runtime must refuse a live foreign owner even with another data directory. No global process scan or foreign process termination is part of the application.

## Verification and limits

The source CLI's external Tinypool 1.1.1 is replaced only in the desktop payload by locked 2.1.2, the maintainer's fix for [worker-option prototype pollution](https://github.com/advisories/GHSA-85c8-ppgw-ccpr). The repository pnpm graph is unchanged. Actual bundled workers pass diff counts, disk evidence, directory indexing and cancellation under both worker-thread and child-process execution. The build receipt records the packaged version, and the npm license notice includes the override. Shutdown receipts also distinguish confirmed cleanup from the upstream timeout/nonzero exit and retain an unconfirmed-write notice across restart.

The real-runtime integration suite verifies eight scenarios covering explicit idle/start, local version/readiness, valid Chinese-path registration, rejected relative/missing directories, refused foreign ownership, rejected arbitrary commands, daemon exit and restart/EOF cleanup. Two pipe-client tests verify UTF-8 framing, safe project projection, oversized-response rejection and malformed/error responses. Eleven actual WebView checks pass, including the project form, a zero-process job after stop, restart and zero JavaScript errors; closing with a running engine leaves its recorded PID absent. A separate forced-termination check confirms that killing the desktop also terminates its owned bridge and CLI descendants. Rust type/build checks, JavaScript syntax checks and the repository public-boundary check pass. The root documentation audit still reports 39 existing errors and 40 warnings, with no finding on these desktop files or notes.

Native WebView and Windows job acceptance are recorded with the release reports. MSVC, other computers, installer interaction and DPI/multi-monitor acceptance remain unverified. No model calls or Agent auth flows are exercised. The upstream CLI's bounded shutdown can reach its own 15-second fallback; desktop job containment covers helpers after that boundary. Neither engine health nor project registration means chat readiness: the renderer keeps the chat preview and `chatReady: false` until a future authoritative session/history adapter is implemented. Cross-Agent handoff must describe visible-history transfer separately from native reasoning/tool context; no lossless-context claim is made here.
