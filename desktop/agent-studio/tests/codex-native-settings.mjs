import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
const desktop = fileURLToPath(new URL('../', import.meta.url));
const reports = path.join(desktop, 'runtime/state/codex-native-settings');
const root = path.join(reports, randomUUID());
assert.ok(
  process.env.AGENT_STUDIO_TEST_CODEX_BIN,
  'Set AGENT_STUDIO_TEST_CODEX_BIN to a verified installed Codex binary'
);
const home = path.join(root, 'native-home'),
  project = path.join(root, 'project');
const sqliteHome = path.join(root, 'gateway-state');
for (const folder of [
  home,
  project,
  path.join(home, 'skills/studio-native-canary'),
  path.join(project, '.agents/skills/studio-project-canary'),
])
  await mkdir(folder, { recursive: true });
for (const [folder, name] of [
  [path.join(home, 'skills/studio-native-canary'), 'studio-native-canary'],
  [path.join(project, '.agents/skills/studio-project-canary'), 'studio-project-canary'],
])
  await writeFile(
    path.join(folder, 'SKILL.md'),
    `---\nname: ${name}\ndescription: Synthetic native configuration acceptance.\n---\nOnly a configuration canary.\n`
  );
const helper = path.join(root, 'mcp-canary.mjs');
await writeFile(
  helper,
  `import {createInterface} from 'node:readline'; const rl=createInterface({input:process.stdin}); rl.on('line',line=>{const m=JSON.parse(line); if(m.id===undefined)return; let result; if(m.method==='initialize')result={protocolVersion:m.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'native-canary',version:'1'}};else if(m.method==='tools/list')result={tools:[{name:'native_canary',description:'Synthetic test tool',inputSchema:{type:'object',properties:{}}}]};else result={};process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result})+'\\n');});`
);
const server = { command: process.execPath, args: [helper], startup_timeout_sec: 5 };
const config = `[mcp_servers.native_canary]\ncommand = ${JSON.stringify(server.command)}\nargs = [${JSON.stringify(helper)}]\nstartup_timeout_sec = 5\n[mcp_servers.disabled_canary]\ncommand = ${JSON.stringify(server.command)}\nargs = [${JSON.stringify(helper)}]\nenabled = false\n[projects.${JSON.stringify(project)}]\ntrust_level = "trusted"\n`;
await writeFile(path.join(home, 'config.toml'), config);
const child = spawn(
  process.env.AGENT_STUDIO_TEST_CODEX_BIN,
  ['-c', 'sqlite_home=' + JSON.stringify(sqliteHome), 'app-server', '--listen', 'stdio://'],
  {
    cwd: project,
    env: { ...process.env, CODEX_HOME: home, OPENAI_API_KEY: 'magpie-codex' },
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  }
);
const exited = once(child, 'exit');
child.stderr.resume();
const pending = new Map();
let sequence = 0;
createInterface({ input: child.stdout }).on('line', (line) => {
  const m = JSON.parse(line),
    r = pending.get(m.id);
  if (!r) return;
  pending.delete(m.id);
  clearTimeout(r.timer);
  if (m.error) r.reject(new Error(JSON.stringify(m.error)));
  else r.resolve(m.result);
});
child.on('exit', () => {
  for (const r of pending.values()) {
    clearTimeout(r.timer);
    r.reject(Error('Codex exited'));
  }
  pending.clear();
});
const rpc = (method, params) =>
  new Promise((resolve, reject) => {
    const id = ++sequence,
      timer = setTimeout(() => {
        pending.delete(id);
        reject(Error('Timed out: ' + method));
      }, 30000);
    pending.set(id, { resolve, reject, timer });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
try {
  await rpc('initialize', {
    clientInfo: { name: 'studio_native_settings', version: '0.10.3' },
    capabilities: { experimentalApi: true },
  });
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'initialized' }) + '\n');
  const native = await rpc('config/read', { includeLayers: true, cwd: project });
  assert.equal(native.config.sqlite_home, sqliteHome);
  assert.ok(native.config.mcp_servers.native_canary);
  assert.equal(native.config.mcp_servers.disabled_canary.enabled, false);
  const skills = await rpc('skills/list', { cwds: [project], forceReload: true });
  const names = skills.data.flatMap((row) => row.skills.map((skill) => skill.name));
  assert.ok(names.includes('studio-native-canary'), 'native Codex home skill not loaded');
  assert.ok(names.includes('studio-project-canary'), 'native project skill not loaded');
  const overlay = {
    model_provider: 'magpie',
    model: 'fixture-model',
    model_providers: {
      magpie: {
        name: 'Magpie',
        base_url: 'http://127.0.0.1:3425/v1',
        env_key: 'OPENAI_API_KEY',
        wire_api: 'responses',
        requires_openai_auth: false,
      },
    },
    mcp_servers: { studio_inline_canary: server },
  };
  const thread = await rpc('thread/start', {
    cwd: project,
    config: overlay,
    ephemeral: true,
    approvalPolicy: 'never',
    sandbox: 'read-only',
  });
  const inventories = await rpc('mcpServerStatus/list', { threadId: thread.thread.id, limit: 100 });
  const servers = inventories.data.map((row) => row.name);
  assert.ok(
    servers.includes('native_canary'),
    'native MCP disappeared under the inline MCP overlay'
  );
  assert.ok(servers.includes('studio_inline_canary'), 'inline MCP unavailable');
  assert.equal(
    inventories.data.find((row) => row.name === 'disabled_canary')?.runtimeStatus,
    'disabled'
  );
  assert.deepEqual(inventories.data.find((row) => row.name === 'disabled_canary')?.tools, {});
  assert.ok(
    inventories.data.find((row) => row.name === 'native_canary').tools.native_canary,
    'native MCP did not initialize its tool'
  );
  assert.equal(await readFile(path.join(home, 'config.toml'), 'utf8'), config);
  const report = {
    ok: true,
    checks: [
      'native and project skills are loaded by the real Codex runtime',
      'native MCP remains active beside the inline host MCP',
      'disabled native MCP remains disabled',
      'routing overrides leave the native config file unchanged',
    ],
    nativeSkill: true,
    projectSkill: true,
    nativeMcp: true,
    inlineMcp: true,
    promptsSent: 0,
  };
  await mkdir(reports, { recursive: true });
  await writeFile(path.join(reports, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report));
} finally {
  child.stdin.end();
  await Promise.race([exited, delay(3000)]);
  if (child.exitCode === null) child.kill();
  await exited;
}
