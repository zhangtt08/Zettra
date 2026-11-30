# 逐轮切换模型并接入本机 Magpie Provider

Status: implemented
Translation: current

[English](2026-10-24-model-switch-and-magpie.md)

## 摘要

同 Agent 内切模型不需要新的引擎路径：用户回合并已携带 `inputConfig.modelId`，引擎在
prompt 之前通过 `applyAcpSessionRunConfig` 应用它，并把 Agent 确认后的结果写回该回合。
缺的是可用界面——选择器里只有一个模型、大目录无法筛选、也看不出某条回复由哪个模型产出。
与此同时内置 Codex 失去了凭据：CC Switch 写了 `[model_providers.custom]` 却没有写
`model_provider` 选择项，而这一版 Codex 会忽略 `experimental_bearer_token`，于是 ACP 探测
回答 “Authentication required”。现在桌面可以把本机 Magpie 网关导入为一个普通的 Codex
Provider：写一行带 `magpieGatewayUrl` 的记录，引擎自行拉取网关目录、生成 Codex 模型目录并
用公共 `magpie-lody` token 启动。对运行中的网关实测：105 个模型、`authRequired: false`、
`auto/deepseek-v4.1-flash` 真实回复 “OK”，第二轮切换到 `auto/gpt-6.1-sol` 并由上游返回
模型权限错误。

## 决策

- 导入是写 Provider，而不是新增执行路径：
  `upsertMachineAgentConfig(repo, workspaceId, { cliType: 'builtin', agentType:
  'codex', magpieGatewayUrl })`。网关先经 `normalizeMagpieGateway`（仅回环）归一，再经
  `readMagpieModels` 校验 `/api/hello` 后才信任 `/v1/models`。
- Agent 选择器列出每个内置 Provider，并带 `supported` 与 `viaMagpie`。启动时优先选
  Magpie Provider，因为它自带凭据；内置 Codex 行仍保留，它依旧需要 OpenAI 登录。
- 模型按回合选择且可见：assistant 标签取该回合的 `modelInfo`，切换是可事后核对的证据，
  而不是靠选择器推断。目录超过 12 项时出现筛选框。
- 与模型相关的选项交给引擎：`applyAcpSessionRunConfig` 会针对所选模型重新校验
  reasoning/fast，Agent 拒绝部分选项时写入 `agent_warning`。界面暂不提供这些选择器，
  也不假装所选一定生效。

## 证据

- 对 `http://127.0.0.1:3425` 调用 `chatMagpie`：105 个模型，Provider 行创建成功。
- 对该 Provider 调用 `chatRefresh`：`authRequired: false`，105 个模型。
- 第 1 轮（`auto/deepseek-v4.1-flash`）：回复 `OK`，回合 `modelInfo.modelId` 等于所选模型。
- 第 2 轮（`auto/gpt-6.1-sol`）：回合记录所选模型，上游拒绝——
  “model [gpt-6.1-sol] is not allowed for user type [personal_free_user]”，由失败渲染
  原样展示。

## 限制

- 列出的模型不等于有权的模型。该账号从网关拿到 105 项，至少一项被上游拒绝，界面无法预判。
- 这里只导入 Codex 目标。引擎已能准备 Claude、Pi、DSH、Kimi、Grok 的 Magpie 运行时，但
  该对话框只创建 Codex Provider。
- 未实现按模型提供 reasoning/fast 选择；被拒绝的选项以 agent warning 记入历史，界面尚未渲染。
- 本机内置 Codex 仍未登录；4 项 `chat-integration.json` 早于这次凭据丢失，未针对 Magpie 重跑。
