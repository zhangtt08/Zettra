import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, mkdir, copyFile, writeFile, readFile, rm } from "node:fs/promises";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import path from "node:path";
import os from "node:os";
import { request, projectRows, socketPaths } from "../runtime/local-client.mjs";

test("desktop data directories have separate pipes and cannot fall back to the ordinary client", () => {
  const first = socketPaths('C:\\AgentStudioTest\\one');
  const second = socketPaths('C:\\AgentStudioTest\\two');
  assert.notDeepEqual(first, second);
  assert.deepEqual(first, socketPaths('c:\\agentstudiotest\\ONE\\.'));
  assert.throws(() => socketPaths('relative'), /绝对目录/);
  assert.throws(() => socketPaths(''), /绝对目录/);
});

test("local IPC sends UTF-8 JSON over the owned pipe and projects a safe catalog", async () => {
  const pipe = `\\\\.\\pipe\\agent-studio-client-${randomUUID()}`;
  const server = http.createServer(async (req, res) => {
    assert.equal(req.headers["x-lody-local-control"], "1");
    assert.equal(req.url, "/project-control");
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const data = Buffer.concat(chunks);
    assert.equal(Number(req.headers["content-length"]), data.length);
    assert.equal(JSON.parse(data).rootPath, "D:\\测试项目");
    res.end(JSON.stringify({ ok: true, type: "local-project/list", result: { workspaces: [{ workspaceId: "workspace", projects: [{ id: "project", name: "测试项目", rootPath: "D:\\测试项目", privateField: "excluded" }] }] } }));
  });
  server.listen(pipe);
  await once(server, "listening");
  try {
    const response = await request(pipe, "/project-control", { rootPath: "D:\\测试项目" });
    assert.deepEqual(projectRows(response), [{ id: "project", name: "测试项目", path: "D:\\测试项目", workspaceId: "workspace" }]);
  } finally { await new Promise((resolve) => server.close(resolve)); }
});

test("bridge readiness bypasses a busy machine RPC queue but still rejects a failed health probe", { timeout: 20000 }, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "agent-studio-busy-status-"));
  await mkdir(path.join(root, "cli"));
  await mkdir(path.join(root, "data", "run"), { recursive: true });
  for (const file of ["bridge.mjs", "local-client.mjs", "daemon-control.mjs", "agent-homes.mjs", "task-notices.mjs", "collaboration.mjs", "parallel.mjs", "project-review.mjs", "atomic-state.mjs", "project-context.mjs", "task-context.mjs", "task-graph.mjs"]) {
    await copyFile(new URL(`../runtime/${file}`, import.meta.url), path.join(root, file));
  }
  await writeFile(path.join(root, 'agent-homes.mjs'), 'export async function prepareAgentHomes() { return {}; }');
  const namespace = randomUUID();
  await writeFile(path.join(root, 'local-client.mjs'), `
    export { request, projectRows, runtimeId } from ${JSON.stringify(new URL('../runtime/local-client.mjs', import.meta.url).href)};
    export function socketPaths() { return ${JSON.stringify({ probe: `\\\\.\\pipe\\agent-studio-fixture-probe-${namespace}`, control: `\\\\.\\pipe\\agent-studio-fixture-control-${namespace}` })}; }
  `);
  await writeFile(path.join(root, "cli", "index.js"), `
    const http = await import('node:http');
    const fs = await import('node:fs/promises');
    const path = await import('node:path');
    const { socketPaths } = await import('../local-client.mjs');
    const sockets = socketPaths();
    const data = process.env.LODY_DATA_DIR;
    // A model probe holds the machine queue; it cannot answer machine/status.
    let addAttempts = 0, addedProject;
    const control = http.createServer(async (req, res) => {
      if (!await fs.stat(path.join(data, 'enable-projects')).then(() => true, () => false)) return;
      let raw = ''; for await (const chunk of req) raw += chunk;
      const payload = JSON.parse(raw);
      if (payload.type === 'local-project/list') {
        res.end(JSON.stringify({ type: 'local-project/list', result: { workspaces: [{ workspaceId: 'fixture', projects: addedProject ? [addedProject] : [] }] } }));
      } else if (payload.type === 'local-project/add') {
        if (++addAttempts === 1) { res.end(JSON.stringify({ ok: false, type: 'local-project/add', error: 'workspace_not_found', message: 'Workspace not ready' })); return; }
        if (addedProject) { res.end(JSON.stringify({ ok: false, error: 'unsafe or repeated add' })); return; }
        addedProject = { localProjectId: 'synthetic-project', name: 'Synthetic project', rootPath: payload.rootPath };
        await fs.writeFile(path.join(data, 'project-add.json'), JSON.stringify({ addAttempts, added: 1 }));
        res.end(JSON.stringify({ type: 'local-project/add', result: {} }));
      }
    });
    const probe = http.createServer(async (_req, res) => {
      const unhealthy = await fs.stat(path.join(data, 'unhealthy')).then(() => true, () => false);
      res.end(JSON.stringify({ ok: !unhealthy, pid: process.pid, cliVersion: 'fixture' }));
    });
    control.listen(sockets.control);
    probe.listen(sockets.probe);
    await fs.writeFile(path.join(data, 'run', 'daemon.json'), JSON.stringify({ pid: process.pid, socketPath: sockets.probe, controlSocketPath: sockets.control }));
    await fs.writeFile(path.join(data, 'workspace-catalog.json'), JSON.stringify({ machine: { machineId: 'fixture' }, identity: { userId: 'fixture' }, workspaces: [{ workspaceId: 'fixture', state: 'active' }] }));
    process.on('SIGINT', () => process.exit(0));
  `);
  const child = spawn(process.execPath, [path.join(root, "bridge.mjs")], {
    env: { ...process.env, LODY_DATA_DIR: path.join(root, "data") }, windowsHide: true,
    stdio: ["pipe", "pipe", "inherit"],
  });
  const exited = once(child, "exit");
  const pending = new Map();
  let next = 0;
  createInterface({ input: child.stdout }).on("line", (line) => {
    const result = JSON.parse(line);
    const reply = pending.get(result.id);
    if (!reply) return;
    pending.delete(result.id);
    if (result.ok) reply.resolve(result.result); else reply.reject(new Error(result.error));
  });
  const call = (action, payload) => new Promise((resolve, reject) => {
    const id = next++;
    pending.set(id, { resolve, reject });
    child.stdin.write(`${JSON.stringify({ id, action, payload })}\n`);
  });
  try {
    const started = await call("start");
    assert.equal(started.state, "ready");
    assert.equal(started.chatReady, false);
    assert.ok(started.resources.freeMemoryGB > 0);
    assert.equal((await call("status")).state, "ready");
    await writeFile(path.join(root, 'data/enable-projects'), '1');
    const rows = await call('addProject', { path: path.join(root, 'synthetic-project') });
    assert.equal(rows[0].id, 'synthetic-project');
    assert.deepEqual(JSON.parse(await readFile(path.join(root, 'data/project-add.json'), 'utf8')), { addAttempts: 2, added: 1 });
    await writeFile(path.join(root, "data", "unhealthy"), "1");
    await assert.rejects(call("status"));
    assert.equal((await call("status")).state, "failed");
    assert.equal((await call("stop")).state, "stopped");
    await writeFile(path.join(root, 'data/run/daemon.json'), 'null');
    await assert.rejects(call('start'), /原有引擎记录无效/);
    assert.equal(await readFile(path.join(root, 'data/run/daemon.json'), 'utf8'), 'null');
    const previousOwner = JSON.stringify({ pid: process.pid, socketPath: 'legacy-fixture', controlSocketPath: 'legacy-fixture' });
    await writeFile(path.join(root, 'data/run/daemon.json'), previousOwner);
    await assert.rejects(call('start'), /数据目录仍被其他引擎/);
    assert.equal(await readFile(path.join(root, 'data/run/daemon.json'), 'utf8'), previousOwner);
  } finally {
    child.stdin.end();
    await exited;
    assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
    assert.ok(path.basename(root).startsWith('agent-studio-busy-status-'));
    await rm(root, { recursive: true, force: true });
  }
});

test("local IPC rejects oversized replies and protocol errors", async () => {
  const pipe = `\\\\.\\pipe\\agent-studio-client-${randomUUID()}`;
  const server = http.createServer((req, res) => {
    if (req.url === "/large") res.end(JSON.stringify({ data: "x".repeat(2 * 1024 * 1024) }));
    else if (req.url === "/error") { res.statusCode = 403; res.end(JSON.stringify({ ok: false, error: "forbidden" })); }
    else res.end("invalid-json");
  });
  server.listen(pipe);
  await once(server, "listening");
  try {
    await assert.rejects(request(pipe, "/large"), /超过限制/);
    await assert.rejects(request(pipe, "/error"), /forbidden/);
    await assert.rejects(request(pipe, "/malformed"), SyntaxError);
  } finally { await new Promise((resolve) => server.close(resolve)); }
});

test("independent IPC calls do not reuse a retired pipe connection", async () => {
  const pipe = `\\\\.\\pipe\\agent-studio-retired-${randomUUID()}`;
  const retired = new WeakSet();
  const server = http.createServer((req, res) => {
    if (retired.has(req.socket)) {
      res.statusCode = 503;
      res.end(JSON.stringify({ ok: false, error: "retired_connection" }));
      return;
    }
    retired.add(req.socket);
    res.end(JSON.stringify({ ok: true }));
  });
  server.listen(pipe);
  await once(server, "listening");
  try {
    assert.equal((await request(pipe, "/healthz")).ok, true);
    assert.equal((await request(pipe, "/healthz")).ok, true);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});
