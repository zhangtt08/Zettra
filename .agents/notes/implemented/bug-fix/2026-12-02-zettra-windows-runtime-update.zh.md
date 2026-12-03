# 更新随包分发的 Windows 运行时依赖

Status: implemented
Translation: current
[English](2026-12-02-zettra-windows-runtime-update.md)

## 摘要

Windows CLI 与桌面运行时锁定已修复的 cross-spawn 和 ws 版本。CLI 同时更新 undici 6 和 tar 解包库。仅为已核对的确切版本设置发布年龄例外，其余依赖继续使用原有规则。

干净 PATH 实验复现了 DeepSeek Harness 登记成功后找不到 npx 的问题。桌面连接页显示实际依赖。把 npm 随包提供的实验新增了依赖审计告警，因此成品沿用外部 npm 的启动方式。

ACP、受管 Agent 和预览工具的解包入口使用 tar 8 的流输入接口。DeepSeek Harness 在 Windows 上并发写配置时，仅对临时文件共享冲突进行有界原子重命名重试。

源码归档复验暴露了全新目录依赖已生成 ACP 核心文件的问题。CLI 构建准备会先编译 ACP 核心工作区，再编译适配器。跳过安装脚本时也可重建。

Windows 下，DeepSeek Harness 会在绝对 PATH 项未检出启动器时回查 Node.js 标准安装目录。CLI 与桌面会话共用该查找逻辑。先前损坏的 PATH 启动器继续返回明确错误，相对路径与项目目录不会作为默认来源。运行仍依赖带 npm 的本机 Node.js。
