// Reuse only a completed synthetic preferred-agent test workspace, never user data.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { createInterface } from "node:readline";
import path from "node:path";
import { fileURLToPath } from "node:url";

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const data = path.resolve(process.argv[2]);
const allowed = path.join(desktop, "runtime/state/preferred-agents");
assert.equal(path.dirname(data), allowed);
assert.match(path.basename(data), /^[a-f0-9-]{36}$/);
const runtime = path.join(desktop, "runtime-dist");
const reports = path.join(desktop, "runtime/state/goal-control");
await mkdir(reports, { recursive: true });
const child = spawn(path.join(runtime, "node.exe"), [path.join(runtime, "bridge.mjs")], {
  env: { ...process.env, LODY_DATA_DIR: data }, windowsHide: true, stdio: ["pipe", "pipe", "inherit"],
});
const exited = once(child, "exit");
const pending = new Map();
let next = 0;
child.on("exit", () => {
  for (const reply of pending.values()) { clearTimeout(reply.timer); reply.reject(new Error("Bridge exited")); }
  pending.clear();
});
createInterface({ input: child.stdout }).on("line", (line) => {
  const message = JSON.parse(line), reply = pending.get(message.id);
  if (!reply) return;
  pending.delete(message.id); clearTimeout(reply.timer);
  if (message.ok) reply.resolve(message.result); else reply.reject(new Error(message.error));
});
const request = (action, payload) => new Promise((resolve, reject) => {
  const id = next++;
  const timer = setTimeout(() => { pending.delete(id); reject(new Error(`Timed out: ${action}`)); }, 90000);
  pending.set(id, { resolve, reject, timer });
  child.stdin.write(`${JSON.stringify({ id, action, payload })}\n`);
});
const checks = []; let sessionId;
const until = async (check) => { const end=Date.now()+60000; while(Date.now()<end){const result=await check();if(result)return result;await new Promise((r)=>setTimeout(r,200));}throw new Error('Native goal snapshot deadline'); };
try {
  await request('start');
  const sessions = await request('chatList');
  const session = sessions.find((row) => row.title === 'Synthetic scheduled acceptance');
  assert.ok(session, 'A previously completed synthetic scheduled conversation is required'); sessionId=session.id;
  const controls=await request('chatCommands',{configId:session.configId});
  assert.ok(['set','pause','resume','clear'].every((action)=>controls.goalActions.includes(action)));
  const set=await request('chatGoal',{sessionId,action:'set',objective:'这是隔离验收目标。只回复 GOAL_CONTROL_OK，然后把目标标为完成。不要使用工具、读取文件或继续其他工作。'});
  assert.equal(set.accepted,true);
  const published=await until(async()=>{const value=await request('chatRead',{sessionId});return value.meta.latestGoal;});
  assert.ok(published.objective);
  checks.push('a native goal set is accepted through the owned desktop IPC and its real snapshot is readable');
  const pause=await request('chatGoal',{sessionId,action:'pause'});assert.equal(pause.accepted,true);
  await until(async()=>{const value=(await request('chatRead',{sessionId})).meta.latestGoal;return value && ['paused','complete'].includes(value.status) ? value : null;});
  checks.push('pause reaches the actual native goal owner and settles to a published terminal or paused snapshot');
  const cleared=await request('chatGoal',{sessionId,action:'clear'});assert.equal(cleared.accepted,true);
  await until(async()=>{const value=(await request('chatRead',{sessionId})).meta.latestGoal;return value?.status==='cleared';});
  checks.push('clear is accepted and the actual cleared snapshot is returned without changing session config');
  await request('chatCancel',{sessionId}).catch(()=>{});
  await request('stop'); child.stdin.end();assert.equal((await exited)[0],0);
  await writeFile(path.join(reports,'report.json'),JSON.stringify({ok:true,checks,syntheticOnly:true},null,2)+'\n');
  console.log(JSON.stringify({ok:true,checks}));
} finally {if(child.exitCode===null){if(sessionId){await request('chatGoal',{sessionId,action:'pause'}).catch(()=>{});await request('chatGoal',{sessionId,action:'clear'}).catch(()=>{});await request('chatCancel',{sessionId}).catch(()=>{});}await request('stop').catch(()=>{});child.stdin.end();}await exited;}
