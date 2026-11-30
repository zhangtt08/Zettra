param(
    [ValidateSet('msvc', 'gnu')]
    [string]$Toolchain = 'msvc',
    [string]$MinGWBin,
    [string]$TargetDirectory,
    [switch]$Offline
)
$ErrorActionPreference = 'Stop'
$desktopRoot = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$previousBuildPath = $env:PATH
$previousBuildToolchain = $env:RUSTUP_TOOLCHAIN
$previousBuildTarget = $env:CARGO_TARGET_DIR
$previousBuildOffline = $env:CARGO_NET_OFFLINE
$previousUpdaterKey = $env:TAURI_SIGNING_PRIVATE_KEY
Push-Location $desktopRoot
try {
    $env:RUSTUP_TOOLCHAIN = "stable-x86_64-pc-windows-$Toolchain"
    if (!$env:TAURI_SIGNING_PRIVATE_KEY) {
        $keyPath = [IO.Path]::GetFullPath((Join-Path $desktopRoot '..\..\..\..\signing\UPDATER.key'))
        if (!(Test-Path -LiteralPath $keyPath -PathType Leaf)) { throw 'Set TAURI_SIGNING_PRIVATE_KEY to the Zettra updater signing key before building.' }
        $env:TAURI_SIGNING_PRIVATE_KEY = $keyPath
    }
    if ($Toolchain -eq 'gnu') {
        if (!$MinGWBin -or !(Test-Path -LiteralPath (Join-Path $MinGWBin 'gcc.exe'))) {
            throw 'GNU builds require -MinGWBin pointing to a MinGW-w64 bin directory.'
        }
        $env:PATH = "$MinGWBin;$env:PATH"
        if (!$TargetDirectory) {
            $TargetDirectory = Join-Path $env:USERPROFILE '.cache\agent-studio-target'
        }
        if ($TargetDirectory -match '[^\x00-\x7F]') {
            throw 'MinGW dlltool requires an ASCII-only Cargo target directory.'
        }
    }
    if ($TargetDirectory) {
        $env:CARGO_TARGET_DIR = [System.IO.Path]::GetFullPath($TargetDirectory)
    }
    $buildArguments = @('run', 'build', '--', '--', '--locked')
    if ($Offline) {
        $env:CARGO_NET_OFFLINE = 'true'
        $buildArguments += '--offline'
    }
    $builtRoot = [System.IO.Path]::GetFullPath($(if ($env:CARGO_TARGET_DIR) { $env:CARGO_TARGET_DIR } else { Join-Path $desktopRoot 'src-tauri\target' }))
    $releaseRoot = Join-Path $builtRoot 'release'
    $runtimeSource = Join-Path $desktopRoot 'runtime-dist'
    $runtimeOutput = [System.IO.Path]::GetFullPath((Join-Path $releaseRoot 'runtime'))
    if (!$runtimeOutput.StartsWith($builtRoot + '\', [StringComparison]::OrdinalIgnoreCase) -or
        $runtimeOutput -eq $runtimeSource -or !(Test-Path -LiteralPath (Join-Path $runtimeSource 'cli\index.js'))) {
        throw 'Invalid generated runtime output or missing staged runtime.'
    }
    for ($ancestor = $runtimeOutput; $ancestor; $ancestor = [System.IO.Path]::GetDirectoryName($ancestor)) {
        if ((Test-Path -LiteralPath $ancestor) -and ((Get-Item -LiteralPath $ancestor -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw "Refusing a linked build-output path: $ancestor"
        }
    }
    $running = Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($releaseRoot + '\', [StringComparison]::OrdinalIgnoreCase) }
    if ($running) { throw 'The native candidate is still in use; no runtime files were changed.' }
    if (Test-Path -LiteralPath $runtimeOutput) {
        $metadata = Get-Content -LiteralPath (Join-Path $runtimeOutput 'build-info.json') -Raw | ConvertFrom-Json
        if ($metadata.platform -ne 'local' -or !(Test-Path -LiteralPath (Join-Path $runtimeOutput 'cli\index.js')) -or
            (Get-ChildItem -LiteralPath $runtimeOutput -Recurse -Force | Where-Object { $_.Attributes -band [IO.FileAttributes]::ReparsePoint })) {
            throw 'Refusing to clean an unknown or linked runtime directory.'
        }
        Write-Host "Replacing generated candidate runtime: $runtimeOutput"
        Remove-Item -LiteralPath $runtimeOutput -Recurse -Force
    }
    New-Item -ItemType Directory -Path $releaseRoot -Force | Out-Null
    # Tauri overwrites resource files but does not remove obsolete hashed chunks.
    Copy-Item -LiteralPath $runtimeSource -Destination $runtimeOutput -Recurse
    & npm.cmd @buildArguments
    if ($LASTEXITCODE -ne 0) { throw "Tauri build failed with exit code $LASTEXITCODE" }
    $sourceFiles = @(Get-ChildItem -LiteralPath $runtimeSource -Recurse -File -Force)
    $outputFiles = @(Get-ChildItem -LiteralPath $runtimeOutput -Recurse -File -Force)
    if ($sourceFiles.Count -ne $outputFiles.Count) { throw 'Native runtime inventory differs from staged inputs.' }
    foreach ($file in $sourceFiles) {
        $relative = $file.FullName.Substring($runtimeSource.Length + 1)
        $copied = Join-Path $runtimeOutput $relative
        if (!(Test-Path -LiteralPath $copied -PathType Leaf) -or
            (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash -ne (Get-FileHash -LiteralPath $copied -Algorithm SHA256).Hash) {
            throw "Native runtime differs from staged input: $relative"
        }
    }
    Write-Host "Verified $($sourceFiles.Count) native runtime files against staged inputs."
    $version = (Get-Content -LiteralPath (Join-Path $desktopRoot 'package.json') -Raw | ConvertFrom-Json).version
    $setup = Join-Path $releaseRoot "bundle\nsis\Zettra_${version}_x64-setup.exe"
    $receipt = @{
        version = $version
        normalBuild = $true
        runtimeFilesVerified = $sourceFiles.Count
        agentHomesSha256 = (Get-FileHash -LiteralPath (Join-Path $desktopRoot 'runtime-dist\agent-homes.mjs') -Algorithm SHA256).Hash
        localClientSha256 = (Get-FileHash -LiteralPath (Join-Path $desktopRoot 'runtime-dist\local-client.mjs') -Algorithm SHA256).Hash
        exeSha256 = (Get-FileHash -LiteralPath (Join-Path $releaseRoot 'zettra.exe') -Algorithm SHA256).Hash
        setupSha256 = (Get-FileHash -LiteralPath $setup -Algorithm SHA256).Hash
        updaterSignatureSha256 = (Get-FileHash -LiteralPath "$setup.sig" -Algorithm SHA256).Hash
        clientSha256 = (Get-FileHash -LiteralPath (Join-Path $releaseRoot 'runtime\cli\agent-studio-client.js') -Algorithm SHA256).Hash
        cliSha256 = (Get-FileHash -LiteralPath (Join-Path $releaseRoot 'runtime\cli\index.js') -Algorithm SHA256).Hash
        bridgeSha256 = (Get-FileHash -LiteralPath (Join-Path $releaseRoot 'runtime\bridge.mjs') -Algorithm SHA256).Hash
        noticesSha256 = (Get-FileHash -LiteralPath (Join-Path $desktopRoot 'runtime-dist\task-notices.mjs') -Algorithm SHA256).Hash
        collaborationSha256 = (Get-FileHash -LiteralPath (Join-Path $releaseRoot 'runtime\collaboration.mjs') -Algorithm SHA256).Hash
        reviewSha256 = (Get-FileHash -LiteralPath (Join-Path $releaseRoot 'runtime\project-review.mjs') -Algorithm SHA256).Hash
        parallelSha256 = (Get-FileHash -LiteralPath (Join-Path $releaseRoot 'runtime\parallel.mjs') -Algorithm SHA256).Hash
        atomicSha256 = (Get-FileHash -LiteralPath (Join-Path $releaseRoot 'runtime\atomic-state.mjs') -Algorithm SHA256).Hash
        taskGraphSha256 = (Get-FileHash -LiteralPath (Join-Path $releaseRoot 'runtime\task-graph.mjs') -Algorithm SHA256).Hash
        projectContextSha256 = (Get-FileHash -LiteralPath (Join-Path $releaseRoot 'runtime\project-context.mjs') -Algorithm SHA256).Hash
        presetsSha256 = (Get-FileHash -LiteralPath (Join-Path $releaseRoot 'runtime\agent-presets.mjs') -Algorithm SHA256).Hash
    }
    $receipt | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $releaseRoot 'agent-studio-release.json') -Encoding UTF8
} finally {
    $env:PATH = $previousBuildPath
    $env:RUSTUP_TOOLCHAIN = $previousBuildToolchain
    $env:CARGO_TARGET_DIR = $previousBuildTarget
    $env:CARGO_NET_OFFLINE = $previousBuildOffline
    $env:TAURI_SIGNING_PRIVATE_KEY = $previousUpdaterKey
    Pop-Location
}
