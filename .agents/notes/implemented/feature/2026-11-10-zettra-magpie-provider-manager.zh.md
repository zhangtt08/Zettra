# Zettra 的 Magpie 提供商管理入口

Status: implemented
Translation: current

[English](2026-11-10-zettra-magpie-provider-manager.md)

## 摘要

Windows 设置页提供按需打开 Magpie「提供商」页的入口。桌面宿主从本机网关解析监听进程，核对进程身份和已验证的二进制后交给 Magpie。提供商编辑和凭据由 Magpie 管理，Zettra 通过现有的刷新和同步读取已保存的模型。

## 行为与验收

- 桌面动作只接收本机 HTTP 网关地址。Zettra 核对当前 Windows 会话内的唯一监听者，并在启动期间防止已验证文件被写入。已支持的 Magpie v0.1.1297 Windows x64 使用上游 `gui providers` 命令。其他版本提示从 Magpie 托盘打开。
- 上游优先交给相同配置目录的运行中图形实例。推理网关用于发现模型和推理，其公开调用标识没有提供商管理权限。[窗口交接](https://github.com/yetone/magpie/blob/v0.1.1297/internal/gui/app.go#L562) · [管理接口](https://github.com/yetone/magpie/blob/v0.1.1297/internal/gui/providers.go#L1100)
- Windows 发布编译检查和四档 Chromium 设置页验收通过。隔离 WebView2 验收拒绝了远程地址和无关本机服务，原 Magpie 进程打开 Providers，并通过管理接口用本机合成端点完成新增、编辑及删除。
