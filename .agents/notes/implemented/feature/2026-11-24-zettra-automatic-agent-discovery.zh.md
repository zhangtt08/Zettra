# 在桌面后台发现已安装 Agent

Status: implemented
Translation: current
[English](2026-11-24-zettra-automatic-agent-discovery.md)

## 摘要

此前打开桌面后，已安装的 Agent 仍要手动连接或刷新模型。现在窗口先绘制界面，再启动私有引擎，登记已确认的受支持本机安装。后台目录探测沿用[能力刷新机制](../bug-fix/2026-11-24-zettra-agent-capability-refresh.zh.md)。用户明确选定的 Agent 和模型在可用时会继续保留。

窗口可见且空闲时，每分钟检查当前 Agent。其他已检测的 Agent 在刚被发现和较长间隔后检查。未检测到安装、窗口隐藏、手动停止和资料维护会阻止相应的后台准备。自动发现覆盖本机 Codex、ZCode 和 Qoder CN。已连接的 Magpie 和已有探测记录的 DeepSeek Harness 可自动刷新，无须引入额外提供方或安装 Agent。测试使用可控时钟与窗口状态，未发送真实模型推理请求。
