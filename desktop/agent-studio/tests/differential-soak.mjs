// Differential long-run soak: the same harness twice, once idle and once turning, so shared multipliers
// (engine baseline, WebView, agent homes) cancel in the per-turn marginal figures instead of being claimed flat.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile, realpath } from 'node:fs/promises';
import { writeFileSync } from 'node:fs';
import { randomUUID, createHash } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), runtime = path.join(desktop, 'runtime-dist');
const [reportPath, minutesArg, turnsArg] = process.argv.slice(2);
assert.ok(reportPath, 'usage: differential-soak.mjs <report.json> [minutes=35] [turns-per-minute=18]');
const minutes = Number(minutesArg || 35), turnsPerMinute = Number(turnsArg || 18);
assert.ok(minutes >= 5 && minutes <= 180, 'minutes must be between 5 and 180');
const fixture = await mkdtemp(path.join(os.tmpdir(), 'studio-fault-soak-')), data = path.join(fixture, 'data'), capture = path.join(fixture, 'prompts.jsonl');
await Promise.all([mkdir(data, { recursive: true }), writeFile(capture, '')]);

function open() {
  const child = spawn(path.join(runtime, 'node.exe'), [path.join(runtime, 'bridge.mjs')], { env: { ...process.env, LODY_DATA_DIR: data, LODY_SCHEDULES_DISABLED: '1' }, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  const exited = once(child, 'exit'), pending = new Map();
  let next = 0, stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  createInterface({ input: child.stdout }).on('line', (line) => {
    let row; try { row = JSON.parse(line); } catch { return; }
    const entry = pending.get(row.id);
    if (!entry) return;
    pending.delete(row.id); clearTimeout(entry.timer);
    row.ok ? entry.resolve(row.result) : entry.reject(Error(row.error));
  });
  child.on('exit', () => { for (const entry of pending.values()) { clearTimeout(entry.timer); entry.reject(Error('Bridge exited: ' + stderr.slice(-300))); } pending.clear(); });
  const request = (action, payload, timeout = 120000) => new Promise((resolve, reject) => {
    const id = ++next, timer = setTimeout(() => { pending.delete(id); reject(Error('Timeout ' + action)); }, timeout);
    pending.set(id, { resolve, reject, timer });
    child.stdin.write(JSON.stringify({ id, action, payload }) + '\n');
  });
  return { child, exited, request, stderr: () => stderr };
}
const pidTree = async (rootPid) => {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  try {
    const { stdout } = await promisify(execFile)('powershell.exe', ['-NoProfile', '-Command', 'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name | ConvertTo-Json -Compress'], { maxBuffer: 1 << 24, windowsHide: true });
    const rows = JSON.parse(stdout); const list = Array.isArray(rows) ? rows : [rows];
    const byParent = new Map();
    for (const row of list) { const arr = byParent.get(row.ParentProcessId) ?? []; arr.push(row); byParent.set(row.ParentProcessId, arr); }
    const owned = []; const stack = [rootPid];
    while (stack.length) for (const row of byParent.get(stack.pop()) ?? []) { owned.push(row.ProcessId); stack.push(row.ProcessId); }
    return owned;
  } catch { return []; }
};
const memoryErrors = [];
// A bare PID is not an identity: Windows recycles them, so an unrelated process started before this run can
// wear the number of one of our exited children. A survivor must be alive AND have been created after the
// measurement began, otherwise the gate reports the user's own software as our leak.
const ownedSurvivors = async (pids, sinceMs) => {
  if (!pids.length) return [];
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  try {
    const { stdout } = await promisify(execFile)('powershell.exe', ['-NoProfile', '-Command', 'Get-CimInstance Win32_Process | Select-Object ProcessId,CreationDate,Name,CommandLine | ConvertTo-Json -Compress'], { maxBuffer: 1 << 26, windowsHide: true });
    const rows = JSON.parse(stdout); const list = Array.isArray(rows) ? rows : [rows];
    const wanted = new Set(pids.map(Number));
    return list.filter((row) => wanted.has(Number(row.ProcessId)) && Number(String(row.CreationDate ?? '').replace(/\D+/g, '')) >= sinceMs)
      .map((row) => ({ pid: Number(row.ProcessId), name: row.Name, cmd: String(row.CommandLine ?? '').replace(/\s+/g, ' ').slice(0, 160) }));
  } catch { return pids.map((pid) => ({ pid, name: 'unreadable', cmd: '' })); }
};
const memoryOf = async (pids) => {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  if (!pids.length) return { workingSetMiB: 0, handles: 0, processes: 0, sampled: 0 };
  // CIM with an explicit ProcessId filter, not Get-Process: a transient child that exits between the tree
  // snapshot and this query makes Get-Process fail for the whole batch, which would read as zero memory.
  const filter = pids.map((pid) => 'ProcessId=' + pid).join(' OR ');
  try {
    const { stdout } = await promisify(execFile)('powershell.exe', ['-NoProfile', '-Command', `Get-CimInstance Win32_Process -Filter "${filter}" | Select-Object ProcessId,WorkingSetSize,HandleCount | ConvertTo-Json -Compress`], { maxBuffer: 1 << 24, windowsHide: true });
    if (!stdout.trim()) return { workingSetMiB: 0, handles: 0, processes: 0, sampled: pids.length };
    const rows = JSON.parse(stdout); const list = Array.isArray(rows) ? rows : [rows];
    return { workingSetMiB: Math.round(list.reduce((sum, row) => sum + Number(row.WorkingSetSize ?? 0), 0) / 1048576), handles: list.reduce((sum, row) => sum + Number(row.HandleCount ?? 0), 0), processes: list.length, sampled: pids.length };
  } catch (error) { memoryErrors.push(String(error?.message ?? error).slice(0, 160)); return { workingSetMiB: 0, handles: 0, processes: 0, sampled: pids.length }; }
}
const walkFiles = async (dir, base = dir) => { const rows = []; for (const entry of await readdir(dir, { withFileTypes: true })) { const full = path.join(dir, entry.name); rows.push(...(entry.isDirectory() ? await walkFiles(full, base) : [path.relative(base, full).split(path.sep).join('/')])); } return rows.sort(); };
const runtimeDigest = async () => { const files = await walkFiles(runtime); const pairs = await Promise.all(files.map(async (rel) => rel + ':' + createHash('sha256').update(await readFile(path.join(runtime, rel))).digest('hex'))); return { files: files.length, sha256: createHash('sha256').update(pairs.join('\n')).digest('hex') }; };
const checks = [], unexpectedFailures = [], report = { data, minutes, turnsPerMinute, startedAt: new Date().toISOString(), freeMemMiBAtStart: Math.round(os.freemem() / 1048576), totalMemMiB: Math.round(os.totalmem() / 1048576) };
process.on('uncaughtException', writeFailure);
process.on('unhandledRejection', writeFailure);
function writeFailure(error) {
  const row = { message: String(error?.message ?? error).slice(0, 300), stack: String(error?.stack ?? error).slice(0, 700), at: new Date().toISOString() };
  unexpectedFailures.push(row);
  report.unexpectedFailures = unexpectedFailures;
  try { writeFileSync(reportPath, JSON.stringify({ ok: false, error: row.message, ...report }, null, 2) + '\n'); } catch { /* already on stderr */ }
  console.log(JSON.stringify({ ok: false, error: row.message.slice(0, 300), stack: row.stack.split('\n').slice(0, 4).join(' | ') }));
  process.exitCode = 1;
}

const bridge = open();
report.runtimeDigestBefore = await runtimeDigest();
let configId, samples = [], dispatched = 0, failures = 0, staleReadErrors = 0, dispatchErrors = 0;
try {
  await bridge.request('start');
  configId = (await bridge.request('chatAddAgent', { name: 'Soak ACP', agentType: 'codex', cliType: 'custom', customAcp: { command: path.join(runtime, 'node.exe'), args: [path.join(desktop, 'tests/fixtures/fault-acp.mjs'), capture] } })).id;
  await bridge.request('chatRefresh', { configId });
  const baseline = await memoryOf(await pidTree(bridge.child.pid));
  report.baseline = baseline;
  // Fail fast: a measurement that cannot see its own tree would report 0 MiB / 0 handles for every leg,
  // and the difference of two zeros looks like a clean result.
  assert.ok(baseline.processes >= 1, 'the soak never saw its own engine process tree, so no resource number would mean anything: ' + JSON.stringify({ baseline, tree: await pidTree(bridge.child.pid), memoryErrors }));
  // The idle leg measures the same process tree with no work in flight, so the busy leg's numbers can be differenced.
  const idleEnd = Date.now() + 120000;
  while (Date.now() < idleEnd) await delay(5000);
  report.idle = await memoryOf(await pidTree(bridge.child.pid));
  const sessionId = randomUUID(), began = Date.now(), deadline = began + minutes * 60000;
  const targetTurns = Math.max(1, Math.round(minutes * turnsPerMinute));
  for (let index = 0; index < targetTurns && Date.now() < deadline; index++) {
    try {
      await bridge.request('chatSend', { sessionId, turnId: randomUUID(), configId, model: 'native/synthetic', text: 'SOAK_TURN_' + index });
      dispatched += 1;
      const end = Date.now() + 20000;
      while (Date.now() < end) {
        const page = await bridge.request('chatRead', { sessionId });
        const row = (page.turns || []).filter((turn) => turn.role === 'user' && JSON.stringify(turn.items ?? '').includes('SOAK_TURN_' + index)).at(-1);
        const reply = row ? (page.turns || []).find((turn) => turn.role === 'assistant' && turn.userTurnId === row.id) : null;
        if (row && row.status !== 'processing' && reply?.finished === true && page.meta?.status?.type === 'idle') break;
        await delay(80);
      }
    } catch (error) {
      // The bridge transport flattens errors to strings, so the product's `code: 'stale'` cannot be read
      // here; the message is the only available signal for the optimistic-concurrency guard.
      failures += 1;
      const message = String(error?.message ?? error);
      if (/changed during a read/.test(message)) staleReadErrors += 1;
      else { dispatchErrors += 1; report.lastDispatchError = message.slice(0, 200); }
      report.lastFailure = message.slice(0, 200);
    }
    if ((index + 1) % 40 === 0) samples.push({ turns: index + 1, elapsedMs: Date.now() - began, ...(await memoryOf(await pidTree(bridge.child.pid))) });
  }
  const finalTree = await pidTree(bridge.child.pid);
  report.busy = { ...await memoryOf(finalTree), dispatched, failures, staleReadErrors, dispatchErrors, elapsedMs: Date.now() - began, samples, treePids: [bridge.child.pid, ...finalTree] };
  assert.ok(report.busy.dispatched >= 1, 'the soak dispatched nothing');
  assert.ok(report.baseline.processes >= 1, 'the soak never saw its own process tree, so every resource number would be meaningless');
  await bridge.request('stop').catch(() => {});
  bridge.child.stdin.end();
  await bridge.exited.catch(() => []);
} finally {
  if (bridge.child.exitCode === null) { bridge.child.kill(); await Promise.race([bridge.exited, delay(15000)]); }
}
report.runtimeDigestAfter = await runtimeDigest();
assert.deepEqual(report.runtimeDigestAfter, report.runtimeDigestBefore, 'the shipped runtime changed during the soak measurement');
const prompts = (await readFile(capture, 'utf8')).trim().split('\n').filter(Boolean);
const counts = prompts.reduce((rows, line) => { const text = JSON.parse(line).prompt; rows[text] = (rows[text] ?? 0) + 1; return rows; }, {});
const duplicated = Object.entries(counts).filter(([, value]) => value > 1);
assert.deepEqual(duplicated, [], 'a soak input was dispatched more than once: ' + JSON.stringify(duplicated.slice(0, 4)));
const shutdown = JSON.parse(await readFile(path.join(data, 'last-shutdown.json'), 'utf8').catch(() => ({ confirmed: null })));
assert.equal(shutdown.confirmed, true, 'the soak engine did not confirm shutdown');
// The tree is re-queried by the PIDs seen before shutdown: walking the (now dead) root would report zero
// leftovers even when an engine or agent child outlived its host. The engine drains its own children after
// the bridge exits, so give it a bounded settle and record what is still alive if it does not.
let survivors = [];
const sinceMs = Date.parse(report.startedAt);
for (let waited = 0; waited <= 20000; waited += 1000) {
  const alive = await ownedSurvivors(report.busy.treePids, sinceMs);
  survivors = alive.filter((row) => row.pid !== process.pid);
  if (survivors.length === 0) break;
  await delay(1000);
}
report.survivorDetail = survivors;
report.leftoverProcesses = survivors.length;
assert.deepEqual(survivors, [], 'the soak left owned process(es) alive 20s after shutdown: ' + JSON.stringify(survivors));
report.perTurnMarginalMiB = report.busy.dispatched > 1 ? Number((((report.busy.workingSetMiB - report.idle.workingSetMiB) / (report.busy.dispatched - 1))).toFixed(2)) : null;
report.perTurnMarginalHandles = report.busy.dispatched > 1 ? Number((((report.busy.handles - report.idle.handles) / (report.busy.dispatched - 1))).toFixed(2)) : null;
if (samples.length >= 2) {
  const first = samples[0], last = samples[samples.length - 1], span = last.turns - first.turns;
  report.steady = { fromTurn: first.turns, toTurn: last.turns, turns: span, perTurnMiB: span > 0 ? Number(((last.workingSetMiB - first.workingSetMiB) / span).toFixed(3)) : null, perTurnHandles: span > 0 ? Number(((last.handles - first.handles) / span).toFixed(3)) : null };
}
assert.equal(report.busy.dispatchErrors, 0, 'non-stale dispatch failures: ' + JSON.stringify({ count: report.busy.dispatchErrors, last: report.lastDispatchError ?? null }));
// A ceiling, not a target: the measured 40-minute leg saw 9 stale reads over 1 360 turns (0.66%). Far above
// that would mean the read path is degrading systematically rather than racing occasionally.
assert.ok(report.busy.staleReadErrors <= Math.max(1, Math.round(report.busy.dispatched / 20)), 'stale reads at ' + report.busy.staleReadErrors + ' of ' + report.busy.dispatched + ' turns exceed the 5% ceiling, so the read path is degrading rather than racing occasionally');
checks.push(`${report.busy.dispatched} dispatched turns in ${Math.round(report.busy.elapsedMs / 1000)}s against an idle baseline of ${report.idle.workingSetMiB}MiB/${report.idle.handles} handles/${report.idle.processes} processes; busy ended at ${report.busy.workingSetMiB}MiB/${report.busy.handles} handles, marginal ${report.perTurnMarginalMiB}MiB and ${report.perTurnMarginalHandles} handles per turn`);
checks.push(`${failures} dispatch exceptions (${report.busy.staleReadErrors} stale reads from the product's own optimistic-concurrency guard, ${report.busy.dispatchErrors} other), every captured prompt exactly once (${prompts.length} lines), shutdown confirmed with exit ${shutdown.exitCode ?? 'unknown'}, ${survivors.length} owned processes left`);
report.memoryErrors = memoryErrors;
assert.deepEqual(memoryErrors, [], 'the memory sampler failed ' + memoryErrors.length + ' time(s); a zero would otherwise read as a clean measurement: ' + JSON.stringify(memoryErrors.slice(0, 3)));
assert.ok(report.idle.processes >= 1 && report.busy.processes >= 1, 'idle or busy leg sampled an empty tree: idle=' + JSON.stringify(report.idle) + ' busy=' + JSON.stringify(report.busy.processes));
assert.ok(report.busy.workingSetMiB > 0 || report.busy.handles > 0, 'the busy leg reported no memory at all, so the sampler is blind: ' + JSON.stringify({ idle: report.idle, busy: report.busy.workingSetMiB }));
checks.push('the shipped runtime stayed byte-identical across the soak: ' + report.runtimeDigestAfter.files + ' files, digest ' + report.runtimeDigestAfter.sha256.slice(0, 16));
if (unexpectedFailures.length > 0) checks.push('the soak also recorded ' + unexpectedFailures.length + ' unexpected rejection(s): ' + unexpectedFailures.map((row) => row.message).join(' / ').slice(0, 200));
report.ok = unexpectedFailures.length === 0; report.checks = checks; report.testedAt = new Date().toISOString();
report.limits = ['Synthetic ACP only: this measures the desktop process tree, not a model provider.', 'One machine, one profile; sleep-resume and multi-day runs are not covered here.'];
// Remove this run's private profile only after every artifact inside it has been read and asserted;
// earlier legs left seven %TEMP% fixtures behind because nothing ever reclaimed them.
report.fixtureRemoved = await rm(fixture, { recursive: true, force: true }).then(() => true).catch(() => false);
await mkdir(path.dirname(reportPath), { recursive: true });
await writeFile(reportPath, JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ ok: report.ok, dispatched: report.busy.dispatched, marginalMiB: report.perTurnMarginalMiB, marginalHandles: report.perTurnMarginalHandles, leftovers: report.leftoverProcesses, unexpectedFailures: unexpectedFailures.length }));
process.exitCode = report.ok ? 0 : 1;

