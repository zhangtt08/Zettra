# Consolidate Zettra's composer controls

Status: implemented
Translation: current
[中文](2026-11-30-zettra-composer.zh.md)

## Abstract

New and active chats share one task menu for attachments, Agent assignment, collaboration, manual parallel work, task agreements, and Agent commands. The workspace picker sits beside the new-chat heading. Collaboration opens with one summary row and expands to show execution and participants. Typing @ still routes a message, and separate @ lines create ordered handoffs.

The supplied Codex and DeepSeek Harness examples guided the reading column and message hierarchy. [VS Code chat](https://code.visualstudio.com/updates/v1_99) informed inline assignment and grouped controls. [OpenCode Desktop](https://github.com/anomalyco/opencode/releases) informed the compact session list. Zettra keeps the collapsed tool transcript and exposes history search and refresh on demand. The two unshipped schedule and reminder views are removed from source. Native reminders and stored records still use their existing runtime paths.

The browser harness checks draft retention, keyboard focus, historical search, and dispatch through the shared menu at standard and compact sizes. Provider responses in these tests are synthetic.