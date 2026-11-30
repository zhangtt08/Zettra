# Discover installed Agents in the desktop background

Status: implemented
Translation: current
[中文](2026-11-24-zettra-automatic-agent-discovery.zh.md)

## Abstract

Opening the desktop used to leave installed Agents waiting behind an explicit connection or model refresh. The visible window now paints first, then starts its private engine and registers supported, positively identified local installations. Background catalog probes use the existing [capability refresh](../bug-fix/2026-11-24-zettra-agent-capability-refresh.md) path. Explicit Agent and model selections remain valid as long as their configurations remain usable.

The selected Agent is checked once a minute when the window is visible and idle. Other detected Agents are checked on discovery and at wider intervals. Known absence, a hidden window, explicit stop, and profile maintenance prevent background preparation. The local discovery step reads installed Codex, ZCode and Qoder CN only. Existing Magpie connections and previously probed native DeepSeek Harness connections can refresh without importing additional providers or installing an Agent. The test harness drives time and window visibility without dispatching a real inference turn.
