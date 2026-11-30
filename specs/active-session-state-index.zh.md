# 活动会话状态索引

Status: landed（2026-11-03）
Translation: current

[英文](active-session-state-index.md)

交付清单第 12 行要求「长历史／多会话资源」以及「需扩展可验证活动状态索引」。历史那一半已经量过
（81 个会话／208 条存储回合，重启 1.4 秒且无历史扇出，`schedule-retention-v0250-9.json`）。
索引这一半并不存在。本文件记录审计到的事实、应当定成什么样的契约，以及在这一行能被勾选之前必须
成立的条件。它描述的不是已发布行为。

## 现状（已审计，附位置）

今天有四种东西都表达「这个会话正在活动」，但没有一种可以批量问：

- 会话文档里的 `meta.status.type`，取值 `running` / `initializing` / `requestPermission` / `idle`
  （`packages/shared/src/schema.ts:132-135`）。`chatList` 是在读完每一个文档之后按会话带上它
  （`apps/cli/src/agent-studio-client.ts:782-787`）。
- 权威的在飞回合上下文 `getActiveInvocationContext(sessionId)`
  （`apps/cli/src/session/session-execution-service.ts:5193`），背后是内存表
  `turnRuntimeBySession`（`:1016`）。它的 RPC 是 `session/get-active-invocation-context`，参数只有
  一个 sessionId（`packages/shared/src/local-machine-rpc.ts:175`）。没有批量入口，且进程重启即失。
- 写进存储回合行的回合状态（`setDispatchProcessing`，`session-execution-service.ts:5204-5217`），
  对外表现为 `AGENT_STUDIO_SESSION_BUSY`（“当前 Agent 仍在执行”，`agent-studio-client.ts:554-568`），
  界面则靠轮询 `chatRead` 自己再推导一次（`desktop/agent-studio/ui/app.js:663-670`）。
- `inbox_sessions` 的 `paused` / `blocked` / `active_execution` / `active_input` 列
  （`apps/cli/src/orchestration/inbox/sqlite.ts:102-105`），但只有按
  `(workspace_id, session_id)` 的点查（`:232`、`:794`、`:1000`）。该文件里唯一的索引是
  `:133` 的唯一性索引 `inbox_live_input`，没有任何面向活动的索引。

于是「N 个会话里谁在忙」的代价是 N 次 RPC 往返（实测每次均值 0.8 毫秒，81 次串行合计 64.7 毫秒；30 秒是超时上限而不是耗时）
（`agent-studio-client.ts:830-839`，命中第一个就抛“另一个会话正在执行，请先停止它再发送”）。
重启之后也没有「重启前在飞」的清单：监视器只在下一个回合真正触及该会话时才逐会话兜底
（`apps/cli/src/session/session-dispatch-watcher.ts:3183-3204`，其 `:3173` 自陈内存里的终止记录已不在）。
`last-shutdown.json` 只记 `{confirmed, exitCode}`（`desktop/agent-studio/runtime/bridge.mjs:35`）。
定时任务反而是正例：它们已经有活动索引 `schedule_runs_workspace_state` 和按状态过滤的查询
（`apps/cli/src/lib/schedules/schedule-store.ts:68`、`:100`）。

## 契约

一个只读查询，例如 `machine/session-activity-index`，为每一个「非空闲、被阻塞、有未释放的 Inbox
执行，或有到点调度」的会话返回一行，每行至少包含：

- `sessionId`、`workspaceId`、`configId`、`projectId` —— 只有身份，不含任何对话正文。
- `state` 以及 `source`，`source` 说明这一行由哪个权威给出（`sessionMeta` | `liveTurnContext` |
  `inboxRow` | `schedule`）。若同一会话的几个权威互相矛盾，必须报 `inconsistent` 并附上冲突取值，
  不允许悄悄选一个。
- 已知时的 `turnId` / `inputId`，以及该状态已维持多久 `sinceMs`。
- `authority`：来自内存上下文时为 `live`，来自存储元数据或 Inbox 行时为 `durable`。
- `asOf` 与 `revision`，让调用方能察觉两次读取之间索引已经移动。

同一份载荷还必须回答重启那个问题：引擎启动之后，索引要能把「回合被打断在半路」的会话列出来，
标记 `authority: durable` 并说明内存上下文为何不可用，让维护者看到待核对的积压，而不是靠逐个打开
会话才发现。

代价目标：一次查询、由本地索引支撑、不做逐会话 RPC。具体做法：仿照调度那一侧，为活动 Inbox 行补
一个覆盖 `session_id` 的索引；会话元数据仍然只需 O(元数据) 扫描（启动路径已如此，见
`session-dispatch-logic.ts:123`）；对内存已知的那些会话直接复用同一张上下文表。


## 实现接缝（2026-11-01 只读摸清，尚未落地任何改动）

- 请求模板在 `packages/shared/src/local-machine-rpc.ts:175`（单会话 `session/get-active-invocation-context`）；结果 schema 在 `packages/shared/src/local-machine-rpc.ts:71`，于 `packages/shared/src/local-machine-rpc.ts:394` 汇入 `packages/shared/src/local-machine-rpc.ts:426` 的响应联合。
- 服务端派发在 `apps/cli/src/lib/message-handler.ts:6644`：该 case 拼一个带 `type` 的结果并调用 `getActiveInvocationContext`／`getNativeWork`，本身没有逐会话归属校验，因此批量 case 必须继续只读信封已选中的那个服务实例。
- 活态权威：`apps/cli/src/session/session-execution-service.ts:1016` 是内存映射；`apps/cli/src/session/session-execution-service.ts:5193` 过滤已取消与释放失败的运行态，并在身份缺失时于 `apps/cli/src/session/session-execution-service.ts:5214` 抛错——批量版必须把这一条变成一行记录，而不是让整张索引失败。
- 持久权威：`apps/cli/src/orchestration/inbox/sqlite.ts:102` 存状态位，`apps/cli/src/orchestration/inbox/sqlite.ts:133` 是今天唯一的索引（唯一性约束），`apps/cli/src/orchestration/inbox/sqlite.ts:232` 是现在只按点查使用的活动判据，`apps/cli/src/orchestration/inbox/sqlite.ts:1055` 是已存在的唯一批量读（只看 `blocked=1`）。可对照的索引先例是 `apps/cli/src/lib/schedules/schedule-store.ts:68`。
- 待改造调用方：`apps/cli/src/agent-studio-client.ts:839` 对每个非空闲会话各付一次 RPC（实测每次均值 0.8 毫秒），并在 `apps/cli/src/agent-studio-client.ts:843` 给出拒绝文案；同一循环里的释放调用行为必须原样保留。
- 会打印或消费同一事实、必须一起改的其他界面：`apps/cli/src/mcp/lody-mcp-server.ts:1125`、`e2e/src/support/pages/agent-role-page.ts:274`、`desktop/agent-studio/tests/parallel-integration.mjs:84`、`desktop/agent-studio/tests/idle-gateway-integration.mjs:60`。
- 测试惯例：`packages/shared/tests/local-machine-rpc.test.ts:39` 是逐方法解析用例（不存在“方法清单”断言），存储用例在 `apps/cli/src/orchestration/inbox/inbox.test.ts:5` 用 `better-sqlite3`＋`mkdtempSync`，按文件运行 `corepack pnpm exec vitest run <文件>`。
## 目前已落地（2026-11-03 更新）

`apps/cli/src/session/session-activity-index.ts` 已实现本契约的行语义，并由 `apps/cli/tests/session-activity-index.test.ts` 的 10 条用例证明：每个知道该会话的权威各出一行、优先级 live＞durable＞metadata、不一致时报 `inconsistent` 并附 `conflict` 映射而不是偷偷择一、活态身份缺失时给 `state: blocked` 而不是让整次读取抛错、全空闲 profile 返回空行、行序确定、载荷只含标识。传输层自 2026-11-02/03 起全部接通：`packages/shared/src/local-machine-rpc.ts` 的请求/结果模式（`session/list-activity-index`）、`apps/cli/src/lib/message-handler.ts` 的派发 case、`apps/cli/src/agent-studio-client.ts` 已改造的调用方（发送路径里一次索引查询取代逐会话 RPC 循环；循环内的释放调用行为原样保留）、持久权威批量读 `InboxSqlite.activityStates`（复合主键即覆盖索引，EXPLAIN QUERY PLAN 用例证明）、执行服务上的 live/durable 权威方法。验收第 1—4 条全部通过（见下），证据在 `desktop/agent-studio/runtime/state/activity-scale/report-v110f-20261103.json`。
## 不是本能力的范围

它不是权限沙箱、不是调度器、也不是推断层：只如实汇报四个权威已经说了什么。它不得放宽现有的跨会话
归属校验——索引只暴露标识符与状态，绝不暴露消息正文或文件内容。它也不得把回合标记为已完成；那仍然
走既有的释放／确认路径，未确认释放的拒绝（`INBOX_EXECUTION_BLOCKED`）行为保持原样。

## 验收（四条全部通过，2026-11-03）

1. 单元测试：`apps/cli/tests/session-activity-index.test.ts` 10 条 + `apps/cli/src/orchestration/inbox/inbox-activity-query.test.ts` 4 条——各权威构造行、分歧报 `inconsistent`、全空闲空索引、只含标识（一条用例断言存储的 `config_json` 正文到不了调用方）。
2. 规模测试：`desktop/agent-studio/tests/activity-scale-integration.mjs` 构造 81 个真实私有会话；一次批量 RPC 找到与 81 次逐会话 RPC 完全相同的唯一在飞回合，载荷不含任何对话内容。
3. 重启测试：量具在回合进行中硬杀桥进程后重启，索引在任何会话被打开之前就把被中断会话列为 `durable` 行（inbox 权威）；重启后的引擎绝不把被杀回合认作 live。
4. 代价证明：同量具在 v110 运行时实测——81 次串行 RPC 46.3 毫秒 对比 一次批量 RPC 1.55 毫秒（`report-v110f-20261103.json` 的 `timings`）。

这些已全部记录在案，交付清单第 12 行的索引部分完成；该行剩余的 chatRead 40 回合翻页问题由清单另行跟踪。
