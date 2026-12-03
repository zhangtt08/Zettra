# Align the Zettra composer and conversation

Status: implemented
Translation: current
[中文](2026-11-30-zettra-conversation-column.zh.md)

## Abstract

The home workspace bar separated an important task setting from the composer. Zettra now shows the workspace next to the start actions and displays the assigned workspace under the conversation title. Messages, title, and composer share a readable column, and a conditional button returns readers to the latest message. The existing workspace picker is moved between views, keeping its bound selection and settings entry.

[OpenCode's session view](https://github.com/anomalyco/opencode/blob/v1.1.4/packages/app/src/pages/session.tsx) demonstrates a common width for the transcript and input. The supplied Codex and DeepSeek Harness screenshots informed the compact conversation header and the conditional navigation button. Browser checks use synthetic Agent connections and messages.
