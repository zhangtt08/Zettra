# Zettra 分发与许可

Zettra 由独立的桌面程序和随包 CLI 运行时组成。两者通过本地 IPC 通信。桌面源码、运行时宿主和本仓 CLI 源码使用仓库的 [Apache-2.0 许可](../../../LICENSE)。随包依赖按各自的许可证分发。

| 交付部分 | 许可与获取方式 |
| --- | --- |
| Zettra 桌面、运行时宿主 | 本仓代码、修订历史和构建脚本。依赖许可位于安装目录的 `notices/` 与 `runtime/THIRD-PARTY-NOTICES.txt`。 |
| 随包 CLI | 上游项目为 [Lody](https://github.com/LodyAI/Lody)。本仓包含随包版本的 CLI 源码、补丁与构建脚本。安装包附 `runtime/ENGINE-LICENSE`。 |
| `@loro-dev/flock-wasm@0.4.4` | 本地会话存储通过 `loro-repo` 与 `streams-crdt` 引用其 WASM 绑定。仅排除云端迁移命令仍会包含该依赖。[npm 包](https://www.npmjs.com/package/%40loro-dev/flock-wasm/v/0.4.4)标记为 AGPL-3.0-only。npm 分发件含生成产物与许可证，当前核查未找到能与该版本生成产物对应的首选修改源码及完整生成脚本。 |
| Node、ZCode ACP 与其他依赖 | 按随包各自的 LICENSE 和 notices 提供。ZCode 的本地补丁与来源记录见 `runtime/zcode-acp/AGENT-STUDIO-MODIFICATIONS.txt` 和本仓 `open-source-baseline.json`。 |

对含 Flock 的 CLI 二进制，按 [AGPL 第 6 节](https://www.gnu.org/licenses/agpl-3.0.en.html#section6)处理其覆盖的组合运行时，备齐对应源码和生成、安装所需的脚本。从实际依赖和组合方式判断范围，桌面壳与宿主的许可证声明不能代替这一步。

发布步骤：

1. 从已记录的源码提交构建，保留所有许可文本、上游署名及修改说明。保存安装器、运行时哈希、锁文件和提交记录。
2. 从上游取得能对应 `flock-wasm@0.4.4` 的源码及构建材料并核对。如果无法取得，使用可提供对应源码的版本或替代依赖后重新构建。对应源码及构建材料需与实际分发的生成产物对应。
3. 公开安装包之前，按覆盖范围把对应源码和说明随包或在同一发布页提供。公布源码下载入口及 SHA256，按 [复现构建指南](build-from-source.md)提供命令。

Flock 上游的[技术说明](https://loro.dev/blog/crdt-is-not-enough)写明计划日后开放源码。2026-12-02 核查 npm 分发件，0.4.4 和 0.5.0 均提供生成产物、声明文件和许可证，两版的包资料均未指出对应源码提交。当前本机包使用 0.4.4。0.5.0 仍标记为 AGPL-3.0-only。

`package-release.ps1` 检查 CLI 清单中的 Flock WASM 依赖和实际运行时里的已知绑定。分块内联或改名后，已知绑定仍会停止正式装配。本机验收继续使用 [本地构建](build-from-source.md)。`-VerifyOnly` 用于核对成品与验收证据。`package-release.ps1` 会复核整棵运行时目录与构建输入，并要求正式流程的真实 Agent 验收。原始回执保留在本机验收目录，发布包中的启动回执仅含结果、检查数、验证方式和 EXE 摘要。

[Flock 的 MIT 版](https://registry.npmjs.org/@loro-dev%2fflock/4.5.2) 缺少当前 `loro-repo` 所需的二进制文件接口。合成 SQLite 迁移验证通过 JSON 保留了样例的 Flock 数据，同时以 Loro 快照保留了会话正文。旧版库打开数据库会改写文件，提取必须使用已停止写入的独立工作副本。完整迁移仍待实现和验证，见 [存储替换评估](../../../.agents/notes/proposed/architecture/2026-12-02-zettra-flock-storage-transition.zh.md)。


## GitHub 更新检查

桌面默认读取 [Zettra 的 GitHub 正式发布](https://github.com/zhangtt08/Zettra/releases)。启动约 15 秒后首次检查，在程序运行或驻留时每 6 小时复查。新版以桌面提醒及侧栏入口显示，用户可以在「设置 → 通用 → 软件更新」关闭自动检查或手动检查。正式发布的标签用稳定语义版本，例如 v1.14.0。只有分支提交或普通标签时，检查不会收到新版提示。

推送 Zettra 版本标签时，GitHub Actions 从标签指向的提交读取桌面版本、锁文件与 Tauri 版本，核对稳定语义版本是否一致。可在打标签前从源码根目录运行 `node desktop/agent-studio/scripts/check-release-version.mjs v1.13.77`，版本参数按当次发布替换。Zettra 标签流程只做校验，发布方在完成上述分发与验收步骤后创建正式 Release。

仅有版本说明的发布提供 GitHub 页面入口。发布方可以把签名安装器和同版本的 latest.json 一并上传到 GitHub 发布页。latest.json 中的下载地址指向上传的 HTTPS 安装器资产，签名须与应用内公钥匹配。用户主动选择安装后，现有校验和任务空闲检查继续生效。

## Tauri 更新源（HTTPS）格式

装配脚本在提供 `-UpdateBaseUrl <https 目录>` 时生成 `latest.json`（Tauri updater v1 格式），
随安装器放在同一 HTTPS 目录即可启用「设置 → 通用 → 检查更新」：

```json
{
  "version": "1.13.54",
  "platforms": { "windows-x86_64": { "url": "<https 安装器地址>", "signature": "<更新签名公钥对应内容>" } }
}
```

- `signature` 是安装器旁 `.sig` 文件的签名内容；验签公钥随发布方配置分发给 updater（生成密钥与 `.sig` 的流程见装配脚本）。
- 更新检查只下载校验后的安装器，不执行脚本；发布目录需 HTTPS 且不可列目录。
- 已配置的发布方 HTTPS 源优先。没有自定义源时使用内置的 GitHub 正式发布检查。
