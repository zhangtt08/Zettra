# 交接可构建的 Zettra 源码

Status: implemented
Translation: current

[English](2026-11-18-zettra-source-handoff.md)

## 摘要

Zettra 源码交接记录实际 CLI 构建输入，并将无密钥验证构建和发行签名分开。当前上手说明随文本交付。分发组合运行时仍需补齐与生成件对应的 Flock 源码。

## 2026-11-30 公开仓库与成品复核

[公开仓库的源码清单](https://github.com/zhangtt08/Zettra/blob/main/ZETTRA-SOURCE-SNAPSHOT.json) 记录 v1.13.68，[发布页](https://github.com/zhangtt08/Zettra/releases) 没有发布记录。v1.13.71 本机源码候选包和便携包通过 SHA-256 复核。新版本需同步到公开仓，并由干净的公开源码检出验证构建。当前标签工作流生成更新日志，还需对齐 Zettra 版本、标题与 Windows 成品的构建和上传流程。公开贡献指南仍指向上游的仓库和反馈入口。 [工作流](https://github.com/zhangtt08/Zettra/blob/main/.github/workflows/release.yml) · [贡献指南](https://github.com/zhangtt08/Zettra/blob/main/CONTRIBUTING.md)

从 v1.13.71 的 CLI 打包片段解码出的 WASM，与 [Flock 0.4.4 npm 分发件](https://www.npmjs.com/package/@loro-dev/flock-wasm/v/0.4.4) 中的 `bundler/flock_wasm_bg.wasm` 逐字节一致，SHA-256 为 `16ca0dfb77f559cc64115fec5afcb34b50a0b13548f40acdc8f91baf708b0d3a`。分发件带许可证、绑定与生成件，本次核查未找到匹配的 Rust 源码及生成脚本。发布含该组件的组合运行时前，按 [分发说明](../../../../desktop/agent-studio/docs/distribution.md) 补齐对应源码及构建材料，或替换依赖并重建验收。

本机 v1.13.71 EXE 的 Authenticode 状态为 `NotSigned`。常规和紧凑界面各通过 452 项交互回归，实际 EXE 通过 6 项本机隔离检查。仍待从干净 Windows x64 环境验证安装、升级、数据保留与实际 Agent 执行。若提供自动更新，还需发行方 HTTPS 源、Tauri 更新签名和实机升级记录。
