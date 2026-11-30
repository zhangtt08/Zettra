# Refresh capabilities from the connected Agent

Status: implemented
Translation: current
[中文](2026-11-24-zettra-agent-capability-refresh.zh.md)

## Abstract

The desktop could indefinitely reuse an old model list, and a bundled Codex runtime could differ from the installed executable. The composer shows the saved catalog while it checks the selected Agent again on startup, return, or picker use, with a per-Agent interval and a visible forced refresh. Successful probes replace models, permissions and model-specific controls together. Native and gateway configurations keep their own model IDs in collaboration.

The Windows desktop prefers a selected Codex executable or an installed one discoverable on PATH, in the Windows desktop installation, or in a global npm package before using the managed runtime. Probe and execution share launch resolution. A forced probe also refreshes the isolated home links so native settings saved by atomic replacement reach the Agent. Private histories remain in their existing locations. The desktop takes the output root from user preferences, an environment default, or a system directory. Previously accepted input keeps its exact historical prefix on retries.
