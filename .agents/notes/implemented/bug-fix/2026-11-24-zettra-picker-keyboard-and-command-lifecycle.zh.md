# 保持选择器焦点并丢弃已关闭菜单的查询结果

Status: implemented
Translation: current
[English](2026-11-24-zettra-picker-keyboard-and-command-lifecycle.md)

## 摘要

模型与推理菜单支持方向键和返回上一级。模型搜索按展示名和执行 ID 匹配，刷新尽量保留搜索词和当前焦点。只有原菜单仍打开且 Agent 一致时，指令查询才能更新菜单。引擎或能力状态更新时，已发出的旧查询失效。
