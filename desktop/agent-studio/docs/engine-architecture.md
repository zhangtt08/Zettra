# Zettra 引擎架构与分层契约

> 本文说明 Zettra 桌面端的四层架构、引擎宿主契约，以及第三方引擎运行时的隔离边界。
> 目标：应用自身代码不直接依赖任何引擎内部协议细节，未来更换引擎只需实现同一宿主契约。

## 分层

```
┌──────────────────────────────────────────────┐
│ 1. 桌面壳 (src-tauri, Rust/WebView2)          │  窗口/托盘/自更新/进程作业管理
├──────────────────────────────────────────────┤
│ 2. 界面层 (ui/*.js, 无框架原生 ES Module)      │  对话/协作/设置，经 bridge RPC 通信
├──────────────────────────────────────────────┤
│ 3. 引擎宿主 (runtime/*.mjs, Zettra 自有代码)   │  会话/协作/备份/任务图 + 引擎进程守护
├──────────────────────────────────────────────┤
│ 4. 引擎运行时 (第三方, vendored npm 依赖)      │  lody-oss CLI（Apache-2.0）
└──────────────────────────────────────────────┘
```

- **第 3 层是 Zettra 自有的引擎宿主**：`bridge.mjs`（RPC 分发）、`collaboration.mjs`（多 Agent
  协作计划与材料化）、`task-graph.mjs`、`profile-backup.mjs`、`agent-homes.mjs` 等都是本项目的
  代码，向上对 UI 暴露稳定的 `chatSend / chatCatalog / chatRefresh / projects / idleStop …`
  动作面（见 `ui/app.js` 的 `bridge()` 封装）。
- **第 4 层是声明式第三方依赖**：Lody CLI 以固定版本的本地构建内嵌（交付包中的 `runtime/cli/`，
  Apache-2.0，许可文本见交付包 `runtime/ENGINE-LICENSE` 与 `THIRD-PARTY-NOTICES.txt`）。

## 宿主契约（引擎可替换的边界）

宿主、备份流程和前端的兼容字段仍与 Lody 有依赖，以下为本地协议的关键位置：

| 引擎专属标识 | 用途 | 隔离位置 |
| --- | --- | --- |
| `LODY_DATA_DIR` 等环境变量 | 引擎数据目录/平台声明 | `src-tauri/src/runtime.rs`（进程 spawn）+ `runtime/profile-backup.mjs`（资料切换） |
| `\\.\pipe\lody-oss-probe-*` / `lody-oss-control-*` | 引擎本地控制通道（引擎侧固定命名） | `runtime/local-client.mjs` |
| `x-lody-local-control` 请求头 | 引擎侧校验头（引擎侧固定值） | `runtime/local-client.mjs` |

替换引擎时只需：新引擎实现同一"本地控制通道 + 会话动作"行为，改写 `local-client.mjs` 的
通道寻址与 spawn 参数；第 2/3 层与全部 UI 契约保持不变。

## 品牌与指纹约定

- UI 与宿主代码的注释、令牌命名使用 Zettra 自有命名（`ui/studio.css` 设计令牌、
  `brand-spec.md`）；对第三方菜单/行为对齐的注释一律表述为 "upstream"。
- 不得移除或改写引擎侧固定的协议标识（见上表）——那是依赖契约，不是品牌指纹。
- 开源发布时：`THIRD-PARTY-NOTICES.txt` 必须包含 lody-oss 及全部 vendored 依赖的许可声明。
