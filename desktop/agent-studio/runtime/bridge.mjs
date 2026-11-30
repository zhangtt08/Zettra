import { spawn } from "node:child_process";
import { readFile, writeFile, mkdir, open, stat } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import os from "node:os";
import { TaskNotices } from "./task-notices.mjs";
import { Collaboration } from "./collaboration.mjs";
import { TaskContext } from "./task-context.mjs";
import { ProjectReview } from './project-review.mjs';
import { Parallel } from './parallel.mjs';
import { prepareAgentHomes } from "./agent-homes.mjs";
import { createInterface } from "node:readline";
import { request, socketPaths, runtimeId, projectRows } from "./local-client.mjs";

const root = path.dirname(fileURLToPath(import.meta.url));
process.env.LODY_DESKTOP_NATIVE_CONFIG = "1";
process.env.LODY_DESKTOP_ISOLATED_HISTORY = "1";
const data = process.env.LODY_DATA_DIR;
if (!data || !path.isAbsolute(data)) throw new Error("Desktop host must supply its private data directory");
// The embedded author uses the same scoped endpoints as its owned daemon.
process.env.LODY_LOCAL_RUNTIME_ID = runtimeId(data);
process.env.LODY_E2E = '0';
process.env.LODY_LOCKS_DIR = path.join(data, 'locks');
const sockets = socketPaths();
let daemon;
let daemonExit;
let state = "stopped";
let accepting = true;
let operation = Promise.resolve();
let lastError = "";
let chatClient;
let chatClientOpening;
let nativeSettingsSync;
let activeRequests = 0;
// Only a real catalog plus a successful capability probe make chat usable.
let chatReady = false;
const taskNotes = new TaskContext(data);
const shutdownFile = path.join(data, "last-shutdown.json");
const incompleteShutdown = "上次引擎退出未确认持久化完成；已登记的项目请在重启后核对。";
const emit = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);

const taskMonitor = new TaskNotices({ dataDir: data, emit: (noticeData) => emit({ event: "task-notices", data: noticeData }),
  list: async () => {
    if (state !== "ready") return [];
    const author = await client(); let rows = [], offset, pages = 0;
    do {
      const page = await author.schedules({ action: "list", ...(offset === undefined ? {} : { offset }) });
      rows.push(...page.schedules); offset = page.nextOffset;
      if (state !== "ready") break;
      // A misbehaving backend that always returns a cursor must not hang one
      // bridge request inside an endless loop.
      if (++pages > 64) throw new Error("定时任务列表分页未推进，请停止并重启引擎后再试");
    } while (offset !== undefined);
    return rows;
  }, read: async (sessionId) => (await client()).read({ sessionId }),
});
async function taskNotices(payload) { return taskMonitor.request(payload); }
const relay = new Collaboration({ dataDir: data, client, emit: (data) => emit({ event: 'collaboration', data }),
  onPlan: async (plan, current) => {
    const withModel = (step) => ({ ...step, ...(plan.models?.[step.configId] ? { model: plan.models[step.configId] } : {}) });
    await parallelOwner.request({
      action: 'start', id: plan.id, projectId: plan.projectId, goal: plan.goal,
      steps: plan.steps.map(withModel),
      reviewer: withModel({ configId: plan.reviewer, instruction: '核对各并行分支的成果并汇总结论' }),
      ...(plan.notes || plan.taskContext ? { notes: plan.notes || plan.taskContext } : {}),
    }, { planTurnId: plan.planTurnId, current });
  } });
async function collaboration(payload) { return relay.request(payload); }
const review = new ProjectReview({ dataDir: data, projects, addProject,
  baseForProject: (projectId) => parallelOwner.runs.find((run) => [...(run.lanes || []), run.review].some((lane) => lane?.projectId === projectId))?.base });
const parallelOwner = new Parallel({ dataDir: data, client, review });
async function projectReview(payload) { return review.request(payload); }
async function parallel(payload) { return parallelOwner.request(payload); }
async function idleStatus() {
  if (activeRequests !== 1 || state !== 'ready' || chatClientOpening || relay.inflight || parallelOwner.inflight || parallelOwner.recoveryWork) return { idle: false, reason: '引擎仍有操作正在进行' };
  try {
    await relay.load(); await parallelOwner.load(); await relay.queue; await parallelOwner.queue;
    if (relay.active || parallelOwner.runs.some((run) => ['preparing', 'running', 'merging', 'reviewing'].includes(run.state))) return { idle: false, reason: '协作任务仍在执行' };
    const catalog = JSON.parse(await readFile(path.join(data, 'workspace-catalog.json'), 'utf8'));
    if (catalog.workspaces.filter((row) => row.state === 'active').length !== 1) return { idle: false, reason: '多个工作空间尚未全部确认空闲' };
    const result = await (await client()).canSleep();
    if (activeRequests !== 1) return { idle: false, reason: '检查期间出现新操作' };
    return result;
  } catch { return { idle: false, reason: '无法确认空闲，保留后台引擎' }; }
}
async function health() {
  const run = JSON.parse(await readFile(path.join(data, "run", "daemon.json"), "utf8"));
  if (!daemon || run.pid !== daemon.pid || run.socketPath !== sockets.probe || run.controlSocketPath !== sockets.control) throw new Error("本地引擎归属校验失败");
  const result = await request(sockets.probe, "/healthz", undefined, 1200);
  if (result.pid !== daemon.pid || !result.ok) throw new Error("另一个本地引擎占用了连接，请先关闭它后重试");
  return result;
}

async function identity() {
  await health();
  const catalog = JSON.parse(await readFile(path.join(data, "workspace-catalog.json"), "utf8"));
  const workspace = catalog.workspaces.find((item) => item.state === "active");
  if (!workspace || !catalog.machine?.machineId) throw new Error("本地工作空间尚未准备好");
  return { machineId: catalog.machine.machineId, workspaceId: workspace.workspaceId, userId: catalog.identity.userId };
}

async function client() {
  await health();
  if (chatClient) return chatClient;
  if (!chatClientOpening) chatClientOpening = (async () => {
    const ids = await identity();
    const { createAgentStudioClient } = await import("./cli/agent-studio-client.js");
    chatClient = await createAgentStudioClient({ ...ids, dataDir: data, controlSocketPath: sockets.control,
      isIsolatedSession: (projectId, sessionId) => parallelOwner.isolated(projectId, sessionId),
      taskContextForInput: async (sessionId) => {
        await relay.load(); await relay.queue;
        return (await currentTaskContext(sessionId)).text;
      },
      projectContextForInput: async ({ projectId, sessionId }) => {
        if (!projectId || parallelOwner.owns(projectId) || relay.runs.some((run) => run.sessionId === sessionId)) return undefined;
        await review.project(projectId);
        return parallelOwner.projectContext.get(projectId);
      } });
    return chatClient;
  })().finally(() => { chatClientOpening = undefined; });
  return chatClientOpening;
}
async function chatCatalog() {
  const catalog = await (await client()).catalog();
  if (catalog.length === 0) chatReady = false;
  return catalog;
}
async function chatDiscoverAgents(payload) {
  if (payload != null) throw new Error("本机 Agent 自动发现不接受附加参数");
  const owner = daemon;
  const { desktopAgentPresets, registerDiscoveredAgents } = await import("./agent-presets.mjs");
  const candidates = await desktopAgentPresets({ dataDir: data, installedOnly: true });
  // Filesystem discovery runs alongside normal requests. Only the config write
  // joins the owner's command queue, and an old scan cannot write after a restart.
  const registration = operation.then(async () => {
    if (!accepting || !owner || daemon !== owner || state !== 'ready') return { configs: [], added: [] };
    return registerDiscoveredAgents(await client(), candidates, { dataDir: data, runtimeDir: root });
  });
  operation = registration.catch(() => {});
  return registration;
}
async function chatRefresh(payload) {
  const author = await client();
  if (payload?.force === true && typeof payload.configId === "string") {
    nativeSettingsSync ??= prepareAgentHomes(data, process.env.AGENT_STUDIO_NATIVE_HOME)
      .finally(() => { nativeSettingsSync = undefined; });
    await nativeSettingsSync;
  }
  const probe = await author.refresh(payload);
  chatReady = !probe.error && probe.authRequired !== true && (probe.models ?? []).length > 0;
  return probe;
}
async function chatMagpiePreview(payload) { return (await client()).previewMagpie(payload); }
async function schedules(payload) { return (await client()).schedules(payload); }
async function chatCommands(payload) { return (await client()).commands(payload); }
async function chatGoal(payload) { return (await client()).goal(payload); }
async function chatList(payload) {
  if (payload != null && (typeof payload !== "object" || Array.isArray(payload) ||
      Object.keys(payload).some((key) => key !== "archived") ||
      (Object.hasOwn(payload, "archived") && typeof payload.archived !== "boolean"))) {
    throw new Error('会话列表的归档筛选无效');
  }
  return (await client()).list(payload?.archived === true);
}
async function chatArchive(payload) { return (await client()).archiveSession(payload); }
async function assertIndependentConversation(sessionId) {
  if (parallelOwner.runs.some((run) => [...run.steps, run.reviewer].some((step) => step.sessionId === sessionId))) {
    throw new Error('并行分支由任务管理，请在协作页查看分工和成果');
  }
  await relay.load(); await relay.queue;
  if (relay.runs.some((run) => ['running', 'planning', 'paused'].includes(run.state) && run.sessionId === sessionId)) {
    throw new Error('请先结束管理此会话的接力任务');
  }
}
async function chatFork(payload) {
  await assertIndependentConversation(payload?.sessionId);
  return (await client()).fork(payload);
}
async function chatMove(payload) {
  await assertIndependentConversation(payload?.sessionId);
  if (payload?.projectId !== null && payload?.discard !== true) {
    const target = await review.project(payload?.projectId);
    if (parallelOwner.owns(target.id)) throw new Error('不能移入并行任务管理的工作区');
    if (!(await stat(target.path)).isDirectory()) throw new Error('目标工作区目录不可用');
  }
  return (await client()).moveWorkspace(payload);
}
async function chatDelete(payload) {
  if (parallelOwner.runs.some((run) => [...run.steps, run.reviewer].some((step) => step.sessionId === payload?.sessionId))) throw new Error('并行分支的会话由任务管理，请在协作页结束任务后再删除');
  const result = await (await client()).deleteSession(payload);
  await taskNotes.remove(payload.sessionId).catch((error) => process.stderr.write(`无法清理任务约定：${error.message}\n`));
  return result;
}
async function taskContext(payload) {
  const { action, sessionId, expectedRevision, text } = payload || {};
  if (action !== 'read' && action !== 'save') throw new Error('任务约定请求无效');
  const author = await client();
  await author.assertConversation({ sessionId });
  if (action === 'save') {
    await assertIndependentConversation(sessionId);
    return taskNotes.save(sessionId, expectedRevision, text);
  }
  return currentTaskContext(sessionId);
}
async function currentTaskContext(sessionId) {
  await relay.load(); await relay.queue;
  const run = relay.runs.find((row) => row.sessionId === sessionId);
  if (run && ['running', 'planning', 'paused'].includes(run.state)) {
    return { text: run.taskContext || '', revision: 0, locked: true };
  }
  const saved = await taskNotes.get(sessionId);
  const locked = parallelOwner.runs.some((run) => [...run.steps, run.reviewer].some((step) => step.sessionId === sessionId));
  return { ...saved, text: saved.revision ? saved.text : run?.taskContext || '', locked };
}
async function chatContextPreview(payload) {
  await assertIndependentConversation(payload?.sessionId);
  const preview = await (await client()).previewContinuation(payload);
  const note = await currentTaskContext(payload.sessionId);
  return { ...preview, taskContext: note.text };
}
async function chatSend(payload) {
  if (parallelOwner.owns(payload?.projectId) || parallelOwner.runs.some((run) => [...run.steps, run.reviewer].some((step) => step.sessionId === payload?.sessionId))) throw new Error('独立分支由并行任务管理，请在协作页核对进度；需要补充分工请新建任务');
  await relay.load().catch(() => {}); await relay.queue;
  if (relay.enabled && relay.runs.some((run) => ['running', 'planning'].includes(run.state) && run.sessionId === payload?.sessionId)) throw new Error('请先在协作任务中暂停接力，再向该对话发送新输入');
  if (payload && Object.hasOwn(payload, 'initialTaskContext')) {
    const { initialTaskContext, ...input } = payload;
    await assertIndependentConversation(input.sessionId);
    await (await client()).validateSend(input);
    await taskNotes.save(input.sessionId, 0, initialTaskContext, true);
    payload = input;
  }
  return (await client()).send(payload);
}
async function chatRead(payload) { return (await client()).read(payload); }
async function chatCancel(payload) { return (await client()).cancel(payload); }
async function chatPermission(payload) { return (await client()).respondPermission(payload); }
async function chatMagpie(payload) { return (await client()).addMagpieProvider(payload); }
async function chatHandoff(payload) {
  if (parallelOwner.runs.some((run) => [...run.steps, run.reviewer].some((step) => step.sessionId === payload?.sessionId))) throw new Error('并行分支的 Agent 由任务分工管理，请新建任务调整');
  await relay.load(); await relay.queue;
  if (relay.runs.some((run) => ['running', 'planning', 'paused'].includes(run.state) && run.sessionId === payload?.sessionId)) {
    throw new Error('此对话由接力任务管理，请在协作页处理分工');
  }
  return (await client()).handoff(payload);
}
async function chatAgentPresets() {
  return (await import("./agent-presets.mjs")).desktopAgentPresets({ dataDir: data });
}
async function chatConnectAgent(payload) {
  if (!payload || typeof payload !== "object" || Object.keys(payload).some((key) => !["preset", "executable"].includes(key))
    || !["zcode", "deepseek", "codex", "qoder"].includes(payload.preset)
    || (payload.executable !== undefined && (typeof payload.executable !== "string" || payload.executable.length > 4096))) throw new Error("无效的 Agent 接入参数");
  const author = await client();
  const config = await (await import("./agent-presets.mjs")).preferredAgentConfig(payload, { dataDir: data, runtimeDir: root });
  return author.registerAgent(config);
}
async function chatAddAgent(payload) { return (await client()).registerAgent(payload); }
async function chatAgentDirectory() { return (await client()).agentDirectory(); }

function waitForReady(child, deadline = 45000) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    let timer;
    let ended = false;
    const finish = (error, result) => {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      child.off("exit", onExit);
      child.off("error", onError);
      if (error) reject(error); else resolve(result);
    };
    const onExit = (code) => finish(new Error(code === 3 ? "另一个引擎已在运行，请先关闭它后重试" : `本地引擎启动失败（${code}），请查看运行日志`));
    const onError = () => finish(new Error("无法启动内置 Node 本地引擎"));
    const poll = async () => {
      if (ended) return;
      try {
        const ready = await health();
        // Health only proves the engine sockets are up. A first run with an empty
        // data directory provisions the implicit workspace after that, so the
        // catalog the desktop needs may still be missing here.
        await identity();
        finish(undefined, ready);
      }
      catch {
        if (Date.now() - started >= deadline) finish(new Error("本地引擎启动超时，请先停止引擎再重试"));
        else if (!ended) timer = setTimeout(poll, 250);
      }
    };
    child.once("exit", onExit);
    child.once("error", onError);
    void poll();
  });
}

async function start() {
  if (state === "ready") { await health(); return status(); }
  if (daemon && daemon.exitCode === null) throw new Error("旧引擎尚未退出，请先停止引擎");
  // An older version may still own this directory under its former pipe name.
  let previous;
  try { previous = JSON.parse(await readFile(path.join(data, 'run', 'daemon.json'), 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw new Error('无法核对原有引擎记录，未启动或覆盖数据'); }
  if (previous !== undefined) {
    if (!previous || !Number.isSafeInteger(previous.pid) || previous.pid <= 0) throw new Error('原有引擎记录无效，未启动或覆盖数据');
    let alive = true;
    try { process.kill(previous.pid, 0); }
    catch (error) { if (error.code === 'ESRCH') alive = false; else throw error; }
    if (alive) throw new Error('该数据目录仍被其他引擎使用，未接管或停止它');
  }
  // Never attach to, signal or replace a foreign daemon, even with another data path.
  try {
    await request(sockets.probe, "/healthz", undefined, 1200);
    throw new Error("另一个引擎已占用本地连接，请先关闭它后重试");
  } catch (error) {
    if (!["ENOENT", "ECONNREFUSED"].includes(error.code)) throw error;
  }
  await mkdir(path.join(data, "logs"), { recursive: true });
  const log = await open(path.join(data, "logs", "desktop-engine.log"), "a");
  state = "starting";
  chatReady = false;
  try {
    const agentHomes = await prepareAgentHomes(data, process.env.AGENT_STUDIO_NATIVE_HOME);
    daemon = spawn(process.execPath, ["--import", pathToFileURL(path.join(root, "daemon-control.mjs")).href, path.join(root, "cli", "index.js"), "start", "--machine-name", "Zettra", "--cli-types", "codex"], {
      cwd: data, windowsHide: true, stdio: ["pipe", log.fd, log.fd],
      env: { ...process.env, ...agentHomes,
        LODY_SESSION_GC_IDLE_TIMEOUT_MS: process.env.LODY_SESSION_GC_IDLE_TIMEOUT_MS ?? '120000',
        LODY_SESSION_GC_SWEEP_INTERVAL_MS: process.env.LODY_SESSION_GC_SWEEP_INTERVAL_MS ?? '30000',
        LODY_PLATFORM: "local", LODY_LOCAL_RUNTIME_ID: runtimeId(data), LODY_E2E: '0', LODY_LOCKS_DIR: path.join(data, 'locks'), PATH: `${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH || ""}` },
    });
    daemon.stdin.on("error", () => {});
    daemonExit = new Promise((resolve) => {
      daemon.once("error", () => { state = "failed"; resolve(-1); });
      daemon.once("exit", (code) => { if (state !== "stopping") state = "failed"; resolve(code); });
    });
    await waitForReady(daemon);
    state = "ready";
    await parallelOwner.start().catch(() => { parallelOwner.enabled = false; parallelOwner.failure = '并行记录暂不可用，原文件已保留；普通对话仍可使用。'; });
    // The retired reminder UI must not start a background schedule scan.
    await relay.start().catch(() => { relay.enabled = false; relay.failure = '协作记录暂不可用，未启动接力；原文件已保留。'; emit({ event: 'collaboration', data: { error: relay.failure } }); });
    lastError = "";
    return status();
  } catch (error) { state = "failed"; lastError = error.message; throw error; }
  finally { await log.close(); }
}

async function status() {
  if (state !== "ready") return { state, error: lastError, chatReady: false };
  try {
    const info = await health();
    // Machine RPCs queue behind model probes; the owned health socket stays responsive.
    let previous;
    try { previous = JSON.parse(await readFile(shutdownFile, "utf8")); } catch { /* First startup has no shutdown receipt. */ }
    return { state, version: info.cliVersion, pid: info.pid, resources: { freeMemoryGB: os.freemem() / 1024 ** 3 }, chatReady, warning: previous?.confirmed === false ? incompleteShutdown : undefined };
  } catch (error) { state = "failed"; lastError = error.message; throw error; }
}

async function projects() {
  const ids = await identity();
  return projectRows(await request(sockets.control, "/project-control", { type: "local-project/list", machineId: ids.machineId }));
}

async function addProject(payload) {
  if (!payload || typeof payload.path !== "string" || payload.path.length > 2048 || !path.isAbsolute(payload.path)) throw new Error("请输入有效的本地绝对目录路径");
  const ids = await identity();
  // This typed rejection occurs before project preparation or metadata writes.
  const deadline = Date.now() + 30000;
  for (;;) {
    try {
      await request(sockets.control, '/project-control', { type: 'local-project/add', machineId: ids.machineId, rootPath: payload.path, workspace: ids.workspaceId }, 30000);
      break;
    } catch (error) {
      if (error.remoteCode !== 'workspace_not_found' || error.remoteType !== 'local-project/add' || Date.now() >= deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  return projects();
}

async function stop() {
  await parallelOwner.stop().catch(() => { parallelOwner.enabled = false; });
  await taskMonitor.stop();
  await relay.stop().catch(() => { relay.failure = '协作暂停状态未能保存，重启后需核对执行对话。'; });
  if (chatClientOpening) await chatClientOpening.catch(() => {});
  if (chatClient) { await chatClient.close(); chatClient = undefined; }
  if (!daemon || daemon.exitCode !== null) { state = "stopped"; return { state }; }
  state = "stopping";
  daemon.stdin.end("agent-studio:stop\n");
  let timer;
  try {
    const exitCode = await Promise.race([daemonExit, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("引擎未在 18 秒内退出；桌面宿主将回收受管进程组")), 18000); })]);
    await writeFile(shutdownFile, `${JSON.stringify({ confirmed: exitCode === 0, exitCode })}\n`, { mode: 0o600 });
    state = "stopped";
    chatReady = false;
    daemon = undefined;
    lastError = "";
    return { state, warning: exitCode === 0 ? undefined : incompleteShutdown };
  } catch (error) {
    await writeFile(shutdownFile, `${JSON.stringify({ confirmed: false })}\n`, { mode: 0o600 }).catch(() => {});
    throw error;
  } finally { clearTimeout(timer); }
}

const actions = new Map(Object.entries({ start, status, projects, addProject, stop, idleStatus, chatCatalog, chatDiscoverAgents, chatRefresh, chatList, chatArchive, chatFork, chatMove, chatSend, chatRead, chatCancel, chatPermission, chatDelete, chatMagpie, chatMagpiePreview, chatHandoff, chatContextPreview, taskContext, chatAgentPresets, chatConnectAgent, chatAddAgent, chatAgentDirectory, schedules, chatCommands, chatGoal, taskNotices, collaboration, projectReview, parallel }));
// Reads and cancellations answer concurrently; everything else keeps one ordered queue.
const concurrent = new Set(["chatCatalog", "chatDiscoverAgents", "chatList", "chatRead", "chatCancel", "chatRefresh", "chatMagpiePreview", "chatCommands", "chatGoal", "taskNotices", "chatAgentDirectory", "collaboration", "projectReview", "parallel"]);

const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
input.on("line", (line) => {
  if (Buffer.byteLength(line) > 65536) { process.exitCode = 1; input.close(); return; }
  let message;
  try { message = JSON.parse(line); } catch { return; }
  if (!Number.isSafeInteger(message.id) || !accepting) return;
  const run = async () => {
    activeRequests++;
    try {
      const action = actions.get(message.action);
      if (!action) throw new Error("不支持的桌面引擎操作");
      emit({ id: message.id, ok: true, result: await action(message.payload) });
    } catch (error) { emit({ id: message.id, ok: false, error: error.message }); }
    finally { activeRequests--; }
  };
  if (concurrent.has(message.action) && !(message.action === "chatGoal" && ["set", "resume"].includes(message.payload?.action))) void run();
  else operation = operation.then(run);
});
input.on("close", () => {
  accepting = false;
  void operation.then(stop).catch(() => {}).finally(() => process.exit(0));
});
