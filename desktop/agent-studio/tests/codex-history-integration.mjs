import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
const desktop = fileURLToPath(new URL('../', import.meta.url));
const reports = path.join(desktop, 'runtime/state/codex-history');
const root = path.join(reports, randomUUID());
assert.ok(process.env.AGENT_STUDIO_TEST_CODEX_BIN, 'Set a verified installed Codex binary');
let requests = 0;
const server = http.createServer((req, res) => {
  requests++;
  req.resume();
  const item = {
    id: 'msg_fixture',
    type: 'message',
    status: 'completed',
    role: 'assistant',
    content: [{ type: 'output_text', text: 'SYNTHETIC_OK', annotations: [] }],
  };
  const events = [
    {
      type: 'response.created',
      response: { id: 'resp_fixture', status: 'in_progress', output: [] },
    },
    {
      type: 'response.output_item.added',
      output_index: 0,
      item: { ...item, status: 'in_progress', content: [] },
    },
    {
      type: 'response.output_text.delta',
      item_id: item.id,
      output_index: 0,
      content_index: 0,
      delta: 'SYNTHETIC_OK',
    },
    { type: 'response.output_item.done', output_index: 0, item },
    {
      type: 'response.completed',
      response: {
        id: 'resp_fixture',
        status: 'completed',
        output: [item],
        usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
      },
    },
  ];
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const e of events) res.write('data: ' + JSON.stringify(e) + '\n\n');
  res.end();
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const endpoint = 'http://127.0.0.1:' + server.address().port + '/v1';
const config = {
  model_provider: 'magpie',
  model: 'fixture-model',
  model_providers: {
    magpie: {
      name: 'Fixture',
      base_url: endpoint,
      env_key: 'OPENAI_API_KEY',
      wire_api: 'responses',
      requires_openai_auth: false,
    },
  },
};
async function connect(home, sqliteHome) {
  await mkdir(home, { recursive: true });
  const child = spawn(
    process.env.AGENT_STUDIO_TEST_CODEX_BIN,
    [
      ...(sqliteHome ? ['-c', 'sqlite_home=' + JSON.stringify(sqliteHome)] : []),
      'app-server',
      '--listen',
      'stdio://',
    ],
    {
      cwd: root,
      env: { ...process.env, CODEX_HOME: home, OPENAI_API_KEY: 'fixture' },
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    }
  );
  const exited = once(child, 'exit');
  exited.catch(() => {});
  child.stdin.on('error', () => {});
  child.stderr.resume();
  const pending = new Map();
  let id = 0;
  let terminal;
  const completed = new Promise((resolve) => (terminal = resolve));
  createInterface({ input: child.stdout }).on('line', (line) => {
    const m = JSON.parse(line);
    if (m.method === 'turn/completed') {
      terminal(m.params);
    }
    const r = pending.get(m.id);
    if (!r) return;
    pending.delete(m.id);
    clearTimeout(r.timer);
    if (m.error) r.reject(Error(JSON.stringify(m.error)));
    else r.resolve(m.result);
  });
  const rpc = (method, params) =>
    new Promise((resolve, reject) => {
      const n = ++id,
        timer = setTimeout(() => reject(Error('timeout ' + method)), 20000);
      pending.set(n, { resolve, reject, timer });
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: n, method, params }) + '\n');
    });
  const close = async () => {
      child.stdin.end();
      await Promise.race([exited, delay(3000, undefined, { ref: false })]);
      if (child.exitCode === null) child.kill();
      await exited;
      for (const r of pending.values()) clearTimeout(r.timer);
  };
  try {
    await rpc('initialize', {
      clientInfo: { name: 'studio_legacy_fixture', version: '0.10.3' },
      capabilities: { experimentalApi: true },
    });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'initialized' }) + '\n');
    return { rpc, completed, close };
  } catch (error) {
    await close().catch(() => {});
    throw error;
  }
}
await mkdir(root, { recursive: true });
let old, current;
// Newer Codex app-servers resolve the thread's provider from the home's
// config.toml instead of trusting the per-request config override, so the
// fixture provider must exist in every home that hosts a thread.
const writeFixtureConfig = async (home) => {
  await mkdir(home, { recursive: true });
  const toml = (value) => JSON.stringify(value);
  await writeFile(path.join(home, 'config.toml'), [
    'model = ' + toml(config.model),
    'model_provider = ' + toml(config.model_provider),
    '',
    '[model_providers.magpie]',
    'name = ' + toml(config.model_providers.magpie.name),
    'base_url = ' + toml(config.model_providers.magpie.base_url),
    'env_key = ' + toml(config.model_providers.magpie.env_key),
    'wire_api = ' + toml(config.model_providers.magpie.wire_api),
    'requires_openai_auth = false',
    '',
  ].join('\n'), 'utf8');
};
try {
  await writeFixtureConfig(path.join(root, 'old-home'));
  old = await connect(path.join(root, 'old-home'));
  const started = await old.rpc('thread/start', {
    cwd: root,
    config,
    ephemeral: false,
    baseInstructions: 'Synthetic fixture only.',
    approvalPolicy: 'never',
    sandbox: 'read-only',
  });
  const threadId = started.thread.id;
  await old.rpc('turn/start', {
    threadId,
    input: [{ type: 'text', text: 'STUDIO_LEGACY_HISTORY_CANARY', text_elements: [] }],
  });
  const completed = await Promise.race([
    old.completed,
    delay(10000, undefined, { ref: false }).then(() => {
      throw Error('turn timeout');
    }),
  ]);
  assert.equal(completed.turn.status, 'completed');
  const before = await old.rpc('thread/read', { threadId, includeTurns: true });
  const rollout = before.thread.path;
  assert.ok(rollout);
  await old.close();
  old = null;
  const nativeHome = path.join(root, 'new-native-home');
  await writeFixtureConfig(nativeHome);
  current = await connect(nativeHome, path.join(root, 'old-home'));
  const resumed = await current.rpc('thread/resume', {
    threadId,
    cwd: root,
    config,
    excludeTurns: false,
  });
  assert.equal(resumed.thread.id, threadId);
  const after = await current.rpc('thread/read', { threadId, includeTurns: true });
  assert.ok(JSON.stringify(after).includes('STUDIO_LEGACY_HISTORY_CANARY'));
  const report = {
    ok: true,
    legacySqlitePreserved: true,
    sameThreadId: true,
    userHistoryPreserved: true,
    localSyntheticResponses: requests,
    externalModelRequests: 0,
  };
  await writeFile(path.join(reports, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report));
} finally {
  await old?.close();
  await current?.close();
  server.close();
}
