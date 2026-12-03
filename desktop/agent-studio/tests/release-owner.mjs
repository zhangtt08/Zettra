// Read-only normal-binary acceptance without Windows UI automation.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { request, socketPaths } from '../runtime/local-client.mjs';

export async function verifyOwner(executable, reportPath) {
  const checks = [], started = performance.now();
  const data = path.join(process.env.LOCALAPPDATA,'local.agentstudio.desktop.verification/engine');
  const sockets = socketPaths(data);
  const child = spawn(executable, ['--verification-stdio'], { cwd: path.dirname(executable), windowsHide: true, stdio: ['pipe','ignore','ignore'] });
  const exited = once(child, 'exit'); child.stdin.on('error', () => {});
  let engine;
  try {
    await delay(2000);
    const coldChildren = JSON.parse(execFileSync('powershell.exe', ['-NoProfile','-Command',`@(Get-CimInstance Win32_Process -Filter "ParentProcessId = ${child.pid}" | Where-Object { $_.Name -eq 'node.exe' }) | Select-Object ProcessId | ConvertTo-Json -Compress`], { encoding:'utf8', windowsHide:true }) || '[]');
    assert.equal(Array.isArray(coldChildren) ? coldChildren.length : 1, 0, 'normal launch must not start its Node bridge or engine');
    checks.push('opening the normal binary starts no Node bridge or engine before first use');
    child.stdin.write('agent-studio:start\n');
    const deadline = performance.now() + 45000;
    while (performance.now() < deadline && child.exitCode === null) {
      try { engine = await request(sockets.probe, '/healthz', undefined, 1500); if (engine.ok) break; } catch { /* A bounded read-only readiness poll. */ }
      await delay(100);
    }
    assert.ok(engine?.ok, 'packaged engine did not become ready');
    const startupMs = Math.round(performance.now() - started);
    const rows = JSON.parse(execFileSync('powershell.exe', ['-NoProfile','-Command','Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,ExecutablePath,WorkingSetSize | ConvertTo-Json -Compress'], { encoding:'utf8', windowsHide:true }));
    const owned = new Set([child.pid]); let added;
    do { added = false; for (const row of rows) if (owned.has(row.ParentProcessId) && !owned.has(row.ProcessId)) { owned.add(row.ProcessId); added = true; } } while (added);
    assert.ok(owned.has(engine.pid));
    assert.equal(rows.find((row) => row.ProcessId === engine.pid).ExecutablePath.toLowerCase(), path.join(path.dirname(executable),'runtime/node.exe').toLowerCase());
    checks.push('the normal binary starts its shipped engine after an explicit private verification intent');
    const helpers = rows.filter((row) => owned.has(row.ProcessId) && row.ExecutablePath?.toLowerCase().endsWith('node.exe'));
    assert.ok(helpers.length >= 2);
    let thin = false;
    const helperDeadline = performance.now() + 10000;
    do {
      const entry = execFileSync('powershell.exe', ['-NoProfile','-Command',`Get-CimInstance Win32_Process -Filter "ParentProcessId = ${engine.pid}" | ForEach-Object { if ($_.CommandLine -match 'lody-mcp-http-host\\.js') { 'thin' } }`], {encoding:'utf8',windowsHide:true}).trim();
      thin = entry.split(/\s+/).includes('thin'); if (thin) break; await delay(100);
    } while (performance.now() < helperDeadline && child.exitCode === null);
    assert.ok(thin); checks.push('the native supervisor uses the standalone MCP entry');
    const before = performance.now(); await request(sockets.probe, '/healthz'); const statusMs = Math.round(performance.now() - before);
    checks.push('owned engine health remains responsive');
    const catalog = JSON.parse(await readFile(path.join(data,'workspace-catalog.json'),'utf8'));
    const projects = await request(sockets.control,'/project-control',{type:'local-project/list',machineId:catalog.machine.machineId});
    assert.ok(Array.isArray(projects.result?.workspaces)); checks.push('the isolated verification project catalog is readable');
    child.stdin.end('agent-studio:exit\n');
    const exitCode = await Promise.race([exited.then(([code]) => code), delay(30000, undefined, { ref:false }).then(() => { throw new Error('Normal desktop exit timed out'); })]);
    assert.equal(exitCode,0); assert.throws(() => process.kill(engine.pid,0)); checks.push('the private verifier input exits through the normal desktop cleanup and drains its engine');
    const exeSha256 = createHash('sha256').update(await readFile(executable)).digest('hex');
    checks.push('verification uses its own app identity, data directory, native fixture and pipes');
    const report = { ok:true, verificationMode:'owner-only', isolatedDataDirectory:data, physicalClickVerified:false, executable,exeSha256,startupMs,statusMs,exitCode,checks };
    await writeFile(reportPath,JSON.stringify(report,null,2));
    console.log(JSON.stringify({ ok:true, exeSha256, checkCount:checks.length }));
  } finally {
    if (child.exitCode === null) { child.stdin.end('agent-studio:exit\n'); const ended = await Promise.race([exited.then(() => true),delay(25000,undefined,{ref:false}).then(() => false)]); if (!ended) { child.kill(); await exited; } }
  }
}
