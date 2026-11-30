# Zettra 分发与许可

Zettra 由独立的桌面程序和随包 CLI 运行时组成。两者通过本地 IPC 通信。Zettra 桌面源码、宿主和基于 Lody 的源文件保留仓库的 [Apache-2.0 许可](../../../LICENSE)。这不改变依赖自己的授权，也不代表整个二进制安装包可只按 Apache-2.0 分发。

| 交付部分 | 许可与获取方式 |
| --- | --- |
| Zettra 桌面、运行时宿主 | 本仓代码、修订历史和构建脚本。依赖许可位于安装目录的 `notices/` 与 `runtime/THIRD-PARTY-NOTICES.txt`。 |
| 本地 Lody CLI | [Lody 上游](https://github.com/LodyAI/Lody) 与本仓的 CLI 源码、补丁和构建脚本。安装包附 `runtime/ENGINE-LICENSE`。 |
| `@loro-dev/flock-wasm@0.4.4` | 随包 CLI 直接导入其生成的 WASM 绑定。[npm 包](https://www.npmjs.com/package/%40loro-dev/flock-wasm/v/0.4.4)标记为 AGPL-3.0-only。npm 分发件含生成产物与许可证，当前核查未找到能与该版本生成产物对应的首选修改源码及完整生成脚本。 |
| Node、ZCode ACP 与其他依赖 | 按随包各自的 LICENSE 和 notices 提供。ZCode 的本地补丁与来源记录见 `runtime/zcode-acp/AGENT-STUDIO-MODIFICATIONS.txt` 和本仓 `open-source-baseline.json`。 |

对含 Flock 的 CLI 二进制，按 [AGPL 第 6 节](https://www.gnu.org/licenses/agpl-3.0.en.html#section6)处理其覆盖的组合运行时，备齐对应源码和生成、安装所需的脚本。从实际依赖和组合方式判断范围，桌面壳与宿主的许可证声明不能代替这一步。

发布步骤：

1. 从已记录的源码提交构建，保留所有许可文本、上游署名及修改说明。保存安装器、运行时哈希、锁文件和提交记录。
2. 从上游取得能对应 `flock-wasm@0.4.4` 的源码及构建材料并核对。如果无法取得，使用可提供对应源码的版本或替代依赖后重新构建。单独提供 npm 生成包、Lody 上游链接或 LICENSE 文本不足以补齐该项。
3. 公开安装包之前，按覆盖范围把对应源码和说明随包或在同一发布页提供。公布源码下载入口及 SHA256，按 [复现构建指南](build-from-source.md)提供命令。

Flock 上游的[技术说明](https://loro.dev/blog/crdt-is-not-enough)写明计划日后开放源码。2026-11-24 再次核查 0.4.4 的包资料，仍未找到匹配的首选修改源码及构建材料。提供 Zettra 源码快照时，公开构建者按锁文件获取依赖。包含当前 Flock 生成产物的成品用于本机验收。公开分发含该产物的 Windows 成品前，需补齐上面列出的对应源码及构建材料，或经验证后更换依赖。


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
- 本仓默认不内置更新地址：发布方用自己的 HTTPS 源并按上面格式提供文件即完成接入。
