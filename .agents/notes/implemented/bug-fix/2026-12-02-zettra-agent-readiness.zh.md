# 保留 Agent 登录状态并延迟加载 MCP 工具模块

Status: implemented
Translation: current
[English](2026-12-02-zettra-agent-readiness.md)

## 摘要

Agent 检测接口将 ACP 的认证结果传到桌面端。确认需要登录后，界面隐藏旧模型、保留当前 Agent 和草稿，并在提交前提示登录。检测恢复后可以继续使用同一 Agent。设置页检测连接与输入栏共用能力状态。

MCP HTTP 服务先启动轻量监听，收到通过方法、身份和会话上下文校验的请求后，再加载工具和传输模块。兼容入口和两个协议版本沿用原有工具与退出机制。Windows 隔离基准分别记录监听耗时、首次请求前工作集、首次初始化耗时和工具加载后的工作集。
