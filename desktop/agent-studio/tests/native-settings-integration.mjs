// Opt-in native configuration acceptance; no prompts, credentials or transcripts are recorded.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const runtime = path.join(desktop, 'runtime-dist');
assert.ok(
  process.argv[2],
  'Pass a completed synthetic preferred-agents workspace with its pinned DSH cache'
);
const data = path.resolve(process.argv[2]);
assert.equal(path.dirname(data), path.join(desktop, 'runtime/state/preferred-agents'));
assert.match(path.basename(data), /^[a-f0-9-]{36}$/);
await mkdir(data, { recursive: true });
const child = spawn(path.join(runtime, 'node.exe'), [path.join(runtime, 'bridge.mjs')], {
  env: { ...process.env, LODY_DATA_DIR: data },
  windowsHide: true,
  stdio: ['pipe', 'pipe', 'inherit'],
});
const exited = once(child, 'exit');
const pending = new Map();
let sequence = 0;
createInterface({ input: child.stdout }).on('line', (line) => {
  const message = JSON.parse(line),
    row = pending.get(message.id);
  if (!row) return;
  pending.delete(message.id);
  clearTimeout(row.timer);
  if (message.ok) row.resolve(message.result);
  else row.reject(new Error(message.error));
});
child.on('exit', () => {
  for (const row of pending.values()) {
    clearTimeout(row.timer);
    row.reject(new Error('Bridge exited'));
  }
  pending.clear();
});
const request = (action, payload) =>
  new Promise((resolve, reject) => {
    const id = ++sequence,
      timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error('Timed out: ' + action));
      }, 180000);
    pending.set(id, { resolve, reject, timer });
    child.stdin.write(JSON.stringify({ id, action, payload }) + '\n');
  });
const checks = [];
try {
  await request('start');
  console.log(JSON.stringify({ stage: 'engine-ready' }));
  const dsh = await request('chatConnectAgent', { preset: 'deepseek' });
  console.log(JSON.stringify({ stage: 'native-dsh-probe' }));
  const probe = await request('chatRefresh', { configId: dsh.id, force: true });
  assert.ok(
    !probe.error && !probe.authRequired && probe.models.length > 1,
    probe.error || 'Native DSH models unavailable'
  );
  const nativeRoutes = probe.models
    .filter((model) => model.id.startsWith('dsh-route:'))
    .map((model) =>
      JSON.parse(Buffer.from(model.id.slice('dsh-route:'.length), 'base64url').toString())
    );
  const gateway = await request('chatMagpiePreview', { gateway: 'http://127.0.0.1:3425' });
  const scoped = gateway.find((row) => row.agentType === 'deepseek');
  assert.ok(scoped.configured && scoped.models.length > 1);
  for (const model of scoped.models)
    assert.ok(
      nativeRoutes.some(([provider, id]) => provider.startsWith('magpie') && id === model.id),
      'Native DSH is missing a scoped Magpie model'
    );
  checks.push(
    'native DSH exposes every Magpie route beside its native models without replacing the default'
  );
  const cached = (await request('chatCatalog')).find((row) => row.id === dsh.id);
  assert.deepEqual(cached.models, probe.models);
  checks.push('the desktop catalog retains all native model IDs after probing');
  const report = {
    ok: true,
    checks,
    nativeModels: probe.models.length,
    magpieModels: scoped.models.length,
    promptsSent: 0,
  };
  await writeFile(path.join(data, 'native-settings-report.json'), JSON.stringify(report, null, 2));
  const reports = path.join(desktop, 'runtime/state/native-settings');
  await mkdir(reports, { recursive: true });
  await writeFile(path.join(reports, 'report.json'), JSON.stringify(report, null, 2));
  console.log(
    JSON.stringify({ ...report, reportPath: path.join(data, 'native-settings-report.json') })
  );
} finally {
  await request('exit').catch(() => {});
  child.stdin.end();
  await exited;
}
