// Diagnostic: long-history and many-session scale in an owned private profile.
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
const fixture = await mkdtemp(path.join(os.tmpdir(), 'studio-fault-scale-')), data = path.join(fixture, 'data'), capture = path.join(fixture, 'prompts.jsonl');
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
    const id = ++next, timer = setTimeout(() => { pending.delete(id); reject(Error('Timeout ' + action)); }, 120000);
    pending.set(id, { resolve, reject, timer });
    child.stdin.write(JSON.stringify({ id, action, payload }) + '\n');
  });
  return { child, exited, request };
}

const settled = async (instance, sessionId) => {
  const end = Date.now() + 30000;
  while (Date.now() < end) {
    const page = await instance.request('chatRead', { sessionId });
    const user = (page.turns || []).find((turn) => turn.role === 'user' && turn.status !== 'processing');
    const unfinished = (page.turns || []).some((turn) => turn.role === 'assistant' && !turn.finished);
    if (user && !unfinished && page.meta?.status?.type === 'idle') return page;
    await delay(50);
  }
  throw Error('Scale turn did not settle');
};

const report = { fixture };
const first = open();
let configId;
try {
  let started = Date.now();
  await first.request('start');
  report.firstStartMs = Date.now() - started;
  configId = (await first.request('chatAddAgent', { name: 'Scale ACP', agentType: 'codex', cliType: 'custom', customAcp: { command: path.join(runtime, 'node.exe'), args: [path.join(desktop, 'tests/fixtures/fault-acp.mjs'), capture] } })).id;
  await first.request('chatRefresh', { configId });

  let sendRetries = 0;
  const send = async (sessionId, text) => {
    const turnId = randomUUID();
    for (let attempt = 0; ; attempt += 1) {
      try {
        await first.request('chatSend', { sessionId, turnId, configId, model: 'native/synthetic', text });
        break;
      } catch (error) {
        if (!/上一轮尚未确认结束|另一个会话正在执行|当前 Agent 仍在执行/.test(error.message) || attempt >= 40) throw error;
        sendRetries += 1;
        await delay(400);
      }
    }
    await settled(first, sessionId);
    await delay(120);
    return turnId;
  };

  const deepSession = randomUUID();
  const startedDeep = Date.now();
  for (let index = 0; index < 128; index += 1) await send(deepSession, `deep turn ${index}`);
  report.deepTurns = { count: 128, elapsedMs: Date.now() - startedDeep, sendRetries };

  const manyStarted = Date.now();
  const sessions = [];
  for (let index = 0; index < 80; index += 1) {
    const sessionId = randomUUID();
    sessions.push(sessionId);
    await send(sessionId, `many session ${index}`);
  }
  report.manySessions = { count: 80, elapsedMs: Date.now() - manyStarted, sendRetries };

  const deepPage = await first.request('chatRead', { sessionId: deepSession });
  report.deepReadTurns = (deepPage.turns || []).length;
  report.configId = configId;
  report.deepSession = deepSession;
  await first.request('stop');
} finally {
  first.child.stdin.end().catch?.(() => {});
  await first.exited.catch(() => {});
}

const second = open();
try {
  const startedAt = Date.now();
  await second.request('start');
  report.restartStartMs = Date.now() - startedAt;
  const catalog = await second.request('chatCatalog');
  configId = catalog.find((row) => row.name === 'Scale ACP')?.id || configId;
  const readStarted = Date.now();
  const deep = await second.request('chatRead', { sessionId: report.deepSession });
  report.deepReadAfterRestartMs = Date.now() - readStarted;
  report.deepTurnsAfterRestart = (deep.turns || []).length;
  const fresh = randomUUID();
  const dispatchStarted = Date.now();
  await second.request('chatSend', { sessionId: fresh, turnId: randomUUID(), configId, model: 'native/synthetic', text: 'first after restart' });
  await settled(second, fresh);
  report.firstDispatchAfterRestartMs = Date.now() - dispatchStarted;
  await second.request('stop');
} finally {
  second.child.stdin.end().catch?.(() => {});
  await second.exited.catch(() => {});
}

const log = await readFile(path.join(data, 'logs', '2026-10-31.log'), 'utf8');
report.log = {
  maybeHandleSessions: (log.match(/dispatch\.maybe_handle_session/g) || []).length,
  historyReads: (log.match(/type=session\/history-read/g) || []).length,
  openSessionDocs: (log.match(/dispatch\.open_session_doc/g) || []).length,
};
console.log(JSON.stringify(report, null, 1));
