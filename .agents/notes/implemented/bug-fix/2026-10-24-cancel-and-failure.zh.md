# 让停止与失败在桌面端可观察

Status: implemented
Translation: current

[English](2026-10-24-cancel-and-failure.md)

## 摘要

停止按钮能把请求送到引擎，但没有证据说明之后发生了什么；过早停止可能被回答“没有可停止的
回合”；而 Provider 失败会被记录成一个独立的 `system` 回合，界面从未读取它。现在客户端在
输入仍处于运行状态时短暂等待 dispatch 创建的 assistant 条目，并给出确定结论而不是猜测。
页面把取消的回合显示为“已停止这一轮”，原样展示引擎的失败原因，并且绝不自动重发结果未知的
发送。两项真实引擎检查与 23 项 DOM 断言通过。模型已经出字之后再停止这一点今天无法验证：
本次工作中账号触达了 Codex 用量上限。

## 证据

- `chatSend` 返回后约 400ms 发起停止，返回 `success: true`；随后历史结算为
  `user: canceled`、`assistant: finished`（0 条目）、会话状态 `idle`，没有未完成的
  assistant 条目。
- 一次 Provider 失败产生了第三个回合：`role: "system"`，携带
  `system_notice name: "chat_failed"` 与 `meta.message`（“You've hit your usage
  limit…”）、`meta.reason`（“acp_internal_error”）。此前的渲染只在 assistant 回合里找
  失败，只能退回泛化文案。
- 2026-10-24 约 17:10 账号额度用尽，无法再取得模型输出用于“中途停止”验证。

## 决策

- `cancel()` 在最新 user 回合仍为 `processing`/`pending`/`seen` 时，最多轮询 2 秒等待
  assistant 条目。dispatch 会在输入被接受后稍晚创建它，在这个窗口里回答“没有可停止的回合”
  是错误的。输入已终结时立即失败并说明“这一轮已经结束”。
- 页面按角色渲染：`system` 回合只贡献失败通知（原因原样显示），`user` 回合被取消时追加
  已停止说明，assistant 回合保留流式光标。失败的回合不会被画成“生成中”。
- 不自动重发。结果未知的发送会把文本留在错误提示里，并要求用户核对原回合。

## 验证

- `tests/cancel-and-failure.mjs` 对真实引擎：初始化阶段停止后回合结算、无未完成 assistant；
  失败回合只记录一次原因、只保留一条 user 输入，并在结算后仍是一条。
- `tests/ui-harness` 增至 23 项断言：已停止说明、失败原因原样呈现、失败回合无光标、被拒绝的
  发送只产生一次 `chatSend`。
- 0.3.2 启动检查通过；窗口本身由 0.3.1 的原生冒烟（12/12）覆盖，因为本轮只改页面渲染与
  取消辅助逻辑。

## 限制

- 中途停止（已经出字后取消）经 Magpie 的 Codex 与 DSH 尝试均未复现：DSH 曾返回“4638 字且
  `finished: false`”的历史快照，但取消到达引擎时回合已结算，客户端如实报“这一轮已经结束”
  而不是声称已停止。见 `_artifacts/releases/Agent-Studio-v0.3.5-windows-x64/mid-stream-cancel-note.json`。
- 2 秒等待覆盖 dispatch 延迟，不覆盖守护进程卡死；超时后给出确定的“仍未开始生成”错误，
  不重试。
- 带未决权限请求的回合取消走同一路径，但未单独验证。
