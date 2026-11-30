# Agent Studio: Tauri desktop shell

Status: implemented
Translation: current

[中文](2026-10-24-agent-studio-tauri-shell.zh.md)

## Abstract

The requested Windows application needs an integrated titlebar and a Tauri executable before connecting Lody's execution engine. An independent Tauri 2 shell now embeds the existing UI assets, provides real native window controls and retains window geometry. Two actual WebView2 process runs verify the controls, native close, window-state restoration and local-storage persistence. This is a desktop UI preview; Agent execution, same-conversation cross-Agent handoff and Magpie integration remain separate work.

## Decision and responsibilities

The [desktop package](../../../../desktop/agent-studio/README.md) is outside the root pnpm graph, with its own pinned npm/Cargo locks. This avoids coupling initial desktop acceptance to Electron dependencies and uninitialized ACP submodules. A small staging script reuses the [UI proposal](../../proposed/feature/2026-10-24-agent-studio-ui.md) and adds the desktop titlebar/bridge, keeping one shared UI source rather than another renderer copy. The shell grants only local event and window permissions, embeds assets, and has no sidecar, model gateway, cloud request, telemetry or filesystem bridge.

Rust owns application/window lifetime. The official window-state plugin saves size, position and maximization; visibility, minimization and decorations are excluded from restore flags so startup cannot restore an invisible/minimized application or re-enable system decorations. Tauri's drag region handles native drag and double-click behavior; buttons call real native minimize, toggle-maximize and close APIs. JavaScript updates the maximize/restore label from native resize events and reports failed actions. Resize remains native through the window edge.

The release includes an executable plus its imported WebView2 loader DLL, and a current-user NSIS installer. Source/dependency notices accompany the portable files and installer. Existing UI storage remains separate from Lody execution data. Replacing the production Electron/runtime composition now would expand the phase into session/process migration; the adopted boundary instead leaves an explicit next phase for a locally owned CLI sidecar and authoritative conversation state.

## Evidence and limits

Windows GNU Rust/MinGW compiles the app and NSIS installer on this machine; MSVC Build Tools are absent. MinGW `dlltool` cannot handle this checkout's Chinese target path, so the reproducible Windows script accepts a separate ASCII Cargo target directory. Source stays in place. The linker reports a resource-manifest merge warning between Tauri's resource and this GCC distribution's default manifest; the native integration runs nevertheless load successfully and verify disabled decorations and functioning window controls. MSVC builds have not been verified.

The optional `smoke-test` feature injects a harness into the real WebView2, under a separate application identifier/storage directory. It invokes the UI buttons and asserts native minimize/maximize/restore, resize, decorations, label changes and zero runtime JavaScript errors. A second process restores maximization and the prior normal size and reads a persisted synthetic local-storage marker. Both processes exit through the UI close button with status zero. The normal delivery build excludes the harness and its commands. Native dragging/double-click gestures, multi-monitor/DPI changes, installer interaction and execution on another computer are manual acceptance items.

JavaScript syntax checks and Rust formatting checks pass. The repository public-boundary check still fails on nine existing unresolved ACP workspace dependencies. The root documentation check retains existing missing-submodule-link errors; the independent shell does not require those submodules. Full Electron/runtime builds are outside this phase. No real Agent, model or Magpie operation is asserted and no upstream PR is created.
