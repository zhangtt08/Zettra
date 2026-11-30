// Opt-in 35-minute stability soak: real private engine, synthetic ACP, mixed turns.
import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { randomUUID, createHash } from 'node:crypto';
import { promisify } from 'node:util';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), runtime = path.join(desktop, 'runtime-dist');
const durationMs = Number(process.argv[2] || 2100000);
const fixture = await mkdtemp(path.join(os.tmpdir(), 'studio-fault-soak-')), data = path.join(fixture, 'data'), capture = path.join(fixture, 'prompts.jsonl');
await mkdir(data, { recursive: true });
const execute = promisify(execFile);
const runtimeFiles = ['bridge.mjs', 'cli/index.js', 'cli/agent-studio-client.js', 'parallel.mjs', 'local-client.mjs'];
const hashFile = async (file) => createHash('sha256').update(await readFile(path.join(runtime, file))).digest('hex');
const runtimeBefore = Object.fromEntries(await Promise.all(runtimeFiles.map(async (file) => [file, await hashFile(file)])));

function open() {
  const child = spawn(path.join(runtime, 'node.exe'), [path.join(runtime, 'bridge.mjs')], { env: { ...process.env, LODY_DATA_DIR: data, LODY_SCHEDULES_DISABLED: '1' }, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  const exited = once(child, 'exit'), pending = new Map();
  let next = 0;
  createInterface({ input: child.stdout }).on('line', (line) => {
    let row;
    try { row = JSON.parse(line); } catch { return; }
    const entry = pending.get(row.id);
    if (!entry) return;
    pending.delete(row.id);
    clearTimeout(entry.timer);
    row.ok ? entry.resolve(row.result) : entry.reject(Error(row.error));
  });
  child.on('exit', () => { for (const entry of pending.values()) { clearTimeout(entry.timer); entry.reject(Error('Owned engine exited')); } pending.clear(); });
  const request = (action, payload) => new Promise((resolve, reject) => {
    const id = ++next, timer = setTimeout(() => { pending.delete(id); reject(Error('Timeout ' + action)); }, 120000);
    pending.set(id, { resolve, reject, timer });
    child.stdin.write(JSON.stringify({ id, action, payload }) + '\n');
  });
  return { child, exited, request };
}

const busy = (error) => /上一轮尚未确认结束|另一个会话正在执行|当前 Agent 仍在执行/.test(error.message);
const pageOf = async (instance, sessionId) => instance.request('chatRead', { sessionId });
const settled = async (instance, sessionId) => {
  const end = Date.now() + 30000;
  while (Date.now() < end) {
    const page = await pageOf(instance, sessionId);
    const user = (page.turns || []).find((turn) => turn.role === 'user' && turn.status !== 'processing');
    const unfinished = (page.turns || []).some((turn) => turn.role === 'assistant' && !turn.finished);
    if (user && !unfinished && page.meta?.status?.type === 'idle') return page;
    await delay(120);
  }
  throw Error('Soak turn did not settle');
};
const permissionOf = async (instance, sessionId) => {
  const end = Date.now() + 20000;
  while (Date.now() < end) {
    const page = await pageOf(instance, sessionId);
    for (const turn of page.turns || []) for (const item of turn.items || []) if (item.permissionRequest && !item.permissionRequest.outcome) return item.permissionRequest;
    await delay(150);
  }
  throw Error('Soak permission did not arrive');
};

const report = { fixture, durationMs, cycles: 0, counts: { normal: 0, permissionAllow: 0, permissionReject: 0, canceled: 0, historyReads: 0, idleChecks: 0 }, errors: [], samples: [], tests: {} };
const bridge = open();
let configId, sessions = [];
const sample = async () => {
  try {
    const { stdout } = await execute('powershell.exe', ['-NoProfile', '-Command', "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,WorkingSetSize,PrivatePageCount,HandleCount | ConvertTo-Json -Compress"], { windowsHide: true, maxBuffer: 8 * 1024 * 1024 });
    const rows = JSON.parse(stdout);
    const owned = new Set([bridge.child.pid]);
    let added;
    do { added = false; for (const row of rows) if (owned.has(row.ParentProcessId) && !owned.has(row.ProcessId)) { owned.add(row.ProcessId); added = true; } } while (added);
    const selected = rows.filter((row) => owned.has(row.ProcessId));
    report.samples.push({ at: new Date().toISOString(), processes: selected.length, workingSetMiB: selected.reduce((sum, row) => sum + Number(row.WorkingSetSize || 0), 0) / 1048576, privateMiB: selected.reduce((sum, row) => sum + Number(row.PrivatePageCount || 0), 0) / 1048576, handles: selected.reduce((sum, row) => sum + Number(row.HandleCount || 0), 0) });
  } catch { /* sampling is best effort; never fail the soak on a sampling error */ }
};

let sampler;
try {
  await bridge.request('start');
  configId = (await bridge.request('chatAddAgent', { name: 'Soak ACP', agentType: 'codex', cliType: 'custom', customAcp: { command: path.join(runtime, 'node.exe'), args: [path.join(desktop, 'tests/fixtures/fault-acp.mjs'), capture] } })).id;
  await bridge.request('chatRefresh', { configId });
  sessions = Array.from({ length: 6 }, () => randomUUID());
  const send = async (sessionId, text) => {
    const turnId = randomUUID();
    for (let attempt = 0; ; attempt += 1) {
      try { await bridge.request('chatSend', { sessionId, turnId, configId, model: 'native/synthetic', text }); break; }
      catch (error) { if (!busy(error) || attempt >= 40) throw error; await delay(400); }
    }
    return turnId;
  };
  sampler = setInterval(() => { void sample(); }, 15000);
  await sample();
  const startedAt = Date.now();
  let index = 0;
  while (Date.now() - startedAt < durationMs) {
    const mode = index % 7;
    try {
      if (mode === 0 || mode === 1) {
        await send(sessions[index % 3], `soak normal ${index} ` + 'x'.repeat(index % 400));
        await settled(bridge, sessions[index % 3]);
        report.counts.normal += 1;
      } else if (mode === 2 || mode === 3) {
        const sessionId = sessions[3];
        await send(sessionId, `FAULT_PERMISSION allow ${index}`);
        const permission = await permissionOf(bridge, sessionId);
        await bridge.request('chatPermission', { sessionId, requestId: permission.requestId, optionId: 'allow_once' });
        await settled(bridge, sessionId);
        report.counts.permissionAllow += 1;
      } else if (mode === 4) {
        const sessionId = sessions[4];
        await send(sessionId, `FAULT_PERMISSION reject ${index}`);
        const permission = await permissionOf(bridge, sessionId);
        await bridge.request('chatPermission', { sessionId, requestId: permission.requestId, optionId: 'reject_once' });
        await settled(bridge, sessionId);
        report.counts.permissionReject += 1;
      } else if (mode === 5) {
        const sessionId = sessions[5];
        await send(sessionId, `FAULT_HANG ${index}`);
        await delay(250);
        await bridge.request('chatCancel', { sessionId });
        await settled(bridge, sessionId);
        report.counts.canceled += 1;
      } else {
        await pageOf(bridge, sessions[0]);
        report.counts.historyReads += 1;
        await bridge.request('idleStatus');
        report.counts.idleChecks += 1;
      }
      report.cycles += 1;
      index += 1;
    } catch (error) {
      report.errors.push({ at: Date.now() - startedAt, kind: error.name, message: error.message });
      if (report.errors.length >= 10) throw Error('Soak exceeded error budget: ' + error.message);
      await delay(1000);
    }
  }
  await sample();
} finally {
  clearInterval(sampler);
  await bridge.request('stop').catch(() => {});
  let receipt;
  try { receipt = JSON.parse(await readFile(path.join(data, 'last-shutdown.json'), 'utf8')); } catch { receipt = undefined; }
  bridge.child.stdin.end();
  const [code] = await bridge.exited.catch(() => [null]);
  await delay(1000);
  const { stdout } = await execute('powershell.exe', ['-NoProfile', '-Command', `Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*${fixture.replaceAll("'", "''")}*' } | Select-Object ProcessId,Name | ConvertTo-Json -Compress`], { windowsHide: true });
  const leftovers = stdout.trim() ? JSON.parse(stdout) : [];
  const runtimeAfter = Object.fromEntries(await Promise.all(runtimeFiles.map(async (file) => [file, await hashFile(file)])));
  report.tests = {
    shutdownConfirmed: receipt?.confirmed === true,
    shutdownExitCode: receipt?.exitCode ?? null,
    bridgeExitCode: code,
    leftoverOwnedProcesses: Array.isArray(leftovers) ? leftovers.length : 0,
    runtimeHashUnchanged: JSON.stringify(runtimeBefore) === JSON.stringify(runtimeAfter),
  };
  report.ok = report.tests.shutdownConfirmed && report.tests.shutdownExitCode === 0 && report.tests.leftoverOwnedProcesses === 0 && report.tests.runtimeHashUnchanged && report.errors.length === 0 && report.cycles > 0;
  const summary = { ok: report.ok, fixture, durationMs, cycles: report.cycles, counts: report.counts, errors: report.errors.length, tests: report.tests, samples: report.samples.length, peakWorkingSetMiB: Math.max(...report.samples.map((row) => row.workingSetMiB)), peakPrivateMiB: Math.max(...report.samples.map((row) => row.privateMiB)), peakHandles: Math.max(...report.samples.map((row) => row.handles)) };
  await mkdir(path.join(desktop, 'runtime/state/soak-stability'), { recursive: true });
  await writeFile(path.join(desktop, 'runtime/state/soak-stability/report.json'), JSON.stringify({ ...summary, errorDetails: report.errors, firstSample: report.samples[0], lastSample: report.samples.at(-1) }, null, 2) + '\n');
  console.log(JSON.stringify(summary));
}
