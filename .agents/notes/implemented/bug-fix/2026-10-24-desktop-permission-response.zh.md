# 工具权限应答必须交给会话历史后端

Status: implemented
Translation: current

[English](2026-10-24-desktop-permission-response.md)

## 摘要

真实回合一旦走到第一个工具调用，桌面客户端就无法应答 Agent 的权限请求，回合一直等到
权限超时。最初实现把结果写进 Loro 控制文档，被引擎拒绝：这些会话使用 Roost 历史后端，
历史归后端所有，本地文档写入找不到可更新的 tool call。现在客户端发送
`session/history-write` 的 `respond_permission` 操作，由引擎后端落盘。真实验收运行用
一次性授权应答了一个 `Read file` 请求，随后四项检查全部通过，包括重启恢复与带上下文的
追问。

## 证据

- 第一次尝试返回 `权限请求已失效或已作答` 与 `applied: false`：Loro 文档里没有匹配的
  `permissionRequest`，因为这些会话的 `historyBackend` 是 `roost`。
- 引擎在 `updatePermissionOutcomeInHistory` 里同时支持两条路径：存在绑定的后端时调用其
  `respondPermission`，否则写文档命令。`session/history-write` 已暴露该操作
  （`respond_permission`），CLI 处理器校验 `requestId` 与 `outcome`。
- 改用 RPC 后，`desktop/agent-studio/tests/chat-integration.mjs` 输出
  `{ ok: true, checks: [能力探测, 真实模型回复, 重启恢复, 重启后上下文] }`
  （证据已复制到 `_artifacts/logs/chat-integration-pass/`）。

## 决策

`respondPermission` 先校验归属，再调用控制面 RPC，载荷为
`{ requestId, outcome: { outcome: 'selected', optionId } }`。它不为该目的写作者文档，也
不自行选择选项：`optionId` 由调用方给出，`result === false` 报告为“已失效或已作答”而不
重试。

验收脚本代替用户作答，且只接受一次性授权（`allow_once`，缺失时退到 `allow_session`），
没有允许选项时直接失败。这是测试决策，不是产品行为——桌面界面仍需展示请求并由用户选择。

## 限制

- 桌面界面尚未渲染权限请求；目前只有桥接动作与 Rust 白名单条目，打包应用要调用
  `chatPermission` 还需重新构建 Rust。
- `chatCancel` 未改动，仍未在真实回合上验证；交接文档提到的“尚无 assistant 条目时停止”
  路径仍未证明。
- 由脚本作答；面向用户的超时、排队与“拒绝”结果都未覆盖。
