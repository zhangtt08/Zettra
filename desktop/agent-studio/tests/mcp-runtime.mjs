// Compare actual bundled helper processes without starting another daemon or touching user data.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, readFile, realpath } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const desktop = fileURLToPath(new URL('../', import.meta.url));
const runtime = path.join(desktop, 'runtime-dist');
const node = path.join(runtime, 'node.exe');
const compatibility = path.join(runtime, 'cli/index.js');
const lean = path.join(runtime, 'cli/lody-mcp-http-host.js');
const hash = async file => createHash('sha256').update(await readFile(file)).digest('hex');
const runtimeSha256 = Object.fromEntries(await Promise.all(['node.exe', 'cli/index.js', 'cli/lody-mcp-http-host.js'].map(async name => [name, await hash(path.join(runtime, name))])));
assert.equal(await hash(process.execPath), runtimeSha256['node.exe'], 'Use the staged production Node');
const rows = [], checks = [];
let baselineTools;
const status = (url, headers = {}, method = 'GET') => new Promise((resolve, reject) => {
  const req = http.request(url, { method, headers, timeout: 5000 }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
  req.on('error', reject); req.on('timeout', () => req.destroy(new Error('MCP response timeout'))); req.end(method === 'POST' ? '{}' : undefined);
});
const rpc = (url, token, data, method, params = {}) => new Promise((resolve, reject) => {
  const body = JSON.stringify({ jsonrpc:'2.0',id:1,method,params });
  const req = http.request(url, { method:'POST', timeout:5000, headers:{ authorization:'Bearer '+token, accept:'application/json, text/event-stream', 'content-type':'application/json', 'content-length':Buffer.byteLength(body), 'x-lody-mcp-session-id':randomUUID(), 'x-lody-mcp-workspace-id':'synthetic-workspace', 'x-lody-mcp-machine-id':'synthetic-machine', 'x-lody-mcp-workdir-b64':Buffer.from(data).toString('base64url') } }, (res) => {
    let text = ''; res.setEncoding('utf8'); res.on('data', (chunk) => { text += chunk; if (text.length > 2*1024*1024) req.destroy(new Error('MCP reply exceeded budget')); });
    res.on('end', () => { try { assert.equal(res.statusCode,200); resolve(JSON.parse(text)); } catch(error) { reject(error); } });
  });
  req.on('error',reject); req.on('timeout',()=>req.destroy(new Error('MCP RPC timed out'))); req.end(body);
});
for (const [kind, args] of [['compatibility-entry', [compatibility, '__internal', 'lody-mcp-http-host']], ['standalone', [lean]]]) {
  const data = await realpath(await mkdtemp(path.join(os.tmpdir(), 'studio-mcp-runtime-')));
  const token = randomBytes(32).toString('base64url');
  const started = performance.now();
  const child = spawn(node, args, { windowsHide: true, stdio: ['pipe', 'ignore', 'pipe', 'pipe'], env: { ...process.env, LODY_DATA_DIR: data, LODY_PLATFORM: 'local', LODY_MCP_HTTP_TOKEN: token } });
  const exited = once(child, 'exit');
  let diagnostic = ''; child.stderr.on('data', (chunk) => { diagnostic = (diagnostic + chunk).slice(-2000); });
  const lines = createInterface({ input: child.stdio[3] });
  let timer;
  try {
    const [line] = await Promise.race([once(lines, 'line'), exited.then(() => { throw new Error('Helper exited before handshake: ' + diagnostic); }), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('MCP handshake timeout')), 15000); })]);
    clearTimeout(timer);
    const handshake = JSON.parse(line); assert.equal(handshake.type, 'lody-mcp-http-listening');
    const startupMs = Math.round(performance.now() - started);
    const url = 'http://127.0.0.1:' + handshake.port + '/mcp';
    assert.equal(await status(url, { 'content-type': 'application/json' }, 'POST'), 401);
    assert.equal(await status(url, { authorization: 'Bearer ' + token }), 405);
    const initialized = await rpc(url,token,data,'initialize',{protocolVersion:'2025-03-26',capabilities:{},clientInfo:{name:'studio-runtime-check',version:'0.10.2'}});
    assert.equal(initialized.result?.serverInfo?.name,'agentstudio');
    const inventory = await rpc(url,token,data,'tools/list');
    assert.ok(inventory.result?.tools?.length > 0);
    const tools = inventory.result.tools.map((row) => row.name).sort();
    if (baselineTools) assert.deepEqual(tools,baselineTools); else baselineTools = tools;
    const rss = Number(execFileSync('powershell.exe', ['-NoProfile', '-Command', `(Get-Process -Id ${child.pid}).WorkingSet64`], { encoding: 'utf8', windowsHide: true }).trim());
    child.stdin.end();
    const [code] = await Promise.race([exited, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('MCP stdin shutdown timeout')), 8000); })]);
    clearTimeout(timer); assert.equal(code, 0);
    rows.push({ kind, data, startupMs, workingSetMiB: Math.round(rss / 1024 ** 2), unauthorized: 401, authenticatedGet: 405, toolCount:inventory.result.tools.length, stdinExitCode: code });
    checks.push(`${kind}: loopback handshake, token authentication, completed GET response, tool inventory and owned stdin exit`);
  } finally { clearTimeout(timer); lines.close(); if (child.exitCode === null) { child.kill(); await exited; } }
}
checks.push('the two current shipped entry points expose identical tool names');
for (const [name, expected] of Object.entries(runtimeSha256)) assert.equal(await hash(path.join(runtime, name)), expected);
const output = path.join(desktop, 'runtime/state/mcp-runtime'); await mkdir(output, { recursive: true });
const report = { ok: true, syntheticOnly: true, realModelCalls: false, scope: 'same-runtime-entry-parity', rows, checks, runtimeSha256, workingSetDifferenceMiB: rows[0].workingSetMiB - rows[1].workingSetMiB, fixturesRetained: true, testedAt: new Date().toISOString(), limits: ['Current staged entry-point protocol parity, not a repeated v0.10.1 memory comparison, real model execution or complete daemon acceptance.'] };
await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report));
