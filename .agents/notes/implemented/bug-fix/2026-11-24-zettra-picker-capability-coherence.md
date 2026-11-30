# Keep one composer popup and use a coherent Agent catalog

Status: implemented
Translation: current
[中文](2026-11-24-zettra-picker-capability-coherence.zh.md)

## Abstract

The composer wrapped each invisible native select inside a label that also opened a themed picker. WebView2 could activate both. Each picker now opens from a focusable button, and the underlying select is hidden state. The Agent, model, reasoning and permission menus share one popup lifecycle. Agent connections with the same display name remain distinct.

The first visible scan verifies saved capabilities even if they were recorded recently. Previously probed connections remain eligible after launch. A successful probe provides its own control snapshot. The desktop only enriches it from the replicated catalog when the source version and fetch time match, because the replication view can still describe an older default or different controls.
