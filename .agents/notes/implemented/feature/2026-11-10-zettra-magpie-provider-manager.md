# Zettra entry to the Magpie provider manager

Status: implemented
Translation: current

[中文](2026-11-10-zettra-magpie-provider-manager.zh.md)

## Abstract

The Windows settings page opens Magpie's own Providers view on explicit request. The native host resolves the local listener and checks its process identity and the pinned executable before handing off to Magpie. Magpie keeps ownership of provider edits and credentials. The existing model refresh and sync apply the saved catalog in Zettra.

## Contract

- The action takes only a loopback HTTP gateway address. Zettra resolves the listener in the current Windows session, rejects ambiguous ownership, and holds the verified binary against writes during launch. The supported Magpie v0.1.1297 Windows x64 build uses the upstream `gui providers` command. Unsupported builds direct the user to the Magpie tray.
- Upstream dispatches that command to the same-profile running GUI when present. The inference endpoint supplies model discovery and inference; its public caller token has no provider administration role. [GUI handoff](https://github.com/yetone/magpie/blob/v0.1.1297/internal/gui/app.go#L562) · [Owner routes](https://github.com/yetone/magpie/blob/v0.1.1297/internal/gui/providers.go#L1100)
- Windows release compilation and the four Chromium settings layouts passed. Isolated WebView2 verification rejected remote and unrelated local listeners, opened Providers in the original Magpie process, and added, edited and deleted a provider through the owner API with a synthetic local endpoint.
