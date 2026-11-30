# 思考强度随回合下发

Status: implemented
Translation: current

[English](2026-10-24-thinking-controls.md)

## 摘要

界面此前能选模型，却不能选“想多深”。内置 Agent 本来就声明了这件事：
`reasoning_effort`（或 `thought_level`）配置项，以及对声明了的模型给出的逐模型档位。
客户端现在把这些声明返回给界面，回合也能携带 `configOptionValues`；输入区因此按当前模型
渲染“思考强度”，并展示该 Agent 声明的思考/快速开关。对 Magpie 的 Codex Provider 实测：
94 个模型声明档位，`auto/deepseek-v4.1-flash` 的档位是 `["low","high"]`；以
`reasoning_effort=high` 发送后，引擎调用 `setSessionConfigOption(reasoning_effort=high)`，
回合记录 `lodyThoughtLevel: "High"`。

## 证据

- 能力探测：`effortOption: reasoning_effort`，94 个模型带档位，目标模型 `["low","high"]`。
- 引擎日志：`applyAcpSessionRunConfig ... configOptions=1`、
  `setSessionConfigOption called (configId=reasoning_effort value=high)`、
  `ACP session config option set: reasoning_effort=high`。
- assistant 回合：`modelInfo._meta.lodyThoughtLevel = "High"`，回复 `OK`。
- 界面桩验证（28 项）证明选择器列出该模型的档位、声明了布尔开关时会出现、所选值以
  `settings.reasoning_effort` 随回合发送。

## 决策

- 选项来自 Provider 的声明而不是写死的列表：优先
  `declaredModelControls[model].effortValues`，其次 `modelReasoningEfforts[model]`，两者都
  没有时才用配置项自带的列表（那份只描述被探测时的模型）。
- 选项 id 从 `category === 'thought_level'` 或 `reasoning_effort` 解析，找不到时回退内置默认，
  这样重命名的适配器仍可用。
- 设置按回合以 ACP `configOptionValues` 下发；引擎针对实际所选模型校验，被拒绝时写入
  `agent_warning`。界面不缓存“已生效”状态。
- 切换 Provider 会重置选择与声明；切换模型会重新推导档位。

## 限制

- 只有 reasoning effort 做了真实验证。权限模式（DSH 声明了 3 种）与 plan 模式尚未有选择器。
- DSH 在探测中声明了 `reasoning_effort` 但没有逐模型档位，其选择器回退到配置项自带列表，
  而那份列表属于被探测的那个模型。
- 被静默忽略的选项只会以 agent warning 形式出现，选择器本身没有“未生效”标记。
