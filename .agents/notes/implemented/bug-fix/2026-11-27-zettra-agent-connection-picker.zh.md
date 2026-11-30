# 输入工具栏合并同名 Agent 入口

Status: implemented
Translation: current
[English](2026-11-27-zettra-agent-connection-picker.md)

## 摘要

输入工具栏按名称显示 Agent。有多个连接时，展开后显示各连接来源与当前选择。选择器保留每个配置标识，所选连接独立提供模型与权限。即便本机 ACP 与 Magpie 的模型标识相同，会话和权限仍按各自连接处理。

交接与协作表单为重名 Agent 标注来源。展开连接列表不会改变选择。返回和选择连接后恢复焦点，重复点选当前项保留草稿和参数。
