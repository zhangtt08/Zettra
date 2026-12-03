# Verify the entire Zettra release runtime and keep local evidence private

Status: implemented
Translation: current
[中文](2026-12-02-zettra-release-evidence.zh.md)

## Abstract

The release assembler still offered a temporary quota-based exception and copied raw reports containing local test paths into the public archive. It now enforces the existing acceptance checks and compares every staged runtime file to the native build. Startup runs before assembly and only a small, executable-bound startup summary is copied into the release. The Flock source check looks at CLI build dependencies and known bundled forms, including the inline WASM wrapper. Receipt verification and the local build remain available.

The PowerShell regression suite exercises file drift, public summary fields, renamed Flock bindings, and the production entry point. A signed public installer still needs the corresponding-source path and its full release acceptance evidence.
