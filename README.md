# ⚡ Zettra · Windows 本地多 AI Agent 指挥与协作桌面工作台

<p align="center">
  <img src="./desktop/agent-studio/icon.svg" width="92" height="92" alt="Zettra Logo" />
</p>

<p align="center">
  <b>在一个极速原生桌面窗口里，像发微信一样用 <code>@Agent</code> 指挥多个 AI 编程助手协同工作！</b><br>
  自动发现本机 Codex / Claude Code / Qoder CN / ZCode / DeepSeek Harness · 对话内直达项目文件与 Git 差异审阅<br>
  多 Agent 顺序接力 & 隔离 Worktree 并行开发 · 100% 本地数据主权
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Version-v1.13.83-blue.svg" alt="Version" />
  <img src="https://img.shields.io/badge/License-Apache--2.0-blue.svg" alt="License" />
  <img src="https://img.shields.io/badge/Platform-Windows%2010%2F11%20x64-0078D6?logo=windows&logoColor=white" alt="Platform" />
  <img src="https://img.shields.io/badge/Core-Tauri%202%20%2B%20Rust%20%2B%20Node-DEA584?logo=rust&logoColor=white" alt="Tauri Rust" />
  <img src="https://img.shields.io/badge/Agents-Codex%20%7C%20Claude%20%7C%20Qoder%20%7C%20ZCode%20%7C%20ACP-purple" alt="Agents" />
  <img src="https://img.shields.io/badge/Privacy-100%25%20本地数据主权-brightgreen" alt="Local Privacy" />
</p>

<p align="center">
  <a href="./desktop/agent-studio/docs/build-from-source.md"><b>🛠️ 从源码构建</b></a> ·
  <a href="./desktop/agent-studio/使用说明.txt"><b>📖 快速上手</b></a> ·
  <a href="./ZETTRA.md"><b>📋 项目总览</b></a> ·
  <a href="./desktop/agent-studio/docs/distribution.md"><b>📜 分发与许可</b></a>
</p>

---

## 🆕 v1.13.83 最新版本亮点（2026-12-03）

- 🔍 **对话内项目改动直达审阅**：对话绑定本地 Git 项目后，从右上角「`⋯` → 文件与差异」即可就地查看项目文件树与相对 HEAD 的增删差异（含未跟踪文件与路径复制），无需切出对话页面！
- 🤝 **极简协作与并行界面**：接力页面在状态旁直接提供中断原因查看、当前步骤重试与成果预览；并行任务将历史收进标题栏，支持自动分工与手动分支一键切换，并可直达各独立分支的对话与代码差异！
- 📚 **侧栏智能分区与一体化设置**：侧栏按「置顶 / 收藏 / 最近对话」清晰排列，区分执行中与等待确认状态；设置页重塑为单面板横排分类，项目登记与工作区管理合二为一。
- 🔄 **GitHub 新版检测与跨版本恢复**：支持通过 GitHub Releases 检查软件更新，强化跨版本口令加密恢复与 DeepSeek Harness / Codex / Qoder CN 启动兼容。

---

## 📸 真实界面预览

<p align="center">
  <img src="./desktop/agent-studio/docs/preview-review.png" alt="Zettra v1.13.83 对话内项目文件与差异审阅" width="85%" />
  <br>
  <em><b>对话内就地审阅 Git 差异（浅色纸感主题）</b>：点击改动文件直达红绿增删对比，支持未跟踪文件预览与路径一键复制</em>
</p>

<p align="center">
  <img src="./desktop/agent-studio/docs/preview-menu.png" alt="Zettra 深色主题与会话内入口" width="48%" />
  <img src="./desktop/agent-studio/docs/preview-relay.png" alt="Zettra 多 Agent 顺序接力看板" width="48%" />
  <br>
  <em>左：石墨深色对话与项目入口菜单（支持直接交接给另一位 Agent） ｜ 右：多 Agent 顺序接力与断点重试看板</em>
</p>

<p align="center">
  <img src="./desktop/agent-studio/docs/preview.png" alt="Zettra @Agent 对话指派" width="80%" />
  <br>
  <em>行首键入 <code>@</code> 即可点名本机已连接的 Codex / Qoder CN 等助手发起协同任务</em>
</p>

---

## ⚡ 为什么需要 Zettra？

现在的 AI 编程工具越来越多（Codex、Claude Code、Qoder、ZCode、DeepSeek Harness……），但各自为战带来的痛点越来越明显：

1. **黑框终端割裂，多任务来回切屏**：同时开四五个命令行窗口，既看不到清晰的任务看板，也难以统一管理同一项目的上下文；
2. **不同 AI 各有所长，却没法自动“交棒”**：想让 Codex 先改核心架构、再让 Qoder CN 补测试与验收？以往只能靠自己手动复制粘贴上下文；
3. **多 Agent 同时改代码极易踩踏冲突**：缺乏隔离工作区调度，同时开工往往把 Git 工作树改乱；
4. **改完代码还要另开编辑器看 Diff**：无法在对话现场直接审阅哪些文件被改动或新增。

**Zettra 把它们统一收进一个克制、优雅、本地优先的 Windows 原生工作台：**  
你在同一个对话窗里写下需求、用 `@` 圈定执行者，剩下的规划拆解、接力交棒、并行沙箱隔离与改动 Diff 审阅全部在窗口内一站完成！

---

## ✨ 核心特性

- 💬 **`@Agent` 对话即指派，换行自动接力**
  - 在输入框行首键入 `@` 即可选择当前已连接的 Agent，单条直发对应助手；
  - 用 `Shift+Enter` 换行写多条指派（例如第一行 `@Codex` 检查分支回归风险，第二行 `@Qoder CN` 整理验收步骤），Zettra 会按原文顺序自动完成**接力交棒与上下文传递**！
- 🔍 **对话内文件树与 Git 差异审阅**
  - 绑定工作区后，无需切换软件即可直接在弹窗中核对 AI 改动的每一行代码与未跟踪文件。
- 🧠 **指挥协作模式（Commander）与实时看板**
  - 开启协作模式后，由主 Agent 自动筹划拆解任务分工并下发执行，协作看板实时可视化每个 Agent 的阶段状态、工具调用与最终产出。
- 🔀 **隔离 Worktree 并行开发**
  - 支持将多组独立子任务派发到互相隔离的 Git Worktree 中并行推进，完成后先审阅差异验收再导出结果，避免互相覆盖。
- ⚡ **自动发现本机 Agent + 极致原生桌面质感**
  - 自动探测本机已安装的 **Codex、ZCode、Qoder CN、DeepSeek Harness** 及各类 ACP 扩展；**Tauri 2 (Rust) + 原生 ES Module UI** 打造，后台引擎空闲自动释放，零卡顿。
- 🔒 **100% 本地数据主权与口令加密备份**
  - 项目路径、会话历史、任务图与协作进度全部保存在本机（`%LOCALAPPDATA%\local.agentstudio.desktop`）；支持口令加密备份导出与跨版本事务化安全恢复。

---

## 🏗️ 架构一览

Zettra 采用清晰稳定的四层架构设计（详见 [`desktop/agent-studio/docs/engine-architecture.md`](desktop/agent-studio/docs/engine-architecture.md)）：

| 层级 | 技术栈 | 职责说明 |
| :--- | :--- | :--- |
| **1. 桌面壳** | `Tauri 2 / Rust` | 原生窗口与自绘标题栏、托盘、Windows Job Object 进程回收、自动更新检查 |
| **2. 界面层** | `原生 ES Module` | `desktop/agent-studio/ui/`，无臃肿前端框架开销，毫秒级渲染对话、Diff 审阅与协作看板 |
| **3. 引擎宿主** | `Node.js` | `desktop/agent-studio/runtime/`，负责多 Agent 会话调度、接力编排、并行控制与加密备份 |
| **4. 引擎运行时** | `Lody CLI / ACP` | 基于本仓 [`apps/cli`](apps/cli) 与各 ACP 扩展构建，驱动各类本地 CLI 编程 Agent |

---

## 🛠️ 从源码构建（Windows x64）

本项目已通过公开源码边界核查，并随仓完整包含子模块与锁文件（`pnpm-lock.yaml`、`package-lock.json`、`Cargo.lock`）。

> **前置环境**：Windows 10/11 x64（Developer PowerShell for VS 2022）、Visual Studio C++ Build Tools & Windows SDK、Rust MSVC、WebView2、Git、Node.js `24.22.1`、pnpm `10.20.0`（Corepack）。

```powershell
# 1. 克隆本仓库
git clone https://github.com/zhangtt08/Zettra.git
cd Zettra

# 2. 安装工作区依赖（仅构建本地 CLI，跳过上游 Electron 壳下载）
$env:LODY_SKIP_ELECTRON_POSTINSTALL = '1'
corepack pnpm install --frozen-lockfile
Remove-Item Env:LODY_SKIP_ELECTRON_POSTINSTALL

# 3. 构建并同步本地 CLI 运行时
corepack pnpm --dir apps/electron run build:cli
corepack pnpm --dir apps/electron run sync:cli

# 4. 构建 Zettra 桌面端安装包
cd desktop/agent-studio
npm ci
npm ci --prefix runtime --ignore-scripts
npm run prepare:runtime
npm run build:local
```

构建完成后，可在 `desktop/agent-studio/src-tauri/target/release/bundle/nsis` 获取本地验证安装器（详见 [`build-from-source.md`](desktop/agent-studio/docs/build-from-source.md)）。

---

## 📜 开源许可与致谢

- Zettra 桌面端源码、宿主及 Lody 派生源码遵循 **[Apache-2.0 License](LICENSE)** 开源协议。
- 随包 CLI 运行时衍生自优秀的开源项目 **[LodyAI/Lody](https://github.com/LodyAI/Lody)**，由衷感谢上游社区的贡献！
- 关于随包依赖（如 `@loro-dev/flock-wasm`、Node、ZCode ACP）的第三方许可与合规发布规范，请参阅 [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md) 与 [`desktop/agent-studio/docs/distribution.md`](desktop/agent-studio/docs/distribution.md)。

---

## ⭐ 支持本项目

如果 **Zettra** 帮你更优雅、高效地驾驭了多个本地 AI 编程助手，欢迎点击右上角点亮一颗 **Star ⭐**！你的每一颗 Star 都是持续打磨和开源更新的最大动力！
