# 本地模式首次启动即可获得真实 Agent 目录

Status: implemented
Translation: current

[English](2026-10-24-local-first-agent-catalog.md)

## 摘要

开源版本以本地模式启动、没有云端对端，在这种模式下从不创建内置 Codex/Claude
Provider 行：注册只由云端 remote bridge 挂接触发，而写入前的 Machine Flock
同步又要求一次远端传输确认，本地单机永远无法产生该确认。桌面桥接因此列出空的
聊天目录，上一次验收正是停在这里。现在注册在本地启动阶段直接开始，由平台所有者
构造的 Flock 协调器决定“已完成的同步在本地是否权威”。桌面宿主也会在报告引擎就绪
前等待隐式工作空间目录写出，因为空数据目录首次启动时该目录晚于套接字健康数毫秒
生成。全新数据目录下的真实引擎现已列出 1 个 Codex 配置并探测到 7 个模型、
`authRequired: false`；真实模型回合、重启恢复与跨重启上下文仍属于聊天阶段的验收。

## 证据

上一轮记录（`desktop/agent-studio/runtime/state/chat-integration/logs/2026-10-24.log`）
显示 `Starting in local platform mode`、`Loro meta room status: detached`、
`Streams RPC disabled: cloud Streams port unavailable`，并且完全没有 `[agent-config]`
记录。三个事实共同解释空目录：

1. `Lody.startBuiltinAgentRegistration()` 只能从 `Lody.attachRemoteBridge()` 到达，
   本地模式从不挂接远端桥。
2. 即使补上调用，`Lody.registerAgent()` 仍会等到 `hasCompletedInitialMetaSync()`；
   本地优先的创建路径把它解析为 `false`，没有任何传输会将其升级。
3. `MachineFlockSyncCoordinator` 只在 `report.transports.length > 0` 时认为
   `syncOnce()` 已确认，因此 `ensureBuiltinAgentConfigs` 即便执行也会退出。

三步各自都为云端工作空间服务——避免远端元数据尚未收敛就注册。缺陷在于：对没有
对端可收敛的平台，这成了唯一通路。

验证过程中还暴露了另一个首次启动缺陷：`bridge.mjs waitForReady` 把探测套接字健康
当作“引擎就绪”，但空数据目录会在其后数毫秒才创建隐式工作空间，桌面宿主随即读取
缺失的 `workspace-catalog.json`，整个启动失败。

## 决策

- `Lody.start()` 在 `cloudPort.kind === 'local'` 时直接启动内置注册；云端仍由
  bridge 挂接触发。`registerAgent()` 仅在该平台跳过初始 meta 同步等待：本地写入
  就是权威，没有可收敛的对象。
- Flock 确认策略属于协调器实例而非单次调用。调用方共享同一次在途同步，由发起方
  决定其他调用方收到的布尔值（实测：同一毫秒内由 `machine-row-write` 发起的同步
  让注册调用拿到 `false`）。`LoroDocumentManager.create({ localPlatform })` 以
  `requireRemoteConfirmation: false` 构造协调器；云端保持默认 `true`。
- `bridge.mjs` 在原有 45 秒期限内同时轮询 `health()` 与 `identity()`，使“就绪”
  意味着宿主真正要读取的目录已经存在。

## 影响范围

| 问题 | 回答 |
| --- | --- |
| 触发 | 本地平台每次启动；任意空数据目录的首次启动竞态。 |
| 扩散 | 只有本地模式传入 `requireRemoteConfirmation: false`，也只有本地启动在桥接之外注册。云端注册仍需挂接加 meta 同步。 |
| 恢复 | 注册失败沿用既有的有界重试（10 秒起、翻倍至 5 分钟）；桥接保留期限并在超时后报错。未新增保留状态。 |
| 原有行为 | 本地模式此前不注册任何配置却仍报 `chatReady: true`；现在会注册，空目录首次启动可能多花数百毫秒。 |
| 风险 | 本地平台上 Flock 文档仅本地持久，因此接受其解析结果不会冒充从未尝试过的云端确认；云端调用方仍要求成功的 `streams` 路由。 |
| 依赖 | 作者副本通过本地数据平面加入同一 Machine Flock room，启动时写入的行无需额外同步即可被 `chatCatalog` 看到。 |
| 结果 | 本地同步失败（`report.ok === false`）仍视为未确认并继续安排重试；新增调试行明确标注本地权威接受。 |

## 验证

- `pnpm --filter lody run typecheck` 通过（包含此前未复验的源码修正与本次改动）。
- `machine-flock-sync-coordinator.test.ts` 新增两个用例（本地权威接受零传输的已完成
  同步；失败报告仍视为未确认）。第一个做了变异校验：恢复旧的
  `transports.length > 0 && ok` 表达式后它变红，其余三个仍绿。
- 重新执行 `build:bundle`，并用 `sync-cli-dist.mjs`、`prepare-runtime.mjs` 暂存。
- 全新数据目录下的真实引擎：`chatCatalog` 返回
  `[{ name: "Codex", agentType: "codex" }]`，`chatRefresh` 返回
  `authRequired: false`、7 个模型、4 种模式。

## 限制

- 已验证配置目录与能力探测；真实回合、停止、重启恢复、跨重启上下文由
  `desktop/agent-studio/tests/chat-integration.mjs` 覆盖，不在本记录结论内。
- `bridge.mjs status()` 在 health + identity 后仍直接返回 `chatReady: true`，不读取
  目录，因此尚不能区分“引擎在跑”与“存在可用 Codex 配置”。留作下一步就绪拆分，
  不以缺乏证据的值作为完成标记。
- 本次只验证本地平台；云端依赖未改动的默认值。
