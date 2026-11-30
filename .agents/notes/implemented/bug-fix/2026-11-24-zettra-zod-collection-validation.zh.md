# 更新 Zettra 的 Zod 校验运行时

Status: implemented
Translation: current
[English](2026-11-24-zettra-zod-collection-validation.md)

## 摘要

CLI 和桌面运行时均固定使用 Zod 4.6.7，保留工作区其它锁定版本，并保持各方使用同一套校验实现。使用两个包管理器的锁定安装路径核对，对话与协作流程复跑。

[安全公告](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5)
