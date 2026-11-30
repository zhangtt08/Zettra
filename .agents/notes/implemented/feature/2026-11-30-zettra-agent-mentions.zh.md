# 在对话输入框指派 Agent

Status: implemented
Translation: current
[English](2026-11-30-zettra-agent-mentions.md)

## 摘要

Zettra 原来需要切换输入模式或设置接力后才能指派 Agent。现在，输入框会根据当前连接识别行首的 Agent 提及。单条提及走现有对话发送，多条指派按书写顺序生成手动接力步骤。进阶协作功能集中在输入框的加号菜单。交互测试使用模拟连接覆盖发送路由和草稿保留。

## 交互规则

[OpenCode 输入框](https://github.com/anomalyco/opencode/blob/v1.1.4/packages/app/src/components/prompt-input.tsx) 将 Agent 建议作为可选择的对象。Zettra 使用现有 Agent 选择器的名称和连接 ID 实现选择，同名时使用完整连接名称。指派对象无法识别、不可用或存在歧义时，草稿可继续编辑。

草稿以提及开头时进入指派。后续行首提及开启下一步，每步可包含多行说明。段内提及与代码围栏里的内容保留为文本。需要在行首写普通提及时可用反斜杠。接力、并行任务、任务约定、附件和斜杠命令统一从加号菜单进入。
