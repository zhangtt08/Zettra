// Real private engine and MCP transport; all Agents and content are synthetic.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { mkdtemp, mkdir, writeFile, readFile } from 'node:fs/promises';
import { watch } from 'node:fs';
import { randomUUID, createHash } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [reportPath] = process.argv.slice(2);
assert.ok(reportPath && path.isAbsolute(reportPath), 'Supply a new absolute report path');
await mkdir(path.dirname(reportPath), {recursive:true});
const runtime = path.join(desktop, 'runtime-dist');
const cliPackage = path.resolve(desktop, '../../apps/cli/package.json');
const fixture = await mkdtemp(path.join(os.tmpdir(), 'studio-delegation-acp-'));
const data = path.join(fixture, 'data'), native = path.join(fixture, 'native');
await mkdir(data); await mkdir(native); await writeFile(path.join(fixture, 'events.jsonl'), '');
const sentinels = ['.codex/sessions/preserved.jsonl', '.dsh/sessions/preserved.jsonl'];
for (const name of sentinels) { const file = path.join(native, name); await mkdir(path.dirname(file), { recursive: true }); await writeFile(file, 'SYNTHETIC_NATIVE_HISTORY'); }
const hash = async file => createHash('sha256').update(await readFile(file)).digest('hex');
const runtimeFiles = ['bridge.mjs', 'cli/index.js', 'cli/agent-studio-client.js'];
const runtimeSha256 = Object.fromEntries(await Promise.all(runtimeFiles.map(async name => [name, await hash(path.join(runtime, name))])));
const child = spawn(path.join(runtime, 'node.exe'), [path.join(runtime, 'bridge.mjs')], { env: { ...process.env, LODY_DATA_DIR: data, AGENT_STUDIO_NATIVE_HOME: native }, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
const exited = once(child, 'exit'), pending = new Map(); let sequence = 0;
child.stderr.resume(); child.stdin.on('error', () => {});
createInterface({ input: child.stdout }).on('line', line => {
  let value; try { value = JSON.parse(line); } catch { return; }
  const waiter = pending.get(value.id); if (!waiter) return;
  pending.delete(value.id); clearTimeout(waiter.timer); value.ok ? waiter.resolve(value.result) : waiter.reject(Error(value.error));
});
child.on('exit', () => { for (const row of pending.values()) { clearTimeout(row.timer); row.reject(Error('Owned bridge exited')); } pending.clear(); });
const request = (action, payload) => new Promise((resolve, reject) => {
  const id = ++sequence, timer = setTimeout(() => { pending.delete(id); reject(Error('Delegation deadline: ' + action)); }, 180000);
  pending.set(id, { resolve, reject, timer }); child.stdin.write(JSON.stringify({ id, action, payload }) + '\n');
});
const checks = []; let ok = false, failure, sessionId, shutdown;
try {
  assert.equal((await request('start')).state, 'ready');
  const agents = [];
  for (const role of ['root', 'left', 'right']) agents.push(await request('chatAddAgent', { name: 'Synthetic delegation ' + role, agentType: 'codex', cliType: 'custom', customAcp: { command: path.join(runtime, 'node.exe'), args: [path.join(desktop, 'tests/fixtures/delegation-acp.mjs'), role, fixture, cliPackage] } }));
  const operationId = randomUUID(), marker = 'STUDIO_DELEGATION_' + randomUUID(), turnId = randomUUID();
  await writeFile(path.join(fixture, 'inputs.json'), JSON.stringify({ operationId, agents: agents.slice(1).map(agent => ({ id: agent.id })) }));
  sessionId = randomUUID();
  const accepted = await request('chatSend', { sessionId, configId: agents[0].id, turnId, text: 'SYNTHETIC: delegate two parts through your builtin MCP, then combine their visible results. Marker ' + marker });
  if (accepted.sessionId !== undefined) assert.equal(accepted.sessionId, sessionId);
  checks.push('a single Studio conversation submits one root-Agent input');
  await new Promise((resolve, reject) => {
    let reading = false, again = false, done = false;
    const timer = setTimeout(() => finish(Error('Delegation result deadline')), 200000);
    const watcher = watch(fixture, { recursive: true }, () => { void check(); });
    const finish = error => { if (done) return; done = true; clearTimeout(timer); watcher.close(); error ? reject(error) : resolve(); };
    async function check() {
      if (done) return;
      if (reading) { again = true; return; } reading = true;
      try {
        const events = (await readFile(path.join(fixture, 'events.jsonl'), 'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse);
        if (events.some(event => event.phase === 'fixture-error' || event.phase === 'tool-error')) throw Error('Synthetic Agent/MCP fixture rejected; inspect its private events');
        const page = await request('chatRead', { sessionId });
        if (page.turns.some(turn => turn.id === turnId && ['failed', 'canceled', 'delivery_unknown'].includes(turn.status))) throw Error('Root input did not complete successfully');
        const visible = page.turns.filter(turn => turn.role === 'assistant').flatMap(turn => turn.items || []).filter(item => item.type === 'text').map(item => item.text).join('\n');
        if (!visible.includes('COLLAB_RESULT') || !visible.includes('"value":14')) return;
        const finalReply=page.turns.find(turn=>turn.role==='assistant'&&(turn.items||[]).some(item=>item.type==='text'&&item.text.includes('COLLAB_RESULT')));
        if(!finalReply?.finished||page.meta.status?.type!=='idle')return;
        assert.ok(visible.includes(marker));
        assert.equal(page.turns.filter(turn => turn.id === turnId).length, 1);
        assert.equal(events.filter(event => event.phase === 'child-input' && event.role === 'left').length, 1);
        assert.equal(events.filter(event => event.phase === 'child-input' && event.role === 'right').length, 1);
        assert.ok(events.filter(event => event.phase === 'child-input').every(event => event.marker === marker));
        checks.push('the root Agent calls real builtin MCP create-many and two distinct synthetic Agents execute once despite a repeated Operation request');
        checks.push('child visible results return automatically to the original conversation and the root preserves their marker and combines 6+8=14');
        finish();
      } catch (error) { if (!(error instanceof SyntaxError) && error.code !== 'ENOENT') finish(error); }
      finally { reading = false; if (again && !done) { again = false; void check(); } }
    }
    void check();
  });
  await request('stop');
  const restartedReceipt=JSON.parse(await readFile(path.join(data,'last-shutdown.json'),'utf8'));
  assert.equal(restartedReceipt.confirmed,true);assert.equal(restartedReceipt.exitCode,0);
  assert.equal((await request('start')).state,'ready');
  const continuationId=randomUUID();
  await request('chatSend',{sessionId,turnId:continuationId,configId:agents[1].id,text:'CONTINUE_AFTER_DELEGATION: report the completed result retained from the previous Agent.'});
  await new Promise((resolve,reject)=>{
    let reading=false,again=false,done=false;
    const finish=error=>{if(done)return;done=true;clearTimeout(timer);watcher.close();error?reject(error):resolve();};
    const timer=setTimeout(()=>finish(Error('Restarted handoff deadline')),120000);
    const watcher=watch(fixture,{recursive:true},()=>{void check();});
    async function check(){if(done)return;if(reading){again=true;return;}reading=true;try{
      const page=await request('chatRead',{sessionId});
      const turn=page.turns.find(row=>row.id===continuationId);
      if(['failed','canceled','delivery_unknown'].includes(turn?.status))throw Error('Restarted handoff input failed');
      const visible=page.turns.filter(row=>row.role==='assistant').flatMap(row=>row.items||[]).filter(item=>item.type==='text').map(item=>item.text).join('\n');
      if(!visible.includes('CONTINUED_DELEGATION marker='+marker+' total=14'))return;
      const turns=[...page.turns],seenCursors=new Set();let cursor=page.cursor;
      while(cursor){assert.ok(!seenCursors.has(cursor));seenCursors.add(cursor);const older=await request('chatRead',{sessionId,cursor});turns.unshift(...older.turns);cursor=older.cursor;}
      const fullVisible=turns.filter(row=>row.role==='assistant').flatMap(row=>row.items||[]).filter(item=>item.type==='text').map(item=>item.text).join('\n');
      assert.ok(fullVisible.includes('COLLAB_RESULT'));assert.equal(page.meta.segments,2);
      assert.equal(turns.filter(row=>row.id===turnId).length,1);assert.equal(turns.filter(row=>row.id===continuationId).length,1);
      checks.push('after a confirmed engine restart a different Agent continues the same conversation with the prior collaboration marker and result, without the new user input supplying them');
      finish();
    }catch(error){if(!(error instanceof SyntaxError)&&error.code!=='ENOENT')finish(error);}finally{reading=false;if(again&&!done){again=false;void check();}}}void check();
  });
  for (const name of sentinels) assert.equal(await readFile(path.join(native, name), 'utf8'), 'SYNTHETIC_NATIVE_HISTORY');
  checks.push('synthetic native Codex/DSH histories remain unchanged');
  ok = true;
} catch (error) { failure = { kind: error.name, message: error.message }; }
finally {
  try { await request('stop'); shutdown = JSON.parse(await readFile(path.join(data, 'last-shutdown.json'), 'utf8')); }
  finally { child.stdin.end(); assert.equal((await exited)[0], 0); }
}
assert.equal(shutdown.confirmed, true); assert.equal(shutdown.exitCode, 0);
for (const [name, sha] of Object.entries(runtimeSha256)) assert.equal(await hash(path.join(runtime, name)), sha);
const report = { ok, syntheticOnly: true, realModelCalls: false, testedAt: new Date().toISOString(), fixture, sessionId, checks, failure, shutdown: { confirmed: shutdown.confirmed, exitCode: shutdown.exitCode }, runtimeSha256, limits: ['Real private engine and its supplied builtin MCP; synthetic Agents, not a four-real-provider inference acceptance.', 'No daily profile, native credentials, transcript export or original project modification.'] };
await writeFile(reportPath, JSON.stringify(report, null, 2), { flag: 'wx' });
console.log(JSON.stringify(report));
if (!ok) process.exitCode = 1;
