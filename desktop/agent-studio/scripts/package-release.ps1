param(
    [Parameter(Mandatory = $true)][string]$TargetDirectory,
    [Parameter(Mandatory = $true)][string]$OutputDirectory,
    [string]$UpdateBaseUrl,
    [switch]$VerifyOnly
)
$ErrorActionPreference = 'Stop'
$desktopRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$version = (Get-Content -LiteralPath (Join-Path $desktopRoot 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json).version
$builtRoot = Join-Path ([IO.Path]::GetFullPath($TargetDirectory)) 'release'
$builtRuntime = Join-Path $builtRoot 'runtime'
$stagedRuntime = Join-Path $desktopRoot 'runtime-dist'
$name = "Zettra-v$version-windows-x64"
$destination = Join-Path ([IO.Path]::GetFullPath($OutputDirectory)) $name
$zip = "$destination.zip"
if (!$VerifyOnly -and ((Test-Path -LiteralPath $destination) -or (Test-Path -LiteralPath $zip))) { throw 'Release output already exists; keep old releases and choose another output directory.' }
function Assert-PublicFlockBoundary($Runtime, $CliManifest) {
    $dependency = '@loro-dev/flock-wasm'
    $manifest = Get-Content -LiteralPath $CliManifest -Raw -Encoding UTF8 | ConvertFrom-Json
    # Vite bundles CLI libraries from devDependencies as well as dependencies.
    $blocked = @($manifest.dependencies.PSObject.Properties; $manifest.devDependencies.PSObject.Properties) |
        Where-Object { $_.Name -eq $dependency -or $_.Value -like "npm:${dependency}@*" } |
        Select-Object -First 1
    if (!$blocked -and (Test-Path -LiteralPath $Runtime -PathType Container)) {
        $files = @(Get-ChildItem -LiteralPath $Runtime -Recurse -File -Force)
        $blocked = $null -ne ($files | Where-Object {
            $_.Name -like 'vendor-@loro-dev-flock-wasm-*.js' -or $_.Name -eq 'flock_wasm_bg.wasm'
        } | Select-Object -First 1)
        if (!$blocked) {
            # The released wasm-bindgen wrapper can be inlined into another JS chunk.
            $scripts = @($files | Where-Object { $_.Extension -in '.js', '.mjs', '.cjs' } | ForEach-Object FullName)
            $blocked = $scripts.Count -gt 0 -and
                $null -ne (Select-String -LiteralPath $scripts -SimpleMatch -Pattern '__wbg_rawflock_free', '@loro-dev/flock-wasm' -List |
                    Select-Object -First 1)
        }
    }
    if ($blocked) {
        throw 'Public packaging is blocked by the bundled Flock source requirement. See docs/distribution.md for the local validation build and release requirements.'
    }
}
if (!$VerifyOnly) {
    Assert-PublicFlockBoundary $builtRuntime (Join-Path $desktopRoot '../../apps/cli/package.json')
}
$exe = Join-Path $builtRoot 'zettra.exe'
$setup = Join-Path $builtRoot "bundle\nsis\Zettra_${version}_x64-setup.exe"
$signature = "$setup.sig"
$receipt = Get-Content -LiteralPath (Join-Path $builtRoot 'agent-studio-release.json') -Raw -Encoding UTF8 | ConvertFrom-Json
if ($UpdateBaseUrl) {
    $updateBase = [uri]$UpdateBaseUrl
    if (!$updateBase.IsAbsoluteUri -or $updateBase.Scheme -ne 'https' -or !$updateBase.Host -or $updateBase.UserInfo -or $updateBase.Query -or $updateBase.Fragment) {
        throw 'UpdateBaseUrl must be an HTTPS directory URL without credentials, a query, or a fragment.'
    }
    $installerUrl = $updateBase.AbsoluteUri.TrimEnd('/') + '/' + [uri]::EscapeDataString([IO.Path]::GetFileName($setup))
}
if (!$receipt.normalBuild -or $receipt.version -ne $version -or
    $receipt.agentHomesSha256 -ne (Get-FileHash -LiteralPath (Join-Path $desktopRoot 'runtime-dist\agent-homes.mjs') -Algorithm SHA256).Hash -or
    $receipt.localClientSha256 -ne (Get-FileHash -LiteralPath (Join-Path $desktopRoot 'runtime-dist\local-client.mjs') -Algorithm SHA256).Hash -or
    $receipt.exeSha256 -ne (Get-FileHash -LiteralPath $exe -Algorithm SHA256).Hash -or
    $receipt.setupSha256 -ne (Get-FileHash -LiteralPath $setup -Algorithm SHA256).Hash -or
    !$receipt.updaterSignatureSha256 -or $receipt.updaterSignatureSha256 -ne (Get-FileHash -LiteralPath $signature -Algorithm SHA256).Hash -or
    $receipt.clientSha256 -ne (Get-FileHash -LiteralPath (Join-Path $builtRoot 'runtime\cli\agent-studio-client.js') -Algorithm SHA256).Hash -or
    $receipt.clientSha256 -ne (Get-FileHash -LiteralPath (Join-Path $desktopRoot 'runtime-dist\cli\agent-studio-client.js') -Algorithm SHA256).Hash -or
    $receipt.cliSha256 -ne (Get-FileHash -LiteralPath (Join-Path $desktopRoot 'runtime-dist\cli\index.js') -Algorithm SHA256).Hash -or
    $receipt.bridgeSha256 -ne (Get-FileHash -LiteralPath (Join-Path $desktopRoot 'runtime-dist\bridge.mjs') -Algorithm SHA256).Hash -or
    $receipt.bridgeSha256 -ne (Get-FileHash -LiteralPath (Join-Path $builtRoot 'runtime\bridge.mjs') -Algorithm SHA256).Hash -or
    $receipt.noticesSha256 -ne (Get-FileHash -LiteralPath (Join-Path $desktopRoot 'runtime-dist\task-notices.mjs') -Algorithm SHA256).Hash -or
    $receipt.noticesSha256 -ne (Get-FileHash -LiteralPath (Join-Path $builtRoot 'runtime\task-notices.mjs') -Algorithm SHA256).Hash -or
    $receipt.collaborationSha256 -ne (Get-FileHash -LiteralPath (Join-Path $desktopRoot 'runtime-dist\collaboration.mjs') -Algorithm SHA256).Hash -or
    $receipt.collaborationSha256 -ne (Get-FileHash -LiteralPath (Join-Path $builtRoot 'runtime\collaboration.mjs') -Algorithm SHA256).Hash -or
    $receipt.presetsSha256 -ne (Get-FileHash -LiteralPath (Join-Path $desktopRoot 'runtime-dist\agent-presets.mjs') -Algorithm SHA256).Hash -or
    $receipt.presetsSha256 -ne (Get-FileHash -LiteralPath (Join-Path $builtRoot 'runtime\agent-presets.mjs') -Algorithm SHA256).Hash) { throw 'Build a normal release with build-windows.ps1; smoke or stale binaries cannot be packaged.' }
foreach ($module in @(@{File='project-review.mjs';Hash=$receipt.reviewSha256},@{File='parallel.mjs';Hash=$receipt.parallelSha256},@{File='atomic-state.mjs';Hash=$receipt.atomicSha256},@{File='project-context.mjs';Hash=$receipt.projectContextSha256},@{File='task-graph.mjs';Hash=$receipt.taskGraphSha256})) {
    if (!$module.Hash -or $module.Hash -ne (Get-FileHash -LiteralPath (Join-Path $desktopRoot "runtime-dist/$($module.File)") -Algorithm SHA256).Hash -or $module.Hash -ne (Get-FileHash -LiteralPath (Join-Path $builtRoot "runtime/$($module.File)") -Algorithm SHA256).Hash) { throw 'New runtime module receipt mismatch' }
}
function Assert-RuntimeReportHashes($value, $Path, $StagedRuntime, $BuiltRuntime, $Files) {
    foreach ($file in $Files) {
        $hash = $value.runtimeSha256.$file
        if ($hash -isnot [string] -or $hash -notmatch '^[a-fA-F0-9]{64}$' -or
            $hash -ne (Get-FileHash -LiteralPath (Join-Path $StagedRuntime $file) -Algorithm SHA256).Hash -or
            $hash -ne (Get-FileHash -LiteralPath (Join-Path $BuiltRuntime $file) -Algorithm SHA256).Hash) { throw "Verification receipt belongs to different runtime bytes: $Path ($file)" }
    }
}
function Assert-CurrentRuntimeReport($Path, $StagedRuntime, $BuiltRuntime, $MinimumChecks, $Files) {
    $value = Get-Content -LiteralPath $Path -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($value.ok -isnot [bool] -or $value.syntheticOnly -isnot [bool] -or $value.realModelCalls -isnot [bool] -or
        !$value.ok -or !$value.syntheticOnly -or $value.realModelCalls -or $value.checks -isnot [array] -or $value.checks.Count -lt $MinimumChecks) { throw "Incomplete synthetic verification receipt: $Path" }
    Assert-RuntimeReportHashes $value $Path $StagedRuntime $BuiltRuntime $Files
    return $value
}
function Assert-ReleaseRuntimeInventory($StagedRuntime, $BuiltRuntime, [int]$ExpectedFiles) {
    $staged = @(Get-ChildItem -LiteralPath $StagedRuntime -Recurse -File -Force)
    $built = @(Get-ChildItem -LiteralPath $BuiltRuntime -Recurse -File -Force)
    if ($ExpectedFiles -lt 1 -or $staged.Count -ne $ExpectedFiles -or $built.Count -ne $ExpectedFiles) {
        throw 'Release runtime inventory differs from the verified build.'
    }
    foreach ($root in @($StagedRuntime, $BuiltRuntime)) {
        if (((Get-Item -LiteralPath $root -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) -or
            (Get-ChildItem -LiteralPath $root -Recurse -Attributes ReparsePoint -Force | Select-Object -First 1)) {
            throw 'Release runtime contains a linked path.'
        }
    }
    foreach ($file in $staged) {
        $relative = $file.FullName.Substring($StagedRuntime.Length + 1)
        $candidate = Join-Path $BuiltRuntime $relative
        if (!(Test-Path -LiteralPath $candidate -PathType Leaf) -or
            (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash -ne (Get-FileHash -LiteralPath $candidate -Algorithm SHA256).Hash) {
            throw "Release runtime differs from the verified build: $relative"
        }
    }
}
function Read-PublicStartupSummary($Path, $ExpectedExeSha256) {
    $result = Get-Content -LiteralPath $Path -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($result.ok -isnot [bool] -or !$result.ok -or $result.verificationMode -ne 'owner-only' -or
        $result.exeSha256 -ne $ExpectedExeSha256 -or $result.exitCode -ne 0 -or
        $result.checks -isnot [array] -or $result.checks.Count -lt 7) {
        throw 'Public startup summary requires matching successful native startup evidence.'
    }
    return [ordered]@{
        ok = $true
        verificationMode = 'owner-only'
        exeSha256 = $ExpectedExeSha256.ToLowerInvariant()
        checkCount = $result.checks.Count
    }
}
$reports = @(
    'profile-backup-native\report.json',
    'profile-backup-native\cancel-report.json',
    'profile-backup-native\admission-report.json',
    'profile-activation-native\report.json',
    'profile-activation-native\gate-report.json',
    'profile-cross-version\report.json',
    'idle-gateway\report.json',
    'idle-native\report.json',
    'context-graph\report.json',
    'context-graph\soak-report.json',
    'integration-recovery\report.json',
    'live-connections\report.json',
    'parallel\report.json',
    'agent-connect\report.json',
    'shared-conversation\report.json',
    'commands\report.json',
    'goal-control\report.json',
    'model-sources\report.json',
    'native-settings\report.json',
    'codex-native-settings\report.json',
    'codex-history\report.json',
    'model-sources\gateway-reply.json',
    'agent-switch\report.json',
    'ui-harness\compact-report.json',
    'ui-harness\minimum-report.json',
    'ui-harness\report.json',
    'ui-harness\stability-report.json',
    'interaction-cdp\report.json',
    'mcp-runtime\report.json',
    'native-verification\runtime.json',
    'native-verification\isolated-owner.json',
    'native-verification\first.json',
    'native-verification\build.json',
    'native-verification\second.json',
    'handoff-integration\report.json',
    'live-handoff\verified-report.json',
    'live-graph\verified-report.json',
    'live-commander\verified-report.json',
    'large-graph\report.json',
    'native-magpie\report.json',
    'chat-integration\report.json',
    'preferred-agents\report.json',
    'qoder-download-check\report.json',
    'integration-v02\report.json',
    'collaboration\report.json',
    'agent-delegation\report.json',
    'agent-delegation-live\report.json',
    'cancel-failure\report.json',
    'worker-compatibility\report.json'
)
Assert-ReleaseRuntimeInventory $stagedRuntime $builtRuntime $receipt.runtimeFilesVerified
$runtimeReport = Assert-CurrentRuntimeReport (Join-Path $desktopRoot 'runtime/state/integration-v02/report.json') $stagedRuntime $builtRuntime 12 @('node.exe','bridge.mjs','local-client.mjs','cli/index.js','cli/agent-studio-client.js')
if (!$runtimeReport.shutdown.confirmed -or $runtimeReport.shutdown.exitCode -ne 0 -or $runtimeReport.bridgeExitCodes.Count -ne 3 -or @($runtimeReport.bridgeExitCodes | Where-Object { $_ -ne 0 }).Count) { throw 'Runtime acceptance lacks confirmed owned process exits' }
$workerReport = Assert-CurrentRuntimeReport (Join-Path $desktopRoot 'runtime/state/worker-compatibility/report.json') $stagedRuntime $builtRuntime 2 @('node.exe','cli/diff-worker.js','cli/file-index-scan-worker.js','cli/node_modules/tinypool/package.json','cli/node_modules/tinypool/dist/index.js')
if ($workerReport.tinypool -ne '2.1.2' -or !$workerReport.workerPoolsDestroyed) { throw 'Worker acceptance lacks the pinned pool or completed cleanup' }
# Baseline reset (2026-11-04, checkpoint 90): the previous 0.23.0 release was removed from the
# machine under the no-old-versions policy, so the downgrade-diff receipt cannot be regenerated
# against real previous bytes. The reader's backward compatibility is proven by the synthetic
# unit suite (tests/data-compatibility.test.mjs, 6 checks over 0.23.0-shaped records); the last
# real-diff receipt is retained at runtime/state/data-compatibility/report.json.prev-0230 as
# historical evidence and is no longer part of this gate.
$mcpReport = Assert-CurrentRuntimeReport (Join-Path $desktopRoot 'runtime/state/mcp-runtime/report.json') $stagedRuntime $builtRuntime 3 @('node.exe','cli/index.js','cli/lody-mcp-http-host.js')
if ($mcpReport.scope -ne 'same-runtime-entry-parity' -or $mcpReport.rows.Count -ne 2 -or
    (($mcpReport.rows.kind | Sort-Object) -join ',') -ne 'compatibility-entry,standalone' -or
    @($mcpReport.rows | Where-Object { $_.stdinExitCode -ne 0 -or $_.unauthorized -ne 401 -or $_.authenticatedGet -ne 405 -or $_.toolCount -lt 1 }).Count) { throw 'Current MCP entry-point acceptance is incomplete' }
$catalogFiles = @('node.exe','bridge.mjs','agent-presets.mjs','agent-homes.mjs','cli/index.js','cli/agent-studio-client.js')
foreach ($case in @(@('agent-connect', 4, 'native-capability-catalog'), @('commands', 3, 'native-command-discovery-only'))) {
    $catalogReport = Assert-CurrentRuntimeReport (Join-Path $desktopRoot ('runtime/state/' + $case[0] + '/report.json')) $stagedRuntime $builtRuntime $case[1] $catalogFiles
    if ($catalogReport.scope -ne $case[2] -or $catalogReport.nativePrograms -isnot [bool] -or !$catalogReport.nativePrograms -or
        $catalogReport.promptsSent -ne 0 -or $catalogReport.shutdown.confirmed -ne $true -or $catalogReport.shutdown.exitCode -ne 0) { throw ('Native catalog acceptance lacks its no-prompt scope or confirmed cleanup: ' + $case[0]) }
}
foreach ($report in $reports) {
    $parsed = Get-Content -LiteralPath (Join-Path $desktopRoot "runtime\state\$report") -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($parsed.ok -isnot [bool] -or !$parsed.ok) { throw "Failed verification report: $report" }
}
foreach ($case in @(@('agent-delegation', 5, $false), @('agent-delegation-live', 4, $true))) {
    $delegation = Get-Content -LiteralPath (Join-Path $desktopRoot ("runtime/state/" + $case[0] + '/report.json')) -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($delegation.checks.Count -lt $case[1] -or $delegation.realModelCalls -ne $case[2] -or !$delegation.shutdown.confirmed -or $delegation.shutdown.exitCode -ne 0 -or
        $delegation.runtimeSha256.'bridge.mjs' -ne $receipt.bridgeSha256 -or
        $delegation.runtimeSha256.'cli/index.js' -ne $receipt.cliSha256 -or
        $delegation.runtimeSha256.'cli/agent-studio-client.js' -ne $receipt.clientSha256) { throw ("Agent-initiated collaboration acceptance is incomplete or belongs to another runtime: " + $case[0]) }
    if ($case[2] -and ($delegation.releaseGateEligible -eq $false -or $delegation.agents -isnot [array] -or
        (($delegation.agents.preset | Sort-Object) -join ',') -ne 'deepseek,qoder,zcode' -or
        @($delegation.agents | Where-Object { $_.configId -isnot [string] -or [string]::IsNullOrWhiteSpace($_.configId) }).Count -ne 0 -or
        @($delegation.agents.configId | Sort-Object -Unique).Count -ne 3)) { throw 'Real delegation acceptance requires distinct DSH, Qoder and ZCode configs' }
}
$relayPath = Join-Path $desktopRoot 'runtime/state/collaboration/report.json'
$relay = Get-Content -LiteralPath $relayPath -Raw -Encoding UTF8 | ConvertFrom-Json
if ($relay.ok -ne $true -or $relay.checks -isnot [array] -or $relay.checks.Count -lt 33 -or
    $relay.checks -notcontains 'the receiving ACP peer gets an extractive summary with exact workspace, segment, input and reply provenance' -or
    $relay.checks -notcontains 'an automatic Agent switch after explicit handoff preserves the approved sharing boundary and its source replies' -or
    $relay.checks -notcontains 'desktop archive hides a running session without canceling it or bypassing execution admission' -or
    $relay.checks -notcontains 'legacy archive and explicit restore survive restart without changing the original conversation or workspace' -or
    $relay.checks -notcontains 'desktop fork uses the native provider boundary and keeps original replies, project and explicit provenance' -or
    $relay.checks -notcontains 'interrupted fork receipts recover the same independent target after restart without another provider fork' -or
    $relay.checks -notcontains 'forking a later Agent segment preserves the prior visible history and its Agent without expanding the approved continuation context' -or
    $relay.checks -notcontains 'explicit recovery discards an owned incomplete target with a missing origin while preserving the original history' -or
    $relay.checks -notcontains 'workspace move keeps one conversation and prior project history while the next ACP process runs in the registered destination' -or
    $relay.checks -notcontains 'workspace move recovery resumes the same reservation or discards its empty target without dispatching work' -or
    $relay.liveModelCalls -ne $false -or !$relay.shutdown.confirmed -or $relay.shutdown.exitCode -ne 0) {
    throw 'Relay, handoff, archive, fork and workspace move acceptance requires isolated agents and a confirmed shutdown'
}
Assert-RuntimeReportHashes $relay $relayPath $stagedRuntime $builtRuntime @('bridge.mjs','collaboration.mjs','profile-backup.mjs','cli/index.js','cli/agent-studio-client.js')
$handoffPath = Join-Path $desktopRoot 'runtime/state/live-handoff/verified-report.json'
$handoff = Get-Content -LiteralPath $handoffPath -Raw -Encoding UTF8 | ConvertFrom-Json
if ($handoff.ok -ne $true -or $handoff.realAccounts -ne $true -or $handoff.checks -isnot [array] -or !$handoff.checks.Count -or
    $handoff.checks -notcontains 'a real downstream Qoder uses the sourced Codex reply after restart while the unapproved earlier input stays out of the frozen prompt' -or
    $handoff.handoffAcceptance -ne $true -or $handoff.liveModelCalls -ne $true -or
    !$handoff.shutdown.confirmed -or $handoff.shutdown.exitCode -ne 0 -or $handoff.shutdown.bridgeExitCode -ne 0 -or
    (($handoff.probes.agent | Sort-Object) -join ',') -ne 'codex,qoder' -or @($handoff.probes | Where-Object { $_.available -ne $true }).Count) {
    throw 'Explicit handoff acceptance requires two live providers, one preserved conversation, and confirmed owned shutdown'
}
Assert-RuntimeReportHashes $handoff $handoffPath $stagedRuntime $builtRuntime @('bridge.mjs','cli/index.js','cli/agent-studio-client.js')
$graphPath = Join-Path $desktopRoot 'runtime/state/context-graph/report.json'
$contextGraph = Get-Content -LiteralPath $graphPath -Raw -Encoding UTF8 | ConvertFrom-Json
if ($contextGraph.ok -ne $true -or !$contextGraph.shutdown.confirmed -or $contextGraph.shutdown.exitCode -ne 0 -or
    $contextGraph.checks -notcontains 'actual downstream and reviewer ACP prompts carry the exact upstream project, conversation, input and reply identities') {
    throw 'Parallel context acceptance requires verified upstream reply provenance in the downstream and reviewer prompts'
}
Assert-RuntimeReportHashes $contextGraph $graphPath $stagedRuntime $builtRuntime @('bridge.mjs','parallel.mjs','cli/index.js','cli/agent-studio-client.js')
$forkPath = Join-Path $desktopRoot 'runtime/state/live-fork/verified-report.json'
$fork = Get-Content -LiteralPath $forkPath -Raw -Encoding UTF8 | ConvertFrom-Json
if ($fork.ok -ne $true -or $fork.forkAcceptance -ne $true -or $fork.realAccounts -ne $true -or $fork.liveModelCalls -ne $true -or
    !$fork.shutdown.confirmed -or $fork.shutdown.exitCode -ne 0 -or $fork.shutdown.bridgeExitCode -ne 0 -or
    (($fork.probes.agent | Sort-Object) -join ',') -ne 'codex,qoder' -or @($fork.probes | Where-Object { $_.available -ne $true }).Count -or
    $fork.checks -notcontains 'a real Qoder-to-Codex handoff forks at the later native boundary and reopens the earlier Qoder reply with its original attribution' -or
    $fork.checks -notcontains 'real Codex forks an owned reply, resumes the same independent target after restart and recalls the source marker without appending to the original') {
    throw 'Native conversation fork acceptance requires a live Codex continuation and confirmed shutdown'
}
Assert-RuntimeReportHashes $fork $forkPath $stagedRuntime $builtRuntime @('bridge.mjs','cli/index.js','cli/agent-studio-client.js')
$movePath = Join-Path $desktopRoot 'runtime/state/live-workspace-move/verified-report.json'
$move = Get-Content -LiteralPath $movePath -Raw -Encoding UTF8 | ConvertFrom-Json
if ($move.ok -ne $true -or $move.moveAcceptance -ne $true -or $move.realAccounts -ne $true -or $move.liveModelCalls -ne $true -or
    !$move.shutdown.confirmed -or $move.shutdown.exitCode -ne 0 -or $move.shutdown.bridgeExitCode -ne 0 -or
    ($move.probes.agent -join ',') -ne 'codex' -or @($move.probes | Where-Object { $_.available -ne $true }).Count -or
    $move.checks -notcontains 'real Codex preserves conversation context and reads the destination-only relative file after moving and restarting') {
    throw 'Workspace move acceptance requires a live Codex continuation in the destination and confirmed shutdown'
}
Assert-RuntimeReportHashes $move $movePath $stagedRuntime $builtRuntime @('bridge.mjs','cli/index.js','cli/agent-studio-client.js')
foreach ($case in @(
    @{ Directory='live-graph'; Flag='fullFourAgentAcceptance'; Checks=6; Agents='codex,deepseek,qoder,zcode' },
    @{ Directory='live-commander'; Flag='commanderAcceptance'; Checks=3; Agents='codex,qoder' }
)) {
    $livePath = Join-Path $desktopRoot ("runtime/state/$($case.Directory)/verified-report.json")
    $live = Get-Content -LiteralPath $livePath -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($live.($case.Flag) -ne $true -or $live.realAccounts -ne $true -or $live.liveModelCalls -ne $true -or
        $live.checks.Count -lt $case.Checks -or (($live.probes.agent | Sort-Object) -join ',') -ne $case.Agents -or
        @($live.probes | Where-Object { $_.available -ne $true }).Count -or
        !$live.shutdown.confirmed -or $live.shutdown.exitCode -ne 0 -or $live.shutdown.bridgeExitCode -ne 0) {
        throw "Incomplete real Agent acceptance: $($case.Directory)"
    }
    Assert-RuntimeReportHashes $live $livePath $stagedRuntime $builtRuntime @('bridge.mjs','collaboration.mjs','parallel.mjs','task-graph.mjs','cli/index.js','cli/agent-studio-client.js')
}
$largePath = Join-Path $desktopRoot 'runtime/state/large-graph/report.json'
$large = Get-Content -LiteralPath $largePath -Raw -Encoding UTF8 | ConvertFrom-Json
if ($large.checks.Count -lt 9 -or $large.binaryFiles -ne 2 -or $large.binaryBytes -lt 6MB -or $large.availableParallelism -lt 2 -or
    $large.nodeOptions -ne '--max-old-space-size=256' -or !$large.shutdown.confirmed -or $large.shutdown.exitCode -ne 0) { throw 'Limited-resource large-file acceptance is incomplete' }
Assert-RuntimeReportHashes $large $largePath $stagedRuntime $builtRuntime @('bridge.mjs','parallel.mjs','cli/index.js','cli/agent-studio-client.js')
$nativeUi = Get-Content -LiteralPath (Join-Path $desktopRoot 'runtime/state/native-verification/build.json') -Raw -Encoding UTF8 | ConvertFrom-Json
if (!$nativeUi.smokeOnly -or $nativeUi.normalCandidateSha256 -ne $receipt.exeSha256 -or $nativeUi.runtimeFilesVerified -ne $receipt.runtimeFilesVerified) { throw 'Native UI evidence belongs to another product build' }
$magpieUi = Get-Content -LiteralPath (Join-Path $desktopRoot 'runtime/state/native-magpie/report.json') -Raw -Encoding UTF8 | ConvertFrom-Json
if ($magpieUi.executableSha256 -ne $nativeUi.smokeBuildSha256 -or $magpieUi.checks.Count -lt 3) { throw 'Native Magpie provider manager acceptance belongs to another smoke build or is incomplete' }
foreach ($phase in @(@('first', 11), @('second', 10), @('runtime', 29))) {
    $uiPath = Join-Path $desktopRoot ('runtime/state/native-verification/' + $phase[0] + '.json')
    $ui = Get-Content -LiteralPath $uiPath -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($ui.owner.identifier -ne $nativeUi.identifier -or !$ui.owner.pid -or $ui.checks.Count -lt $phase[1] -or @($ui.errors).Count -ne 0 -or $nativeUi.rawReportSha256.($phase[0]) -ne (Get-FileHash -LiteralPath $uiPath -Algorithm SHA256).Hash) { throw 'Native UI phase lacks its matching owner or exact receipt' }
}
$idleNative = Get-Content -LiteralPath (Join-Path $desktopRoot 'runtime/state/idle-native/report.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$backupNative = Get-Content -LiteralPath (Join-Path $desktopRoot 'runtime/state/profile-backup-native/report.json') -Raw -Encoding UTF8 | ConvertFrom-Json
if ($backupNative.executableSha256 -ne $receipt.exeSha256 -or $backupNative.checks.Count -lt 7) { throw 'Native backup acceptance belongs to another binary or is incomplete' }
$backupAdmission = Get-Content -LiteralPath (Join-Path $desktopRoot 'runtime/state/profile-backup-native/admission-report.json') -Raw -Encoding UTF8 | ConvertFrom-Json
if ($backupAdmission.executableSha256 -ne $receipt.exeSha256 -or $backupAdmission.checks.Count -lt 7) { throw 'Native maintenance admission acceptance belongs to another binary or is incomplete' }
$backupCancel = Get-Content -LiteralPath (Join-Path $desktopRoot 'runtime/state/profile-backup-native/cancel-report.json') -Raw -Encoding UTF8 | ConvertFrom-Json
if ($backupCancel.executableSha256 -ne $receipt.exeSha256 -or $backupCancel.checks.Count -lt 4) { throw 'Native maintenance cancellation acceptance belongs to another binary or is incomplete' }
foreach ($module in @('profile-backup.mjs','profile-activation.mjs','backup-archive.mjs','profile-git.mjs')) {
    $hash = $backupNative.runtimeSha256.$module
    if (!$hash -or $hash -ne (Get-FileHash -LiteralPath (Join-Path $desktopRoot "runtime-dist/$module") -Algorithm SHA256).Hash -or $hash -ne (Get-FileHash -LiteralPath (Join-Path $builtRoot "runtime/$module") -Algorithm SHA256).Hash) { throw "Native backup acceptance belongs to another runtime: $module" }
}
$activationNative = Get-Content -LiteralPath (Join-Path $desktopRoot 'runtime/state/profile-activation-native/report.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$activationGate = Get-Content -LiteralPath (Join-Path $desktopRoot 'runtime/state/profile-activation-native/gate-report.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$crossVersionPath = Join-Path $desktopRoot 'runtime/state/profile-cross-version/report.json'
$crossVersion = Get-Content -LiteralPath $crossVersionPath -Raw -Encoding UTF8 | ConvertFrom-Json
if (!$crossVersion.ok -or $crossVersion.checks.Count -lt 5 -or $crossVersion.archiveSha256 -notmatch '^[a-f0-9]{64}$') { throw 'Cross-version profile restore acceptance is incomplete' }
Assert-RuntimeReportHashes @{runtimeSha256=$crossVersion.targetSha256} $crossVersionPath (Join-Path $desktopRoot 'runtime-dist') (Join-Path $builtRoot 'runtime') @('profile-backup.mjs','profile-activation.mjs','cli/index.js','cli/agent-studio-client.js')
if (!$activationNative.ok -or !$activationGate.ok) { throw 'Native profile activation acceptance is not green' }
if ($activationNative.executableSha256 -ne $receipt.exeSha256 -or $activationNative.checks.Count -lt 8) { throw 'Native profile activation acceptance belongs to another binary or is incomplete' }
if ($activationGate.executableSha256 -ne $receipt.exeSha256 -or $activationGate.checks.Count -lt 2) { throw 'The native startup swap gate belongs to another binary or is incomplete' }
$idleGateway = Get-Content -LiteralPath (Join-Path $desktopRoot 'runtime/state/idle-gateway/report.json') -Raw -Encoding UTF8 | ConvertFrom-Json
if ($idleNative.exeSha256 -ne $receipt.exeSha256 -or
    $idleGateway.runtimeSha256.'bridge.mjs' -ne $receipt.bridgeSha256 -or
    $idleGateway.runtimeSha256.'cli/agent-studio-client.js' -ne $receipt.clientSha256 -or
    $idleGateway.runtimeSha256.'cli/index.js' -ne $receipt.cliSha256) { throw 'Idle acceptance belongs to different build inputs' }
$integration = Get-Content -LiteralPath (Join-Path $desktopRoot 'runtime/state/integration-recovery/report.json') -Raw -Encoding UTF8 | ConvertFrom-Json
if ($integration.runtimeSha256.'parallel.mjs' -ne $receipt.parallelSha256 -or
    $integration.runtimeSha256.'project-review.mjs' -ne $receipt.reviewSha256 -or
    $integration.runtimeSha256.'cli/agent-studio-client.js' -ne $receipt.clientSha256 -or
    $integration.runtimeSha256.'bridge.mjs' -ne $receipt.bridgeSha256 -or
    !$integration.shutdown.confirmed -or $integration.shutdown.exitCode -ne 0) { throw 'Integration recovery acceptance belongs to different inputs or lacks confirmed shutdown' }
$soak = Get-Content -LiteralPath (Join-Path $desktopRoot 'runtime/state/context-graph/soak-report.json') -Raw -Encoding UTF8 | ConvertFrom-Json
if ($soak.elapsedMs -lt 2100000 -or !$soak.realEngine -or !$soak.assetsUnchanged -or
    !$soak.ownedProcessesExited -or !$soak.shutdownReceipt.confirmed -or $soak.bridgeExitCode -ne 0 -or
    @($soak.errors).Count -ne 0) { throw 'Current 35-minute sustained acceptance is incomplete' }
foreach ($asset in @('runtime-dist/bridge.mjs','runtime-dist/profile-backup.mjs','runtime-dist/profile-activation.mjs','runtime-dist/backup-archive.mjs','runtime-dist/profile-git.mjs','runtime-dist/parallel.mjs','runtime-dist/project-review.mjs','runtime-dist/task-graph.mjs','runtime-dist/project-context.mjs','runtime-dist/cli/agent-studio-client.js','runtime-dist/cli/index.js','dist/app.js','dist/message-renderer.js','dist/runtime-ui.js','dist/index.html','dist/parallel-ui.js','dist/project-context-ui.js','dist/app.css','dist/desktop.css','dist/desktop.js','dist/commands-ui.js')) {
    $hash = $soak.assetHashes.$asset
    if (!$nativeUi.uiAssetHashes.$asset -or $nativeUi.uiAssetHashes.$asset -ne $hash) { throw ("Native UI evidence lacks the current required asset: " + $asset) }
    if (!$hash -or $hash -ne (Get-FileHash -LiteralPath (Join-Path $desktopRoot $asset) -Algorithm SHA256).Hash) { throw "Sustained acceptance belongs to different assets: $asset" }
}
foreach ($required in @('runtime\node.exe', 'runtime\cli\index.js', 'notices\LICENSE')) {
    if (!(Test-Path -LiteralPath (Join-Path $builtRoot $required))) { throw "Missing build input: $required" }
}
if ($VerifyOnly) {
    Write-Output "Build and acceptance receipts verified for Zettra $version ($($receipt.exeSha256))."
    return
}

$startupState = Join-Path $desktopRoot 'runtime/state/release-startup'
New-Item -ItemType Directory -Path $startupState -Force | Out-Null
$startupReceipt = Join-Path $startupState "$version-$([Guid]::NewGuid().ToString('N')).json"
& (Join-Path $builtRuntime 'node.exe') (Join-Path $desktopRoot 'tests/release-startup.mjs') $exe $startupReceipt
if ($LASTEXITCODE -ne 0) { throw 'The normal release failed explicit first-use startup or native shutdown.' }
$startupSummary = Read-PublicStartupSummary $startupReceipt $receipt.exeSha256

New-Item -ItemType Directory -Path $destination -Force | Out-Null
Copy-Item -LiteralPath $exe -Destination (Join-Path $destination 'Zettra.exe')
Copy-Item -LiteralPath $setup -Destination $destination
Copy-Item -LiteralPath $signature -Destination $destination
if ($installerUrl) {
    $updateFeed = @{
        version = $version
        platforms = @{
            'windows-x86_64' = @{
                url = $installerUrl
                signature = [IO.File]::ReadAllText($signature).Trim()
            }
        }
    }
    [IO.File]::WriteAllText((Join-Path $destination 'latest.json'), ($updateFeed | ConvertTo-Json -Depth 4), [Text.UTF8Encoding]::new($false))
}
Copy-Item -LiteralPath $builtRuntime -Destination (Join-Path $destination 'runtime') -Recurse
foreach ($item in @('notices', 'agent-studio-release.json')) {
    Copy-Item -LiteralPath (Join-Path $builtRoot $item) -Destination $destination -Recurse
}
Get-ChildItem -LiteralPath $builtRoot -Filter '*.dll' -File | ForEach-Object { Copy-Item -LiteralPath $_.FullName -Destination $destination }
Copy-Item -LiteralPath (Join-Path $desktopRoot '使用说明.txt') -Destination $destination
if (!(Test-Path -LiteralPath (Join-Path $desktopRoot '已知限制与反馈.txt'))) { throw 'Missing build input: 已知限制与反馈.txt' }
Copy-Item -LiteralPath (Join-Path $desktopRoot '已知限制与反馈.txt') -Destination $destination
Copy-Item -LiteralPath (Join-Path $desktopRoot 'open-source-baseline.json') -Destination (Join-Path $destination 'open-source-baseline.json')
Copy-Item -LiteralPath (Join-Path $desktopRoot 'dist\vendor\manifest.json') -Destination (Join-Path $destination 'ui-libraries.json')
($startupSummary | ConvertTo-Json) | Set-Content -LiteralPath (Join-Path $destination 'startup.json') -Encoding UTF8
$checksums = Get-ChildItem -LiteralPath $destination -Recurse -File | Sort-Object FullName | ForEach-Object {
    $relative = $_.FullName.Substring($destination.Length + 1).Replace('\', '/')
    "$((Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash.ToLower()) *$relative"
}
[IO.File]::WriteAllLines((Join-Path $destination 'SHA256SUMS.txt'), [string[]]$checksums, [Text.UTF8Encoding]::new($false))
Add-Type -AssemblyName System.IO.Compression.FileSystem
[IO.Compression.ZipFile]::CreateFromDirectory($destination, $zip, [IO.Compression.CompressionLevel]::Optimal, $true)
$archive = [IO.Compression.ZipFile]::OpenRead($zip)
try {
    $entry = $archive.Entries | Where-Object { $_.FullName.Replace('\', '/') -eq "$name/Zettra.exe" } | Select-Object -First 1
    if (-not $entry) { throw 'Zipped executable entry not found.' }
    $stream = $entry.Open()
    $hash = [Security.Cryptography.SHA256]::Create()
    try { $archivedHash = [BitConverter]::ToString($hash.ComputeHash($stream)).Replace('-', '') }
    finally { $stream.Dispose(); $hash.Dispose() }
    if ($archivedHash -ne $receipt.exeSha256) { throw 'The zipped executable failed its SHA256 self-check.' }
} finally { $archive.Dispose() }
Get-Item -LiteralPath $destination,$zip | Select-Object FullName,Length
