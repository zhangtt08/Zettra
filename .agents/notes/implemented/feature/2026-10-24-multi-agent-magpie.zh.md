# 驱动任意内置 Agent，并按目标导入 Magpie

Status: implemented
Translation: current

[English](2026-10-24-multi-agent-magpie.md)

## 摘要

桌面客户端之前只为 Codex 而写：归属校验、会话筛选和配置查询都写死了 `codex`
误。DeepSeek Harness（agent 类型 `deepseek`）在 Lody 里是一等内置 Agent，且 Magpie 运行时
早已能准备 Claude、Codex、Pi、DSH、Kimi、Grok 与 Bub，限制在客户端而不在引擎。现在客户端
接受任意本机内置 Provider，并通过调用方选择的配置固定 Agent；`addMagpieProvider` 接收目标
列表，为每个 Agent 用 `magpieGatewayUrl` 创建一行；导入对话框预选 DSH 与 Codex，并列出其余
目标。对运行中的网关实测：DSH `authRequired: false`、105 个模型，真实回合回复 “OK”，并在
回合上记录了它的路由编码模型 id。

## 证据

- 导入 `{ agents: ["deepseek", "codex"] }` 创建了 `DeepSeek Harness（Magpie）` 与
  `Codex（Magpie）`，各 105 个网关模型。
- DSH 能力探测：`authRequired: false`、105 个模型、3 种权限模式。
- DSH 真实回合：回复 `OK`；该 assistant 回合的 `modelInfo.modelId` 正是请求的
  `dsh-route:<base64 route+model>`。
- 之前的 Codex Magpie 检查仍然成立（`magpie-verification.json`）。

## 决策

- 目录里的 `supported` 现在表示“引擎能拉起这个内置 Agent”，而不是“本版本测过它”。真正的
  门槛移到能力探测与逐轮结果上，界面本来就会展示——没有凭据的 Provider 会说清原因，而不是
  被隐藏。
- 归属校验不再按 `agentType` 过滤；会话由发送时所用的配置 id 固定，`send` 仍拒绝在既有
  对话上更换 Agent 或工作目录。
- DSH 的模型 id 是 `dsh-route:<base64 JSON [route, model]>`；选择器解码最后一段用于显示，
  值仍保留原始 id，Agent 收到的正是它自己声明的内容。
- 导入按目标分别进行，因为 Magpie 对不同 Agent 提供的启动材料不同（Codex/DSH/Claude/Bub
  用环境变量，Kimi/Grok/Pi 用生成的配置文件）。

## 限制

- 只有 DSH 与 Codex 对真实网关跑通。Claude、Pi、Kimi、Grok、Bub 可以创建行，但本轮未运行
  它们的适配器。
- DSH 需要其 npx 托管包；首次探测可能需要网络或热的 npm 缓存。
- 界面仍未提供按 Agent 的推理/权限选择器；DSH 声明了三种权限模式，输入区尚未呈现。
- 0.3.4 发布窗口做启动检查时，用户的 0.3.3 实例仍占用引擎 socket，因此没有对新包重跑真实
  引擎；协议证据来自上面的隔离运行，界面行为来自桩验证（25 项断言）。
