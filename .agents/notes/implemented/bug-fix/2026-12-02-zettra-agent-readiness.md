# Preserve native Agent authentication and defer MCP module loading

Status: implemented
Translation: current
[中文](2026-12-02-zettra-agent-readiness.zh.md)

## Abstract

A native Agent capability probe can report that it requires authentication. The desktop author preserves the typed result instead of throwing away the status with the error text. A confirmed sign-in requirement removes stale models from the composer, keeps the explicit Agent selection, and prevents submission. A successful probe restores the same Agent without replaying the draft. The settings connection flow uses the same capability projection.

The standalone MCP HTTP listener starts without loading the tool graph or transport SDK. It imports them after method, authorization and session context validation. Both protocol revisions and the compatibility entry still serve the same tools and use the existing shutdown owner. The isolated Windows benchmark records listening time, pre-request working set, first initialization and warm working set separately.
