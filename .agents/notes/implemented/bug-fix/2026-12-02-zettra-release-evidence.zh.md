# 核对 Zettra 完整运行时并保护本机验收证据

Status: implemented
Translation: current
[English](2026-12-02-zettra-release-evidence.md)

## 摘要

正式装配仍保留基于额度的临时例外，公开归档也会复制含本机测试路径的原始回执。现在正式流程执行既有验收项，并逐项核对运行时文件和原生构建。启动验收在装配前执行，发布包仅保留绑定 EXE 的启动摘要。Flock 源码检查覆盖 CLI 构建依赖和已知随包形态，包括内联的 WASM 绑定。本机证据核对和本地构建可继续。

PowerShell 回归覆盖运行时文件变化、公开摘要字段、改名后的 Flock 绑定和正式装配入口。签名公开安装包仍需要相应源码与完整验收证据。
