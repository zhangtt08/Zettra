# 隐藏无模型的 Magpie 连接

Status: implemented
Translation: current
[English](2026-11-27-zettra-hide-empty-magpie.md)

## 摘要

Magpie 连通且读取到模型后才加入可选项。原生 ACP 仍可使用原生默认模型。输入栏、交接与协作表单共用这条规则。新对话草稿中的网关失去模型时优先选择同类本机 Agent。已有会话保留配置标识，并显示模型不可用状态。

后台继续检查隐藏的网关配置。探测取得模型后可自动恢复显示，较早的目录响应无法覆盖较新的无模型结果。
