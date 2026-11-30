// Diagnostic: observe real engine outcomes for injected ACP faults; no product assertions.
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

const summarize = (page) => ({
  user: (page.turns || []).filter((t) => t.role === 'user').map((t) => ({ id: t.id, status: t.status })),
  assistant: (page.turns || []).filter((t) => t.role === 'assistant').map((t) => ({ userTurnId: t.userTurnId, finished: t.finished, text: (t.items || []).filter((i) => i.type === 'agent_message_chunk' || i.type === 'agent_message').length })),
  notices: (page.turns || []).flatMap((t) => (t.items || []).filter((i) => i.type === 'system_notice').map((i) => ({ name: i.name, reason: i.meta?.reason || i.meta?.message }))),
  meta: page.meta?.status,
});

const bridge = open();
const report = {};
try {
  await bridge.request('start');
  const config = await bridge.request('chatAddAgent', { name: 'Fault ACP', agentType: 'codex', cliType: 'custom', customAcp: { command: path.join(runtime, 'node.exe'), args: [path.join(desktop, 'tests/fixtures/fault-acp.mjs'), capture] } });
  const refresh = await bridge.request('chatRefresh', { configId: config.id });
  report.refresh = { models: refresh.models?.length, error: refresh.error || null, authRequired: Boolean(refresh.authRequired) };

  const send = async (text) => {
    const input = { sessionId: randomUUID(), turnId: randomUUID(), configId: config.id, model: 'native/synthetic', text };
    let receipt, error;
    try { receipt = await bridge.request('chatSend', input); } catch (caught) { error = caught.message; }
    return { input, receipt, error };
  };
  const settle = async (sessionId, deadline = 45000) => {
    const end = Date.now() + deadline;
    while (Date.now() < end) {
      const page = await bridge.request('chatRead', { sessionId });
      const user = (page.turns || []).find((t) => t.role === 'user');
      const unfinished = (page.turns || []).some((t) => t.role === 'assistant' && !t.finished);
      if (user && ['handled', 'failed', 'canceled', 'delivery_unknown'].includes(user.status) && !unfinished && page.meta?.status?.type === 'idle') return page;
      await delay(200);
    }
    return await bridge.request('chatRead', { sessionId });
  };

  // crash
  {
    const sent = await send('FAULT_CRASH please');
    const page = await settle(sent.input.sessionId);
    report.crash = { receipt: sent.receipt, error: sent.error, state: summarize(page) };
    const after = await send('normal after crash');
    const page2 = await settle(after.input.sessionId, 20000);
    report.afterCrash = { receipt: after.receipt, error: after.error, state: summarize(page2) };
  }

  // auth error
  {
    const sent = await send('FAULT_AUTH please');
    const page = await settle(sent.input.sessionId);
    report.auth = { receipt: sent.receipt, error: sent.error, state: summarize(page) };
  }

  // hang then cancel
  {
    const sent = await send('FAULT_HANG please');
    await delay(600);
    let cancel; try { cancel = await bridge.request('chatCancel', { sessionId: sent.input.sessionId }); } catch (caught) { cancel = { error: caught.message }; }
    const page = await settle(sent.input.sessionId, 20000);
    report.hangCancel = { receipt: sent.receipt, error: sent.error, cancel, state: summarize(page) };
  }

  // app kill during hang
  {
    const sent = await send('FAULT_HANG then kill');
    await delay(800);
    bridge.child.kill();
    await bridge.exited.catch(() => {});
    const second = open();
    try {
      await second.request('start');
      const page = await second.request('chatRead', { sessionId: sent.input.sessionId });
      await delay(1500);
      const page2 = await second.request('chatRead', { sessionId: sent.input.sessionId });
      let retry; try { retry = await second.request('chatSend', sent.input); } catch (caught) { retry = { error: caught.message }; }
      const page3 = await settleWith(second, sent.input.sessionId, 15000);
      report.appKill = { beforeKill: summarize(page), afterRestart: summarize(page2), retry, afterRetry: summarize(page3) };
    } finally {
      await second.request('stop').catch(() => {});
      second.child.stdin.end();
      await second.exited.catch(() => {});
    }
  }

  async function settleWith(instance, sessionId, deadline) {
    const end = Date.now() + deadline;
    while (Date.now() < end) {
      const page = await instance.request('chatRead', { sessionId });
      if (page.meta?.status?.type === 'idle') return page;
      await delay(200);
    }
    return await instance.request('chatRead', { sessionId });
  }

  const lines = (await readFile(capture, 'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse);
  report.capture = lines.map((row) => row.prompt.slice(0, 40));
} finally {
  await bridge.request('stop').catch(() => {});
  bridge.child.stdin.end();
  await bridge.exited.catch(() => {});
  console.log(JSON.stringify(report, null, 2));
}
