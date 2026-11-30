# 优先同步当前 Agent 的模型

Status: implemented
Translation: current
[English](2026-11-26-zettra-startup-model-sync.md)

## 摘要

桌面端先显示上次成功读取的本机目录。引擎就绪后立即核对当前本机 Agent，完整目录和新安装的 Agent 在后台并行读取。晚到的目录仍可更新 Agent 信息，较早的能力数据无法覆盖刚读取的原生模型、权限和推理档位。

首次启动时，输入工具栏会显示模型读取状态。原生后台预热会检查窗口是否可见，并遵循用户主动停止引擎的操作。
