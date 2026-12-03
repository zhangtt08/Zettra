# 对齐 Zettra 的对话和输入区

Status: implemented
Translation: current
[English](2026-11-30-zettra-conversation-column.md)

## 摘要

原来的首页工作区栏离输入框较远。新版把工作区选择放在任务操作旁，已开始的对话则在标题下显示工作区归属。标题、正文和输入框沿同一阅读列排列，翻看历史时可从输入区上方回到最新消息。两种页面复用同一个工作区选择器及其状态。

[OpenCode 会话页](https://github.com/anomalyco/opencode/blob/v1.1.4/packages/app/src/pages/session.tsx) 提供了正文与输入区共用列宽的参考。用户提供的 Codex 和 DeepSeek Harness 截图为会话标题和按需显示的跳转按钮提供了参考。浏览器测试使用模拟 Agent 和消息。
