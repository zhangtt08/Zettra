// Native capability inspection only, in a fresh profile seeded with public programs/caches.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { mkdir, writeFile, readFile, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const desktop = fileURLToPath(new URL('../', import.meta.url));
const args = process.argv.slice(2);
assert.ok(args.length === 2 && args[0] === '--inspect' && path.isAbsolute(args[1] || ''), 'Use --inspect <fresh-private-profile>; no model prompts are sent');
const data = path.resolve(args[1]);
assert.equal(path.dirname(data), path.join(desktop, 'runtime/state/preferred-agents'));
assert.match(path.basename(data), /^[a-f0-9-]{36}$/);
assert.ok((await readdir(data)).every(name => ['agent-binaries', 'npm-cache'].includes(name)), 'Preserve existing profiles; seed only public programs/caches');
const runtime = path.join(desktop, 'runtime-dist');
const hash = async file => createHash('sha256').update(await readFile(file)).digest('hex');
const runtimeSha256 = Object.fromEntries(await Promise.all(['node.exe','bridge.mjs','agent-presets.mjs','agent-homes.mjs','cli/index.js','cli/agent-studio-client.js'].map(async name => [name, await hash(path.join(runtime,name))])));
assert.equal(await hash(process.execPath),runtimeSha256['node.exe'],'Use the staged production Node');
const child = spawn(path.join(runtime, 'node.exe'), [path.join(runtime, 'bridge.mjs')], {
  windowsHide: true, env: { ...process.env, LODY_DATA_DIR: data }, stdio: ['pipe', 'pipe', 'inherit'],
});
const exited = once(child, 'exit'), pending = new Map(); let next = 0;
child.stdin.on('error', () => {});
child.on('exit', () => { for (const row of pending.values()) { clearTimeout(row.timer); row.reject(new Error('Bridge exited')); } pending.clear(); });
createInterface({ input: child.stdout }).on('line', (line) => {
  const message = JSON.parse(line), row = pending.get(message.id);
  if (!row) return;
  pending.delete(message.id); clearTimeout(row.timer);
  if (message.ok) row.resolve(message.result); else row.reject(new Error(message.error));
});
const request = (action, payload) => new Promise((resolve, reject) => {
  const id = ++next, timer = setTimeout(() => { pending.delete(id); reject(new Error('Timed out: ' + action)); }, 180000);
  pending.set(id, { resolve, reject, timer }); child.stdin.write(JSON.stringify({ id, action, payload }) + '\n');
});
const checks = []; let result, shutdown;
try {
  await request('start');
  const before = await request('chatCatalog');
  const directory = await request('chatAgentDirectory');
  assert.ok(directory.length >= 20);
  assert.equal(new Set(directory.map((row) => row.cliType + ':' + row.id)).size, directory.length);
  assert.deepEqual((await request('chatCatalog')).map((row) => row.id).sort(), before.map((row) => row.id).sort());
  checks.push('browsing the pinned directory registers and launches no additional Agent');
  const known = directory.find((row) => row.cliType === 'registry');
  assert.ok(known && !known.supported);
  const input = { name: known.name, cliType: known.cliType, agentType: known.id, env: {} };
  await assert.rejects(request('chatAddAgent', input), /独立对话目录/);
  checks.push('unverified registry Agents fail closed before writing into native client history');
  await assert.rejects(request('chatAddAgent', { ...input, agentType: 'unknown-agent-fixture' }));
  await assert.rejects(request('chatAddAgent', { ...input, customAcp: { command: 'untrusted-launcher' } }));
  await assert.rejects(request('chatAddAgent', { ...input, distribution: { npx: { package: 'untrusted-package' } } }));
  const unsupported = directory.find((row) => !row.supported);
  if (unsupported) await assert.rejects(request('chatAddAgent', { name: unsupported.name, cliType: unsupported.cliType, agentType: unsupported.id }));
  checks.push('unknown IDs, injected distributions and launcher overrides are rejected');
  const nativeModels = {};
  for (const preset of ['zcode', 'codex', 'deepseek', 'qoder']) {
    console.log(JSON.stringify({ probing: preset }));
    const native = await request('chatConnectAgent', { preset });
    assert.equal((await request('chatConnectAgent', { preset })).id, native.id);
    const probe = await request('chatRefresh', { configId: native.id, force: true });
    assert.ok(!probe.error && !probe.authRequired, probe.error || preset + ' needs native login');
    assert.ok(probe.models.length > 0);
    nativeModels[preset] = probe.models.length;
  }
  checks.push('all four native presets perform real ACP handshakes and return their native model catalogs');
  result = { directoryEntries: directory.length, supportedEntries: directory.filter((row) => row.supported).length, nativeModels, unsupportedPlatformChecked: Boolean(unsupported) };
} finally {
  try { await request('stop'); shutdown=JSON.parse(await readFile(path.join(data,'last-shutdown.json'),'utf8')); }
  finally { child.stdin.end(); assert.equal((await exited)[0],0); }
}
assert.equal(shutdown.confirmed,true);assert.equal(shutdown.exitCode,0);
for(const [name,expected]of Object.entries(runtimeSha256))assert.equal(await hash(path.join(runtime,name)),expected);
const reports=path.join(desktop,'runtime/state/agent-connect');await mkdir(reports,{recursive:true});
const report={ok:true,syntheticOnly:true,nativePrograms:true,realModelCalls:false,scope:'native-capability-catalog',data,checks,...result,promptsSent:0,runtimeSha256,shutdown:{confirmed:true,exitCode:0},testedAt:new Date().toISOString()};
await writeFile(path.join(reports,'report.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report));
