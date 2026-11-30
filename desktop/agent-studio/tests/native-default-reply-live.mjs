// Explicit no-tool model availability check; never a replacement for the three-provider collaboration gate.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { access, mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2), reportPath = args[1];
assert.ok(args.length === 2 && args[0] === '--live' && path.isAbsolute(reportPath || ''), 'Use --live <new-absolute-report.json>; this calls real models');
await access(reportPath).then(() => { throw Error('Preserve existing evidence'); }, error => { if (error.code !== 'ENOENT') throw error; });
const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const runtime = path.join(desktop, 'runtime-dist');
const hash = async file => createHash('sha256').update(await readFile(file)).digest('hex');
const runtimeSha256 = Object.fromEntries(await Promise.all(['node.exe', 'bridge.mjs', 'agent-presets.mjs', 'agent-homes.mjs', 'cli/index.js', 'cli/agent-studio-client.js'].map(async file => [file, await hash(path.join(runtime, file))])));
assert.equal(await hash(process.execPath), runtimeSha256['node.exe'], 'Use the staged production Node');
const parent = path.join(os.homedir(), 'AppData/Local/AgentStudioVerification');
await mkdir(parent, { recursive: true });

async function probe(preset) {
  const data = await realpath(await mkdtemp(path.join(parent, 'studio-default-' + preset + '-')));
  const child = spawn(path.join(runtime, 'node.exe'), [path.join(runtime, 'bridge.mjs')], { env: { ...process.env, LODY_DATA_DIR: data, npm_config_cache: path.join(data, 'npm-cache') }, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  const exited = once(child, 'exit'), pending = new Map(); let next = 0;
  child.stderr.resume(); child.stdin.on('error', () => {});
  child.on('exit', () => { for (const row of pending.values()) { clearTimeout(row.timer); row.reject(Error('Owned bridge exited')); } pending.clear(); });
  createInterface({ input: child.stdout }).on('line', line => {
    let message; try { message = JSON.parse(line); } catch { return; }
    const row = pending.get(message.id); if (!row) return;
    pending.delete(message.id); clearTimeout(row.timer);
    message.ok ? row.resolve(message.result) : row.reject(Error('Private RPC rejected: ' + row.action));
  });
  const request = (action, payload) => new Promise((resolve, reject) => {
    if (child.exitCode !== null || child.signalCode !== null) return reject(Error('Owned bridge already exited'));
    const id = ++next, timer = setTimeout(() => { pending.delete(id); reject(Error('Private RPC deadline: ' + action)); }, 180000);
    pending.set(id, { resolve, reject, timer, action }); child.stdin.write(JSON.stringify({ id, action, payload }) + '\n');
  });
  const row = { preset, data, ok: false, replyVerified: false, inputsSubmitted: 0, permissionsApproved: 0, modelSelection: 'existing-native-default' };
  let stage = 'start';
  try {
    console.log(JSON.stringify({ preset, stage }));
    assert.equal((await request('start')).state, 'ready');
    stage = 'connect';
    const config = await request('chatConnectAgent', { preset });
    const catalog = await request('chatRefresh', { configId: config.id });
    assert.ok(!catalog.error && !catalog.authRequired && catalog.models?.length, 'Native account is not ready');
    row.models = catalog.models.length;
    const project = path.join(data, 'project'); await mkdir(project);
    const projects = await request('addProject', { path: project });
    const registered = projects.find(item => path.resolve(item.path).toLowerCase() === path.resolve(project).toLowerCase());
    assert.ok(registered?.id, 'Owned project was not registered');
    const marker = 'AS_DEFAULT_REPLY_' + randomUUID(), sessionId = randomUUID(), turnId = randomUUID();
    Object.assign(row, { sessionId, turnId, projectId: registered.id });
    stage = 'dispatch';
    await request('chatSend', { sessionId, turnId, configId: config.id, projectId: registered.id, text: 'Synthetic model availability check. No tools, files, shell, delegation or account changes. Reply exactly: ' + marker });
    row.inputsSubmitted = 1; stage = 'reply';
    console.log(JSON.stringify({ preset, stage }));
    const deadline = Date.now() + 150000;
    while (Date.now() < deadline) {
      const page = await request('chatRead', { sessionId });
      const items = page.turns.flatMap(turn => turn.items || []);
      assert.ok(!items.some(item => item.type === 'tool_call' || item.permissionRequest), 'No tool operation is authorized by this check');
      assert.ok(!items.some(item => item.type === 'system_notice' && item.name === 'chat_failed'), 'Native model turn failed');
      assert.ok(!page.turns.some(turn => turn.id === turnId && ['failed', 'canceled', 'delivery_unknown'].includes(turn.status)), 'Private input did not complete');
      const answer = page.turns.find(turn => turn.role === 'assistant' && turn.userTurnId === turnId && turn.finished);
      if (answer && page.meta.status?.type === 'idle') {
        const text = (answer.items || []).filter(item => item.type === 'text').map(item => item.text).join('\n');
        assert.ok(text.includes(marker), 'Completed native reply did not preserve its marker');
        assert.equal(page.turns.filter(turn => turn.id === turnId).length, 1);
        row.replyVerified = true; row.replyCharacters = text.length; row.ok = true;
        break;
      }
      await delay(300);
    }
    assert.ok(row.replyVerified, 'No completed visible native reply before deadline');
  } catch (error) {
    row.failure = { stage, kind: error.name, invariant: error.code === 'ERR_ASSERTION' ? error.message : undefined, reason: 'Native availability check failed; inspect this owned private profile for details' };
  } finally {
    try {
      await request('stop');
      const saved = JSON.parse(await readFile(path.join(data, 'last-shutdown.json'), 'utf8'));
      row.shutdown = { confirmed: saved.confirmed, exitCode: saved.exitCode };
    } catch { row.shutdown = { confirmed: false }; }
    child.stdin.end();
    try { row.bridgeExitCode = (await exited)[0]; } catch { row.bridgeExitCode = null; }
    if (!row.shutdown.confirmed || row.shutdown.exitCode !== 0 || row.bridgeExitCode !== 0) row.ok = false;
  }
  console.log(JSON.stringify({ preset, ok: row.ok, replyVerified: row.replyVerified, shutdown: row.shutdown }));
  return row;
}

const rows = [];
for (const preset of ['zcode', 'qoder']) rows.push(await probe(preset));
for (const [file, expected] of Object.entries(runtimeSha256)) assert.equal(await hash(path.join(runtime, file)), expected);
await mkdir(path.dirname(reportPath), { recursive: true });
const report = { ok: rows.every(row => row.ok), scope: 'two-native-default-replies-only', liveRequested: true, realModelCalls: rows.some(row => row.replyVerified) ? true : null, syntheticTaskContents: true, rows, runtimeSha256, testedAt: new Date().toISOString(), limits: ['No Codex or DSH dispatch, account/provider changes, credential/profile copies or permission approvals.', 'Existing native defaults, one fresh private profile/project/input per provider; no automatic retry.', 'Not automatic collaboration, restart continuity, full native-history isolation or the three-provider release gate.'] };
await writeFile(reportPath, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
console.log(JSON.stringify({ ok: report.ok, reportPath, scope: report.scope }));
if (!report.ok) process.exitCode = 1;
