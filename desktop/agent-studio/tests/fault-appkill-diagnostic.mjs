// Diagnostic: poll an interrupted turn after a hard bridge kill and restart.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { mkdtemp, mkdir, readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), runtime = path.join(desktop, 'runtime-dist');
const fixture = await mkdtemp(path.join(os.tmpdir(), 'studio-fault-')), data = path.join(fixture, 'data'), capture = path.join(fixture, 'prompts.jsonl');
await mkdir(data, { recursive: true });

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
    const id = ++next, timer = setTimeout(() => { pending.delete(id); reject(Error('Timeout ' + action)); }, 60000);
    pending.set(id, { resolve, reject, timer });
    child.stdin.write(JSON.stringify({ id, action, payload }) + '\n');
  });
  return { child, exited, request };
}

const state = (page) => ({
  user: (page.turns || []).filter((t) => t.role === 'user').map((t) => ({ id: t.id, status: t.status })),
  assistantFinished: (page.turns || []).filter((t) => t.role === 'assistant').map((t) => t.finished),
  notices: (page.turns || []).flatMap((t) => (t.items || []).filter((i) => i.type === 'system_notice').map((i) => i.name + ':' + (i.meta?.reason || ''))),
  meta: page.meta?.status?.type,
});

const first = open();
let input, transitions = [];
try {
  await first.request('start');
  const config = await first.request('chatAddAgent', { name: 'Fault ACP', agentType: 'codex', cliType: 'custom', customAcp: { command: path.join(runtime, 'node.exe'), args: [path.join(desktop, 'tests/fixtures/fault-acp.mjs'), capture] } });
  await first.request('chatRefresh', { configId: config.id });
  input = { sessionId: randomUUID(), turnId: randomUUID(), configId: config.id, model: 'native/synthetic', text: 'FAULT_HANG kill me' };
  const receipt = await first.request('chatSend', input);
  console.log('receipt', JSON.stringify(receipt.result));
  await delay(1200);
  first.child.kill();
  const [code] = await first.exited.catch(() => [null]);
  console.log('killed exit', code);
} finally {
  first.child.stdin.end().catch?.(() => {});
}

const second = open();
try {
  await second.request('start');
  const startedAt = Date.now();
  let last = '';
  while (Date.now() - startedAt < 150000) {
    const page = await second.request('chatRead', { sessionId: input.sessionId });
    const row = state(page);
    if (transitions.length===0) console.log('metaKeys', JSON.stringify(page.meta));
    const key = JSON.stringify(row);
    if (key !== last) {
      transitions.push({ atMs: Date.now() - startedAt, ...row });
      last = key;
    }
    await delay(500);
  }
  let retry;
  try { retry = await second.request('chatSend', input); } catch (caught) { retry = { error: caught.message }; }
  console.log('retry', JSON.stringify(retry));
  await delay(2000);
  console.log('final', JSON.stringify(state(await second.request('chatRead', { sessionId: input.sessionId }))));
} finally {
  await second.request('stop').catch(() => {});
  second.child.stdin.end();
  await second.exited.catch(() => {});
  console.log('transitions', JSON.stringify(transitions, null, 1));
  const lines = (await readFile(capture, 'utf8')).trim().split('\n').filter(Boolean);
  console.log('capturedPrompts', lines.length);
  console.log('dataDir', fixture);
}
