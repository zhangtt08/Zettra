// Diagnostic: wait past the documented five-minute recovery window after a hard kill.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { mkdtemp, mkdir, readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const runtime = process.env.ZETTRA_VERIFICATION_RUNTIME || path.join(desktop, 'runtime-dist');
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
const captureLines = async () => (await readFile(capture, 'utf8')).trim().split('\n').filter(Boolean).length;

const first = open();
let input;
try {
  await first.request('start');
  const config = await first.request('chatAddAgent', { name: 'Fault ACP', agentType: 'codex', cliType: 'custom', customAcp: { command: path.join(runtime, 'node.exe'), args: [path.join(desktop, 'tests/fixtures/fault-acp.mjs'), capture] } });
  await first.request('chatRefresh', { configId: config.id });
  input = { sessionId: randomUUID(), turnId: randomUUID(), configId: config.id, model: 'native/synthetic', text: 'FAULT_HANG kill me' };
  await first.request('chatSend', input);
  await delay(1200);
  first.child.kill();
  await first.exited.catch(() => []);
} finally {
  first.child.stdin.end().catch?.(() => {});
}

const second = open();
try {
  await second.request('start');
  const startedAt = Date.now();
  let last = '', recoveredAt = null;
  while (Date.now() - startedAt < 390000) {
    const page = await second.request('chatRead', { sessionId: input.sessionId });
    const row = state(page);
    const key = JSON.stringify(row);
    if (key !== last) {
      console.log(JSON.stringify({ atMs: Date.now() - startedAt, ...row }));
      last = key;
      if (row.notices.some((notice) => notice.startsWith('chat_failed'))) {
        recoveredAt = Date.now() - startedAt;
        break;
      }
    }
    await delay(1000);
  }
  console.log('recoveredAt', recoveredAt, 'capturedBeforeFreshSend', await captureLines());
  const retrySame = await second.request('chatSend', input).catch((error) => ({ error: error.message }));
  console.log('sameTurnRetry', JSON.stringify(retrySame), 'captured', await captureLines());
  const fresh = { ...input, turnId: randomUUID(), text: 'normal after crash' };
  const freshReceipt = await second.request('chatSend', fresh).catch((error) => ({ error: error.message }));
  console.log('freshReceipt', JSON.stringify(freshReceipt));
  const end = Date.now() + 45000;
  while (Date.now() < end) {
    const page = await second.request('chatRead', { sessionId: input.sessionId });
    const users = state(page).user;
    if (users.find((u) => u.id === fresh.turnId)?.status === 'handled') break;
    await delay(500);
  }
  console.log('final', JSON.stringify(state(await second.request('chatRead', { sessionId: input.sessionId }))));
  console.log('capturedAfterFresh', await captureLines());
} finally {
  await second.request('stop').catch(() => {});
  second.child.stdin.end();
  await second.exited.catch(() => {});
  console.log('dataDir', fixture);
}
