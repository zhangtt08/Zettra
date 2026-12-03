# Exercise the production gate with disposable files; never run the packaging entry.
$ErrorActionPreference = 'Stop'
$script = Join-Path $PSScriptRoot '../scripts/package-release.ps1'
$tokens = $null; $parseErrors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile([IO.Path]::GetFullPath($script), [ref]$tokens, [ref]$parseErrors)
if ($parseErrors.Count) { throw 'Release script does not parse' }
foreach ($name in @('Assert-RuntimeReportHashes', 'Assert-CurrentRuntimeReport', 'Assert-ReleaseRuntimeInventory', 'Read-PublicStartupSummary', 'Assert-PublicFlockBoundary')) {
    $gateDefinition = $ast.Find({ param($node) $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq $name }, $true)
    if (!$gateDefinition) { throw "Production release function is missing: $name" }
    . ([scriptblock]::Create($gateDefinition.Extent.Text))
}
$fixture = Join-Path ([IO.Path]::GetTempPath()) ('studio-report-gate-' + [Guid]::NewGuid().ToString('N'))
$staged = Join-Path $fixture 'staged'; $built = Join-Path $fixture 'built'; $report = Join-Path $fixture 'report.json'
New-Item -ItemType Directory -Path $staged -ErrorAction Stop | Out-Null
New-Item -ItemType Directory -Path $built -ErrorAction Stop | Out-Null
foreach ($root in @($staged, $built)) { foreach ($name in @('probe.mjs','second.mjs')) { [IO.File]::WriteAllText((Join-Path $root $name), 'synthetic runtime') } }
$hash = (Get-FileHash -LiteralPath (Join-Path $staged 'probe.mjs') -Algorithm SHA256).Hash
$valid = @{ok=$true;syntheticOnly=$true;realModelCalls=$false;checks=@('one','two');runtimeSha256=@{'probe.mjs'=$hash;'second.mjs'=$hash}}
function Write-Receipt($value) { [IO.File]::WriteAllText($report, ($value | ConvertTo-Json -Depth 5), [Text.UTF8Encoding]::new($false)) }
function Expect-Rejection($action, $pattern) {
    $rejected = $false
    try { & $action | Out-Null } catch { if ($_.Exception.Message -notlike $pattern) { throw }; $rejected = $true }
    if (!$rejected) { throw "Production report gate accepted invalid evidence: $pattern" }
}
$checks = [Collections.Generic.List[string]]::new()
Write-Receipt $valid
$accepted = Assert-CurrentRuntimeReport $report $staged $built 2 @('probe.mjs','second.mjs')
if (!$accepted.ok) { throw 'Matching evidence was not returned' }
$checks.Add('matching staged and built bytes are admitted')
Write-Receipt @{ok=$true;syntheticOnly=$true;realModelCalls=$false;checks=@('one','two')}
Expect-Rejection { Assert-CurrentRuntimeReport $report $staged $built 2 @('probe.mjs','second.mjs') } '*different runtime bytes*'
$checks.Add('an old receipt without runtime hashes is rejected')
Write-Receipt @{ok=$true;syntheticOnly=$true;realModelCalls=$false;checks=@('one','two');runtimeSha256=@{'probe.mjs'=('0'*64)}}
Expect-Rejection { Assert-CurrentRuntimeReport $report $staged $built 2 @('probe.mjs','second.mjs') } '*different runtime bytes*'
$checks.Add('a stale runtime digest is rejected')
Write-Receipt @{ok=$true;syntheticOnly=$true;checks=@('one','two');runtimeSha256=@{'probe.mjs'=$hash;'second.mjs'=$hash}}
Expect-Rejection { Assert-CurrentRuntimeReport $report $staged $built 2 @('probe.mjs','second.mjs') } '*Incomplete synthetic*'
$checks.Add('a missing model-call declaration is rejected')
Write-Receipt $valid
Expect-Rejection { Assert-CurrentRuntimeReport $report $staged $built 3 @('probe.mjs','second.mjs') } '*Incomplete synthetic*'
$checks.Add('incomplete case coverage is rejected')
[IO.File]::WriteAllText((Join-Path $built 'second.mjs'), 'different candidate')
Expect-Rejection { Assert-CurrentRuntimeReport $report $staged $built 2 @('probe.mjs','second.mjs') } '*different runtime bytes*'
$checks.Add('candidate drift in the second required file is rejected despite a matching staged tree')
[IO.File]::Copy((Join-Path $staged 'second.mjs'), (Join-Path $built 'second.mjs'), $true)
Assert-ReleaseRuntimeInventory $staged $built 2
$checks.Add('the release runtime admits exactly the staged inventory')
[IO.File]::WriteAllText((Join-Path $built 'stale-chunk.js'), 'obsolete')
Expect-Rejection { Assert-ReleaseRuntimeInventory $staged $built 2 } '*inventory differs*'
[IO.File]::Delete((Join-Path $built 'stale-chunk.js'))
$checks.Add('an additional chunk invalidates the release inventory')
[IO.File]::WriteAllText((Join-Path $built 'second.mjs'), 'different candidate')
Expect-Rejection { Assert-ReleaseRuntimeInventory $staged $built 2 } '*differs from the verified build: second.mjs*'
$checks.Add('a modified auxiliary file invalidates the complete runtime')
[IO.File]::Delete((Join-Path $built 'second.mjs'))
[IO.File]::WriteAllText((Join-Path $built 'renamed.mjs'), 'synthetic runtime')
Expect-Rejection { Assert-ReleaseRuntimeInventory $staged $built 2 } '*differs from the verified build: second.mjs*'
$checks.Add('a replaced filename cannot pass with the original file count')

Write-Receipt @{ok=$true;verificationMode='owner-only';exeSha256=$hash;exitCode=0;checks=@('synthetic marker') * 7;isolatedDataDirectory='C:\SyntheticPrivate\profile';executable='C:\SyntheticPrivate\Zettra.exe';project='private-project'}
$published = Read-PublicStartupSummary $report $hash
if (($published.Keys -join ',') -ne 'ok,verificationMode,exeSha256,checkCount' -or $published.checkCount -ne 7 -or $published.exeSha256 -ne $hash) {
    throw 'Unexpected public startup fields or summary values.'
}
Expect-Rejection { Read-PublicStartupSummary $report ('0' * 64) } '*matching successful native startup evidence*'
$checks.Add('public startup evidence binds the executable and leaves host data out of the summary')
# Invoke the real delegation gate in the disposable fixture, without the packaging entry.
$delegationLoop = $ast.Find({ param($node)
    $node -is [System.Management.Automation.Language.ForEachStatementAst] -and
    $null -ne $node.Body.Find({ param($child) $child -is [System.Management.Automation.Language.VariableExpressionAst] -and $child.VariablePath.UserPath -eq 'delegation' }, $true)
}, $true)
if (!$delegationLoop) { throw 'Production delegation gate is missing' }
$gate = [scriptblock]::Create($delegationLoop.Extent.Text)
$desktopRoot = $fixture
$receipt = @{bridgeSha256=$hash;cliSha256=$hash;clientSha256=$hash}
$live = @{ok=$true;realModelCalls=$true;checks=@('one','two','three','four');shutdown=@{confirmed=$true;exitCode=0};runtimeSha256=@{'bridge.mjs'=$hash;'cli/index.js'=$hash;'cli/agent-studio-client.js'=$hash};agents=@(@{preset='deepseek';configId='root'},@{preset='qoder';configId='left'},@{preset='zcode';configId='right'})}
function Write-Delegation($name, $value) {
    $file = Join-Path $fixture ('runtime/state/' + $name + '/report.json')
    New-Item -ItemType Directory -Path (Split-Path $file -Parent) -Force | Out-Null
    [IO.File]::WriteAllText($file, ($value | ConvertTo-Json -Depth 8), [Text.UTF8Encoding]::new($false))
}
$synthetic = $live.Clone(); $synthetic.realModelCalls=$false; $synthetic.checks=@('one','two','three','four','five'); $synthetic.Remove('agents')
Write-Delegation 'agent-delegation' $synthetic
Write-Delegation 'agent-delegation-live' $live
& $gate
$checks.Add('the required three distinct live presets and existing synthetic receipt are admitted')
$partial=$live.Clone(); $partial.agents=@(@{preset='deepseek';configId='root'},@{preset='qoder';configId='left'},@{preset='qoder-second';configId='right'})
Write-Delegation 'agent-delegation-live' $partial
Expect-Rejection { & $gate } '*distinct DSH, Qoder and ZCode*'
$checks.Add('a successful two-provider receipt cannot satisfy three-provider acceptance')
$missing=$live.Clone(); $missing.Remove('agents')
Write-Delegation 'agent-delegation-live' $missing
Expect-Rejection { & $gate } '*distinct DSH, Qoder and ZCode*'
$checks.Add('missing backend identities are rejected despite matching runtime hashes')
$duplicate=$live.Clone(); $duplicate.agents=@($live.agents | ForEach-Object { $_.Clone() }); $duplicate.agents[2].configId='left'
Write-Delegation 'agent-delegation-live' $duplicate
Expect-Rejection { & $gate } '*distinct DSH, Qoder and ZCode*'
$checks.Add('three preset labels cannot reuse a child configuration identity')
foreach ($invalidId in @(' ', 42)) {
    $invalid=$live.Clone(); $invalid.agents=@($live.agents | ForEach-Object { $_.Clone() }); $invalid.agents[2].configId=$invalidId
    Write-Delegation 'agent-delegation-live' $invalid
    Expect-Rejection { & $gate } '*distinct DSH, Qoder and ZCode*'
}
$checks.Add('blank and non-string configuration identities are rejected')
$ineligible=$live.Clone(); $ineligible.releaseGateEligible=$false
Write-Delegation 'agent-delegation-live' $ineligible
Expect-Rejection { & $gate } '*distinct DSH, Qoder and ZCode*'
$checks.Add('an explicitly partial-only receipt is never release evidence')

$target = Join-Path $fixture 'public-input'
$runtime = Join-Path $target 'release/runtime'
$chunks = Join-Path $runtime 'cli/chunks'
$output = Join-Path $fixture 'public-output'
New-Item -ItemType Directory -Path $chunks -Force | Out-Null
$manifest = Join-Path $fixture 'cli.json'
$sharedChunk = Join-Path $chunks 'shared[fixture].mjs'
[IO.File]::WriteAllText($manifest, '{"dependencies":{"@loro-dev/flock":"4.5.2"}}')
[IO.File]::WriteAllText($sharedChunk, 'export const name = "ordinary chunk";')
Assert-PublicFlockBoundary $runtime $manifest
$checks.Add('the MIT package name and clean runtime pass this specific source check')

foreach ($declaration in @('{"dependencies":{"@loro-dev/flock-wasm":"catalog:"}}',
    '{"devDependencies":{"@loro-dev/flock-wasm":"catalog:"}}',
    '{"dependencies":{"flock":"npm:@loro-dev/flock-wasm@0.4.4"}}')) {
    [IO.File]::WriteAllText($manifest, $declaration)
    Expect-Rejection { Assert-PublicFlockBoundary $runtime $manifest } '*bundled Flock source requirement*'
}
$checks.Add('a declared CLI build dependency or npm alias blocks release even if chunks are renamed')

[IO.File]::WriteAllText($manifest, '{}')
[IO.File]::WriteAllText($sharedChunk, 'export const binding = "__wbg_rawflock_free";')
Expect-Rejection { Assert-PublicFlockBoundary $runtime $manifest } '*bundled Flock source requirement*'
[IO.File]::WriteAllText($sharedChunk, 'export { Flock } from "@loro-dev/flock-wasm";')
Expect-Rejection { Assert-PublicFlockBoundary $runtime $manifest } '*bundled Flock source requirement*'
$checks.Add('inlined bindings and external imports are detected in renamed chunks')
[IO.File]::Delete($sharedChunk)

foreach ($file in @('flock_wasm_bg.wasm', 'vendor-@loro-dev-flock-wasm-fixture.js')) {
    $marker = Join-Path $chunks $file
    [IO.File]::WriteAllText($marker, 'synthetic fixture')
    Expect-Rejection { Assert-PublicFlockBoundary $runtime $manifest } '*bundled Flock source requirement*'
    [IO.File]::Delete($marker)
}
$checks.Add('standalone and named Flock assets block release')

Expect-Rejection { & $script -TargetDirectory $target -OutputDirectory $output } '*bundled Flock source requirement*'
if (Test-Path -LiteralPath $output) { throw 'Release output was created before the source check passed.' }
$checks.Add('the production entry rejects the known bundled dependency without creating an official package')
[pscustomobject]@{ok=$true;checks=$checks;fixture=$fixture;fixtureRetained=$true} | ConvertTo-Json -Depth 4
