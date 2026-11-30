# 从源码构建 Zettra

在 Windows x64 的 Developer PowerShell for VS 2022 执行下列命令。需要 Visual Studio C++ Build Tools 和 Windows SDK、Rust MSVC、WebView2、Git、Node.js 24.22.1 和 Corepack。根目录的 `packageManager` 固定 pnpm 10.20.0。首次安装需要访问锁文件指向的包仓库和上游子模块。

```powershell
# 从交付源码树的根目录开始。源码 ZIP 已包含子模块，使用 ZIP 时跳过下一行。
git submodule update --init --recursive
# Zettra 只构建本地 CLI，不下载上游 Electron 桌面壳。
$env:LODY_SKIP_ELECTRON_POSTINSTALL = '1'
corepack pnpm install --frozen-lockfile
Remove-Item Env:LODY_SKIP_ELECTRON_POSTINSTALL
corepack pnpm --dir apps/electron run build:cli
corepack pnpm --dir apps/electron run sync:cli

Set-Location desktop/agent-studio
npm ci
npm ci --prefix runtime --ignore-scripts
npm run prepare:runtime
npm run build:local
```

`build:local` 生成可供本机验证的 Windows 安装器，不需要发行方私钥。验证版使用独立应用标识 `local.agentstudio.desktop.localbuild`，与发布版分开保存数据。若未设置 `CARGO_TARGET_DIR`，到 `src-tauri/target/release/bundle/nsis` 取安装器。只验证不打包时运行 `npx --no-install tauri build --no-bundle --config src-tauri/tauri.local-build.conf.json -- --locked`。正式发版由维护者使用发行签名构建，私钥不进入源码树。

`prepare:runtime` 需要上游本地 CLI 及其 WASM、Agent 预设和原生模块。runtime 安装使用预编译分发件，跳过 ZCode 的远程升级通知脚本，该脚本使用 Unix shell 语法。请按顺序完成 `build:cli` 和 `sync:cli`，以免缺文件或混入旧版本。脚本会检查运行时内容并验证内置 Node 的官方摘要。

保留 `pnpm-lock.yaml`、桌面端两个 `package-lock.json`、`Cargo.lock` 与六个 Git 子模块提交。公开交付时，源码、安装器、变更说明及 SHA256 应指向同一构建记录。详见 [分发与许可](distribution.md)。
