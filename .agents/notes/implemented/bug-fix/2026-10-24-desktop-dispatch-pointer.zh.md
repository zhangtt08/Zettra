# 桌面端用户输入的派发指针必须由作者提交

Status: implemented
Translation: current

[English](2026-10-24-desktop-dispatch-pointer.md)

## 摘要

桌面客户端把每条用户输入以 `status: 'prepared'` 写入会话历史后就开始等回复，但引擎
从不启动回合：监视器报 `no-dispatchable-turn`。`prepared` 条目按设计在生产者提交元数据
里的派发指针之前保持惰性，而桌面作者从未提交该指针。现在客户端在历史写入被接受后写入
`latestUserMsgId`。有了指针，真实引擎会派发回合、拉起 Codex、下发提示词并流式输出。
此后回合停在 Agent 的第一个工具权限请求上——桌面客户端尚无权限应答路径，那是下一个
工作单元，不是本次修复的性质。

## 证据

`desktop/agent-studio/runtime/state/chat-integration/logs/2026-10-24.log`：

- 第一次运行：`session/history-write ... operation: accept_input_and_dispatch` 成功后，
  紧接着 `end name=dispatch.maybe_handle_session ... outcome=no-dispatchable-turn`。
  历史读取持续正常，说明写入本身没有问题。
- 加入指针后：同一监视器继续该会话，随后出现
  `AgentClient.prompt called (acpSessionId=...)`，引擎进入
  `status.type=requestPermission`（`Read file` 工具调用）。

`findNextDispatchableUserTurn` 的注释写明了规则：`prepared` 条目只有在
`entry.id === getPendingUserTurnActivationId(meta)` 时才被返回，而该函数依次读取
`processingUserMsgId`、`latestUserMsgId` 与 `lastHandledUserMsgId` 的比较、以及
`steerTurnStatuses`。

## 决策

在接受 `accept_input_and_dispatch` 之后，`send()` 向会话元数据写入
`{ latestUserMsgId: turnId }`，刷新仓储并等待房间同步。顺序很重要：指针只有在条目
存在后才有意义，也不能在写入被接受前设置。这里不使用队列或 `processingUserMsgId`，
因此并发发送仍遵循引擎自身的排序规则。

## 限制

- 权限请求现已通过历史后端应答，见
  [工具权限应答必须交给会话历史后端](2026-10-24-desktop-permission-response.zh.md)。
  桌面界面仍未渲染这些请求。
- 只验证了单条发送路径（无队列、无插话）；`chatCancel` 仍无法停止还没有未完成 assistant
  条目的回合。
- 尚未在越过权限步骤的运行中验证重启恢复与跨重启上下文。
