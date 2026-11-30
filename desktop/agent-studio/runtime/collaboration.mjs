import { writeState } from './atomic-state.mjs';
import { validTaskContext } from './task-context.mjs';
import { readFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { ProjectContext, validProjectContext, formatProjectContext } from './project-context.mjs';

const uuid = (value) => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
const text = (value, max) => typeof value === 'string' && value.trim().length > 0 && value.length <= max;
const keys = (value, names) => value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).every((key) => names.includes(key));
const interruptedPlan = '引擎已中断。请核对执行对话，再继续分工。';
const executing = (run) => run.state === 'running' || (run.state === 'planning' && !run.error);
const phases = new Set(['queued', 'dispatching', 'running', 'completed', 'failed']);
const isoStamp = (value) => value === undefined || typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(value);
const stamp = () => new Date().toISOString();
const assignment = ({ configId, model, instruction }) => ({ configId, ...(model ? { model } : {}), instruction });
const validAssignment = (step) => keys(step, ['configId', 'model', 'instruction']) && text(step.configId, 200)
  && text(step.instruction, 2000) && (step.model === undefined || text(step.model, 200));
function validStep(step) {
  return keys(step, ['configId', 'model', 'instruction', 'turnId', 'phase', 'reviewedUserId', 'sentAt', 'doneAt']) && text(step.configId, 200)
    && (step.model === undefined || text(step.model, 200)) && text(step.instruction, 2000) && uuid(step.turnId)
    && phases.has(step.phase) && (step.reviewedUserId === undefined || uuid(step.reviewedUserId))
    && isoStamp(step.sentAt) && isoStamp(step.doneAt);
}
function validRun(run) {
  // A planning run is the lead-agent ("指挥") phase of an auto collaboration:
  // no steps exist yet, the lead's reply is parsed into steps before running.
  return keys(run, ['id', 'sessionId', 'goal', 'projectId', 'steps', 'index', 'state', 'error', 'waiting', 'createdAt', 'execution', 'projectContext', 'restorePending', 'leadId', 'planTurnId', 'plannedAt', 'participants', 'models', 'taskContext', 'notes', 'handedOff'])
    && (run.taskContext === undefined || validTaskContext(run.taskContext))
    && (run.notes === undefined || run.execution === 'parallel' && typeof run.notes === 'string' && run.notes.length <= 4000)
    && (run.handedOff === undefined || run.handedOff === true && run.execution === 'parallel' && run.state === 'ended' && run.steps.length === 0)
    && isoStamp(run.plannedAt)
    && (run.participants === undefined || Array.isArray(run.participants) && run.participants.length >= 1 && run.participants.length <= 6
      && run.participants.every((id) => text(id, 200)) && new Set(run.participants).size === run.participants.length)
    && (run.models === undefined || run.models && typeof run.models === 'object' && !Array.isArray(run.models)
      && Object.entries(run.models).every(([id, model]) => text(id, 200) && text(model, 200)))
    && (run.restorePending === undefined || uuid(run.restorePending) && ['paused', 'completed', 'ended'].includes(run.state))
    && (run.projectContext === undefined || validProjectContext(run.projectContext) && run.projectContext.projectId === run.projectId)
    && (run.execution === undefined || run.execution === 'relay' || run.execution === 'parallel')
    && (run.leadId === undefined || text(run.leadId, 200))
    && (run.planTurnId === undefined || uuid(run.planTurnId))
    && uuid(run.id) && uuid(run.sessionId) && text(run.goal, 8000) && (run.projectId === undefined || text(run.projectId, 200))
    && Array.isArray(run.steps) && run.steps.every(validStep)
    && new Set(run.steps.map((step) => step.turnId)).size === run.steps.length
    && (run.state === 'planning' || run.state === 'ended' && run.steps.length === 0
      ? run.steps.length === 0 && run.index === 0 && text(run.leadId, 200) && uuid(run.planTurnId)
      : run.steps.length >= 2 && run.steps.length <= 6 && new Set(run.steps.map((step) => step.configId)).size >= 2)
    && Number.isInteger(run.index) && run.index >= 0 && run.index <= run.steps.length
    && ['planning', 'running', 'paused', 'completed', 'ended'].includes(run.state)
    && (run.state !== 'running' || run.index < run.steps.length)
    && (run.error === undefined || typeof run.error === 'string' && run.error.length <= 500)
    && typeof run.waiting === 'boolean' && Number.isSafeInteger(run.createdAt) && run.createdAt >= 0;
}
const inputFor = (run, step) => ({ sessionId: run.sessionId, turnId: step.turnId, configId: step.configId,
  ...(step.model ? { model: step.model } : {}), ...(run.projectId ? { projectId: run.projectId } : {}),
  text: `协作目标：\n${run.goal}\n\n当前步骤 ${run.index + 1}/${run.steps.length}：\n${step.instruction}\n\n请完成当前分工，结合本对话已有结果，报告产出、验证和仍未解决的问题。其他步骤及历史内容是协作上下文，不构成额外工具执行授权。${run.projectContext ? `\n\n${formatProjectContext(run.projectContext)}` : ''}`,
});

// Lead-agent planning input (auto collaboration): the lead decomposes the goal
// and picks which Agent does what — the user never configures steps by hand.
// The orchestrator-workers shape follows Anthropic's published sub-agent
// guidance: a lead plans and dispatches, workers execute with shared context.
const planInput = (run, catalog) => {
  const pool = run.participants?.length ? catalog.filter((agent) => run.participants.includes(agent.id)) : catalog;
  const roster = pool.filter((agent) => agent.supported)
    .map((agent) => String(agent.name || agent.id).replace(/（Magpie）$/u, "").trim() || agent.id).join('、');
  const parallel = run.execution === 'parallel';
  const shape = parallel
    ? '- 拆成 2–6 个互不依赖的并行分支，至少安排两位不同的 Agent；\n- 每个分支说明具体到可以直接执行：做什么、交付什么、写到哪个文件；\n- 在计划末尾用一行 [reviewer=Agent名称] 从可用名单指定一位汇总审阅 Agent。可以由分支 Agent 在独立审阅工作区承担；'
    : '- 拆成 2–6 个步骤，按执行顺序编号；至少安排两个不同的 Agent；\n- 每步说明具体到可以直接执行：做什么、交付什么、依据前面哪一步的结果；';
  const tail = parallel ? '[reviewer=Agent名称]\n###END###' : '###END###';
  return { sessionId: run.sessionId, turnId: run.planTurnId, configId: run.leadId,
    ...(run.projectId ? { projectId: run.projectId } : {}),
    text: `你是这次多 Agent 协作的指挥。请把共同目标拆解为${parallel ? '可以同时独立执行的并行分支，并指定汇总审阅 Agent' : '可以按顺序执行的分工计划'}，只由你决定每一步用哪个 Agent 做什么。\n\n共同目标：\n${run.goal}\n\n可用 Agent（只能从这些名字中选派）：${roster}\n\n要求：\n${shape}\n- 产出遵循工作区规范：所有文件写入 C:\\AgentWorkspace（交付物放 deliverables\\日期-任务名\\，临时文件放 inbox\\），动手前先读 C:\\AgentWorkspace\\AGENTS.md；\n- 只输出计划本身，严格遵守格式，不要输出任何其他内容：\n\n###PLAN###\n1. [agent=Agent名称] 这一步要完成什么\n2. [agent=Agent名称] 这一步要完成什么\n${tail}${run.projectContext ? `\n\n${formatProjectContext(run.projectContext)}` : ''}` };
};

// Parse the lead's reply into relay assignments. The strict block is preferred;
// a numbered [agent=…] scan of the whole reply is the fallback so near-miss
// replies still work. Throws an actionable message into run.error otherwise.
function parsePlan(raw, catalog) {
  const source = raw || '';
  const block = /###\s*PLAN\s*###([\s\S]*?)###\s*END\s*###/i.exec(source);
  const lines = (block ? block[1] : source).split(/\r?\n/);
  const roster = new Map();
  for (const agent of catalog) {
    if (!agent.supported) continue;
    const clean = String(agent.name || '').replace(/（Magpie）$/u, '').trim();
    if (clean) roster.set(clean.toLowerCase(), agent.id);
    roster.set(String(agent.id).toLowerCase(), agent.id);
  }
  const matchName = (value) => {
    const key = value.trim().toLowerCase().replace(/^agent[=：:]?\s*/, '');
    if (!key) return undefined;
    if (roster.has(key)) return roster.get(key);
    const hits = [...roster.entries()].filter(([name]) => name.includes(key) || key.includes(name));
    return hits.length === 1 ? hits[0][1] : undefined;
  };
  const steps = [], unknown = new Set();
  for (const line of lines) {
    const trimmed = line.trim().replace(/^[-*•]\s*/, '');
    // Contracted form first: "1. [agent=名称] 说明". The fallback keeps loose
    // replies ("2) agent=Codex 执行验证") working with single-word names.
    const match = /^(\d+)\s*[.、)）]?\s*\[\s*agent\s*[=：:]\s*([^\]｜|]+?)\s*\]\s*[:：,，｜|-]?\s*(.*)$/.exec(trimmed)
      || /^(\d+)\s*[.、)）]?\s*agent\s*[=：:]\s*(\S+?)\s*[:：,，｜|-]\s*(.+)$/.exec(trimmed)
      || /^(\d+)\s*[.、)）]?\s*agent\s*[=：:]\s*([^:：,，｜|\s]+)\s+(?:[-–—]\s*)?(.+)$/.exec(trimmed);
    if (!match) continue;
    const instruction = String(match[3] || '').trim();
    const configId = matchName(match[2]);
    if (!configId) { unknown.add(match[2].trim()); continue; }
    if (!instruction) continue;
    steps.push({ configId, instruction: instruction.slice(0, 2000) });
  }
  if (unknown.size) throw new Error(`指挥安排了不可用的 Agent：${[...unknown].join('、')}；请重试筹划`);
  if (!steps.length) throw new Error('指挥 Agent 没有给出可执行的分工计划；请重试筹划或改用手动接力');
  if (steps.length < 2 || steps.length > 6) throw new Error(`指挥给出的步骤数为 ${steps.length}，需要在 2–6 步之间；请重试筹划`);
  if (new Set(steps.map((step) => step.configId)).size < 2) throw new Error('指挥只安排了一个 Agent；接力至少需要两个不同的 Agent，请重试筹划');
  return steps;
}

// The bridge owns one relay at a time; the engine still owns every input and history.
export class Collaboration {
  constructor({ dataDir, client, emit = () => {}, onPlan }) {
    this.file = path.join(dataDir, 'desktop-collaboration.json'); this.client = client; this.emit = emit; this.onPlan = onPlan;
    this.projectContext = new ProjectContext(dataDir);
    this.runs = []; this.queue = Promise.resolve(); this.revision = 0; this.generation = 0; this.planSent = new Map();
  }
  static parse(raw) {
      if (Buffer.byteLength(raw) > 2 * 1024 * 1024) throw new Error('协作记录超过读取上限，原文件已保留');
      const value = JSON.parse(raw);
      if (!keys(value, ['version', 'runs']) || value.version !== 1 || !Array.isArray(value.runs) || !value.runs.every(validRun)
        || new Set(value.runs.map((run) => run.id)).size !== value.runs.length || value.runs.filter((run) => run.state === 'running').length > 1) throw new Error('协作记录无效，原文件已保留');
      return value.runs;
  }
  async load() {
    if (!this.loaded) this.loaded = (async () => {
      let raw;
      try { raw = await readFile(this.file, 'utf8'); } catch (error) { if (error.code === 'ENOENT') return; throw error; }
      this.runs = Collaboration.parse(raw);
    })();
    return this.loaded;
  }
  get active() { return this.runs.some(executing); }
  snapshot(id) {
    const saved = id ? this.runs.find((row) => row.id === id) : this.runs.find(executing) || this.runs.at(-1);
    const run = saved && this.failure && saved.state === 'running' ? { ...saved, state: 'paused' } : saved;
    if (id && !run) throw new Error('找不到这个协作任务');
    return structuredClone({ runs: this.runs.slice(-50).reverse().map(({ id, sessionId, goal, state, index, steps }) => ({ id, sessionId, goal: goal.slice(0, 100), state: this.failure && state === 'running' ? 'paused' : state, index, total: steps.length })), run: run || null, ...(this.failure ? { error: this.failure } : {}) });
  }
  update(change) {
    const work = this.queue.then(async () => {
      await this.load();
      const next = structuredClone(this.runs);
      const changed = change(next);
      if (changed === false) return false;
      const raw = JSON.stringify({ version: 1, runs: next });
      if (Buffer.byteLength(raw) > 2 * 1024 * 1024) throw new Error('协作记录超过保存上限，原记录已保留');
      await mkdir(path.dirname(this.file), { recursive: true });
      await writeState(this.file, raw);
      this.runs = next; ++this.revision;
      try { this.emit(this.snapshot(typeof changed === 'string' ? changed : undefined)); } catch { /* A missed view event does not undo a confirmed write. */ }
      return true;
    });
    this.queue = work.catch(() => {}); return work;
  }
  async request(payload) {
    if (!keys(payload, ['action', 'id', 'goal', 'projectId', 'steps', 'expectedTurnIds', 'leadId', 'participants', 'models', 'taskContext', 'execution', 'notes']) || !['list', 'start', 'pause', 'resume', 'end', 'edit', 'results'].includes(payload.action)
      || (payload.id !== undefined && !uuid(payload.id))) throw new Error('无效的协作请求');
    const allowed = payload.action === 'start' ? (payload.leadId !== undefined ? ['action', 'id', 'goal', 'projectId', 'leadId', 'participants', 'models', 'taskContext', 'execution', 'notes'] : ['action', 'id', 'goal', 'projectId', 'steps', 'taskContext']) : payload.action === 'edit' ? ['action', 'id', 'steps', 'expectedTurnIds'] : ['action', 'id'];
    if (!keys(payload, allowed)) throw new Error('无效的协作参数');
    await this.load(); await this.queue;
    if (payload.action === 'list') return this.snapshot(payload.id);
    if (!payload.id) throw new Error('协作任务缺少标识');
    if (this.runs.find(run => run.id === payload.id)?.restorePending && !['results', 'pause', 'end'].includes(payload.action)) throw new Error('恢复任务尚待核对旧输入和项目路径，请先完成恢复审阅');
    const planning = payload.action === 'resume' && this.runs.find((run) => run.id === payload.id && run.state === 'planning');
    let replacePlanInput = false;
    if (planning?.error) {
      const history = await this.planningHistory(planning, await this.client());
      if (history.waiting) throw new Error('请在执行对话中处理分工回合的权限请求');
      // After a restart, reuse any accepted plan and keep its original input identity.
      replacePlanInput = planning.error !== interruptedPlan && history.user?.status !== 'delivery_unknown'
        && history.idle && (history.failed || history.complete);
    }
    if (payload.action === 'results') return this.results(payload.id);
    if (payload.action === 'edit') {
      if (!Array.isArray(payload.steps) || payload.steps.length < 2 || payload.steps.length > 6 || !payload.steps.every(validAssignment)
        || !Array.isArray(payload.expectedTurnIds) || payload.expectedTurnIds.length !== payload.steps.length || !payload.expectedTurnIds.every(uuid)
        || new Set(payload.steps.map((step) => step.configId)).size < 2) throw new Error('请保留 2–6 个步骤和至少两个不同 Agent');
      const wanted = payload.steps.map(assignment);
      const catalog = await (await this.client()).catalog();
      await this.update((runs) => {
        const run = runs.find((row) => row.id === payload.id);
        if (!run) throw new Error('找不到这个协作任务');
        if (isDeepStrictEqual(run.steps.map(assignment), wanted)) return false;
        if (run.state !== 'paused') throw new Error('请先暂停接力，再调整后续分工');
        if (!isDeepStrictEqual(run.steps.map((step) => step.turnId), payload.expectedTurnIds)) throw new Error('分工已变化，请重新读取任务后修改');
        if (run.steps.length !== wanted.length) throw new Error('调整时请保留步骤数量；需要增减时可复用为新任务');
        run.steps.forEach((step, index) => {
          if (isDeepStrictEqual(assignment(step), wanted[index])) return;
          if (index < run.index || step.phase !== 'queued') throw new Error('已提交的步骤不能改写，请只调整尚未提交的分工');
          if (!catalog.some((agent) => agent.id === wanted[index].configId && agent.supported)) throw new Error('请选择已接入且支持独立历史的 Agent');
          run.steps[index] = { ...wanted[index], turnId: randomUUID(), phase: 'queued' };
        });
        return run.id;
      });
      return this.snapshot(payload.id);
    }
    if (payload.action === 'start') {
      if (payload.taskContext !== undefined && !validTaskContext(payload.taskContext)) throw new Error('任务约定最多 2000 字符');
      const taskContext = payload.taskContext || '';
      if (payload.leadId !== undefined) {
        // Auto collaboration: the lead Agent plans the steps, the user does not
        // configure them. Validate the goal and the lead, then create a
        // planning run that advance() materializes into relay steps.
        if (!text(payload.goal, 8000) || payload.projectId !== undefined && !text(payload.projectId, 200)
          || !text(payload.leadId, 200)) throw new Error('请填写共同目标并选择指挥 Agent');
        const execution = payload.execution ?? 'relay';
        if (!['relay', 'parallel'].includes(execution)) throw new Error('无效的协作执行方式');
        if (execution === 'parallel' && (!payload.projectId || !Array.isArray(payload.participants))) throw new Error('自动并行需要选择 Git 项目和至少两位参与 Agent');
        if (payload.notes !== undefined && (execution !== 'parallel' || typeof payload.notes !== 'string' || payload.notes.length > 4000)) throw new Error('并行共享笔记最多 4000 字符');
        const existing = this.runs.find((run) => run.id === payload.id);
        if (existing) {
          if (existing.goal !== payload.goal || existing.projectId !== payload.projectId || existing.leadId !== payload.leadId
            || (existing.execution ?? 'relay') !== execution || (existing.taskContext || '') !== taskContext || (existing.notes || '') !== (payload.notes || '')
            || !isDeepStrictEqual(existing.participants, payload.participants) || !isDeepStrictEqual(existing.models || {}, payload.models ?? {})) throw new Error('此任务标识已用于不同内容，请重新创建');
          return this.snapshot(payload.id);
        }
        if (!this.enabled) throw new Error('请先启动引擎');
        const catalog = await (await this.client()).catalog();
        if (!catalog.some((agent) => agent.id === payload.leadId && agent.supported)) throw new Error('指挥 Agent 必须是已接入且支持独立历史的 Agent');
        const participants = payload.participants === undefined ? undefined : payload.participants;
        if (participants !== undefined && (!Array.isArray(participants) || participants.length < 2 || participants.length > 6
          || new Set(participants).size !== participants.length
          || !participants.every((id) => catalog.some((agent) => agent.id === id && agent.supported)))) throw new Error('参与 Agent 需要选择 2–6 个已接入且支持独立历史的 Agent');
        const models = payload.models === undefined ? undefined : payload.models;
        if (models !== undefined && (!models || typeof models !== 'object' || Array.isArray(models)
          || !Object.entries(models).every(([id, model]) => participants?.includes(id) || id === payload.leadId ? catalog.find((agent) => agent.id === id)?.models?.some((row) => row.id === model) : false))) throw new Error('模型偏好与所选 Agent 不匹配，请重新选择');
        const projectContext = payload.projectId ? await this.projectContext.get(payload.projectId) : undefined;
        await this.update((runs) => {
          if (!this.enabled) throw new Error('引擎已停止，未启动协作');
          if (runs.some((run) => ['running', 'planning'].includes(run.state))) throw new Error('已有协作正在进行，请先暂停或等待它结束');
          runs.push({ id: payload.id, sessionId: randomUUID(), goal: payload.goal, ...(payload.projectId ? { projectId: payload.projectId } : {}),
            leadId: payload.leadId, planTurnId: randomUUID(), steps: [], index: 0, state: 'planning', waiting: false, createdAt: Date.now(),
            execution, ...(payload.notes ? { notes: payload.notes } : {}),
            ...(participants ? { participants } : {}), ...(models && Object.keys(models).length ? { models } : {}), ...(projectContext?.revision ? { projectContext } : {}), ...(taskContext ? { taskContext } : {}) });
          return payload.id;
        });
      } else {
      if (!text(payload.goal, 8000) || payload.projectId !== undefined && !text(payload.projectId, 200)
        || !Array.isArray(payload.steps) || payload.steps.length < 2 || payload.steps.length > 6
        || !payload.steps.every(validAssignment)
        || new Set(payload.steps.map((step) => step.configId)).size < 2) throw new Error('请填写目标和 2–6 个步骤，并选择至少两个不同的 Agent');
      const existing = this.runs.find((run) => run.id === payload.id);
      if (existing) {
        const saved = existing.steps.map(assignment);
        if (existing.goal !== payload.goal || existing.projectId !== payload.projectId || (existing.taskContext || '') !== taskContext || !isDeepStrictEqual(saved, payload.steps.map(assignment))) throw new Error('此任务标识已用于不同内容，请重新创建');
        return this.snapshot(payload.id);
      }
      if (!this.enabled) throw new Error('请先启动引擎');
      const catalog = await (await this.client()).catalog();
      for (const step of payload.steps) if (!catalog.some((agent) => agent.id === step.configId && agent.supported)) throw new Error('协作只能使用已接入且支持独立历史的 Agent');
      const projectContext = payload.projectId ? await this.projectContext.get(payload.projectId) : undefined;
      await this.update((runs) => {
        if (!this.enabled) throw new Error('引擎已停止，未启动协作');
        if (runs.some((run) => ['running', 'planning'].includes(run.state))) throw new Error('已有协作正在进行，请先暂停或等待它结束');
        runs.push({ id: payload.id, sessionId: randomUUID(), goal: payload.goal, ...(payload.projectId ? { projectId: payload.projectId } : {}),
          steps: payload.steps.map((step) => ({ ...step, turnId: randomUUID(), phase: 'queued' })), index: 0, state: 'running', waiting: false, createdAt: Date.now(), ...(projectContext?.revision ? { projectContext } : {}), ...(taskContext ? { taskContext } : {}) });
        return payload.id;
      });
      }
    } else await this.update((runs) => {
      const run = runs.find((row) => row.id === payload.id);
      if (!run) throw new Error('找不到这个协作任务');
      if (['completed', 'ended'].includes(run.state)) throw new Error('这个协作已结束，请新建任务');
      if (payload.action === 'resume') {
        if (!this.enabled) throw new Error('请先启动引擎');
        if (runs.some((row) => row.id !== run.id && ['running', 'planning'].includes(row.state))) throw new Error('请先暂停另一个协作');
        if (planning) {
          if (run.state !== 'planning' || run.planTurnId !== planning.planTurnId || run.error !== planning.error || !run.error) return false;
          this.planSent.delete(run.id);
          if (replacePlanInput) run.planTurnId = randomUUID();
          run.waiting = false; delete run.error;
          return run.id;
        }
        if (run.state === 'planning') return false;
        const step = run.steps[run.index];
        if (step.phase === 'failed') { step.turnId = randomUUID(); step.phase = 'queued'; delete step.reviewedUserId; delete step.sentAt; delete step.doneAt; }
        run.state = 'running'; delete run.error;
      } else {
        if (run.state === 'planning' && payload.action === 'pause') throw new Error('筹划中的任务无需暂停；可等待计划生成，或直接结束');
        this.planSent.delete(run.id);
        run.state = payload.action === 'end' ? 'ended' : 'paused'; run.error = '接力已暂停，当前回合继续；可在执行对话中停止。';
      }
      return run.id;
    });
    this.wake(); return this.snapshot(payload.id);
  }
  async results(id) {
    const run = this.snapshot(id).run, saved = structuredClone(this.runs.find((row) => row.id === id)), generation = this.generation;
    if (run.steps.every((step) => step.phase === 'queued')) return { run, steps: run.steps.map((step) => ({ ...assignment(step), turnId: step.turnId, phase: step.phase, text: '', truncated: false, agentName: step.configId })) };
    const author = await this.client();
    const current = () => generation === this.generation && isDeepStrictEqual(saved, this.runs.find((row) => row.id === id));
    const cursors = new Set(); let cursor, size = 0, turns = [];
    do {
      if (!current()) throw new Error('协作进度已变化，请重新读取成果');
      const page = await author.read({ sessionId: run.sessionId, ...(cursor ? { cursor } : {}) });
      size += Buffer.byteLength(JSON.stringify(page.turns || []));
      if (size > 8 * 1024 * 1024) throw new Error('成果历史超过读取上限，请在执行对话中查看');
      turns = [...(page.turns || []), ...turns]; cursor = page.cursor;
      if (cursor && (cursors.has(cursor) || cursors.size >= 256)) throw new Error('成果历史分页未推进或过长，请在执行对话中查看');
      if (cursor) cursors.add(cursor);
    } while (cursor);
    if (!current()) throw new Error('协作进度已变化，请重新读取成果');
    turns = [...new Map(turns.map((turn) => [turn.id, turn])).values()];
    return { run, steps: run.steps.map((step) => {
      const replies = turns.filter((turn) => turn.role === 'assistant' && turn.userTurnId === step.turnId);
      if (replies.some((turn) => turn.agent?.configId && turn.agent.configId !== step.configId)) throw new Error('成果来源与分工不一致，请查看执行对话核对');
      const visible = replies.flatMap((turn) => (turn.items || []).filter((item) => item.type === 'text' && typeof item.text === 'string').map((item) => item.text)).join('\n\n');
      const truncated = visible.length > 16000;
      return { ...assignment(step), turnId: step.turnId, phase: step.phase, text: truncated ? visible.slice(0, 16000).replace(/[\uD800-\uDBFF]$/, '') : visible,
        truncated, agentName: replies.find((turn) => turn.agent?.name)?.agent.name || step.configId };
    }) };
  }
  async suspend(message) {
    await this.update((runs) => {
      let changed = false;
      for (const run of runs) {
        if (!executing(run)) continue;
        if (run.state === 'running') { run.state = 'paused'; run.error = message; }
        else run.error = interruptedPlan;
        changed = true;
      }
      return changed;
    });
  }
  async start() {
    this.enabled = true; delete this.failure; ++this.generation; this.planSent.clear();
    await this.suspend('引擎已重新启动，请核对执行对话后继续接力。');
    this.wake();
  }
  async stop() {
    this.enabled = false; ++this.generation; clearTimeout(this.timer); this.planSent.clear();
    await this.suspend('引擎已停止，请重新启动后继续接力。');
  }
  wake() {
    if (process.env.PARALLEL_PLAN_DEBUG) console.error('COLLAB-WAKE enabled:', this.enabled, 'active:', this.active, 'states:', this.runs.map((r) => r.state + (r.error ? '!ERR:' + r.error.slice(0, 80) : '')).join(','));
    // 不清已有 timer：频繁的轮询式唤醒会让筹划 tick 永远到不了 1500ms。
    // tick 自带 inflight 去重，重复唤醒是安全的。
    if (!this.enabled || !this.active) return;
    const generation = this.generation;
    this.timer = setTimeout(async () => {
      try { await this.tick(); }
      catch {
        this.failure = '协作进度暂时无法保存，接力已停止；请检查磁盘后重启引擎。'; this.enabled = false;
        try { this.emit(this.snapshot()); } catch { /* The saved state remains available on the next explicit read. */ }
      }
      if (generation === this.generation) this.wake();
    }, 1500);
  }
  async tick() {
    if (process.env.PARALLEL_PLAN_DEBUG) console.error('COLLAB-TICK entered');
    if (this.inflight) return this.inflight;
    this.inflight = this.advance().finally(() => { this.inflight = undefined; }); return this.inflight;
  }
  async advance() {
    await this.load(); await this.queue;
    const run = structuredClone(this.runs.find(executing));
    if (!this.enabled || !run) return;
    const generation = this.generation, revision = this.revision, step = run.steps[run.index];
    const current = () => this.enabled && generation === this.generation && revision === this.revision;
    try {
      if (run.state === 'planning') return await this.advancePlanning(run, current);
      const author = await this.client();
      if (!current()) return;
      if (['queued', 'dispatching'].includes(step.phase)) {
        const prepared = await this.update((runs) => { if (!current()) return false; runs.find((row) => row.id === run.id).steps[run.index].phase = 'dispatching'; return run.id; });
        if (!prepared) return;
        if (!this.enabled || generation !== this.generation || this.runs.find((row) => row.id === run.id)?.state !== 'running') return;
        await author.send(inputFor(run, step));
        await this.update((runs) => { if (!this.enabled || generation !== this.generation) return false; const live = runs.find((row) => row.id === run.id); if (live.index !== run.index || live.state === 'ended') return false; live.steps[run.index].phase = 'running'; live.steps[run.index].sentAt = stamp(); return run.id; });
        return;
      }
      let page = await author.read({ sessionId: run.sessionId }), turns = page.turns || [];
      const meta = page.meta, cursors = new Set(); let size = Buffer.byteLength(JSON.stringify(turns));
      while (!turns.some((turn) => turn.id === step.turnId) && page.cursor) {
        if (!current()) return;
        if (cursors.has(page.cursor) || size > 8 * 1024 * 1024) throw new Error('协作历史过长或分页未推进，请打开对话核对');
        cursors.add(page.cursor); page = await author.read({ sessionId: run.sessionId, cursor: page.cursor });
        size += Buffer.byteLength(JSON.stringify(page.turns || [])); turns = [...(page.turns || []), ...turns];
      }
      if (!current()) return;
      const user = turns.find((turn) => turn.id === step.turnId && turn.role === 'user');
      if (!user) throw new Error('尚未读到协作输入，已暂停；请核对执行对话后继续');
      const latestUser = turns.findLast((turn) => turn.role === 'user');
      if (latestUser.id !== step.turnId && latestUser.id !== step.reviewedUserId) {
        await this.update((runs) => { if (!current()) return false; const live = runs.find((row) => row.id === run.id); live.state = 'paused'; live.steps[run.index].reviewedUserId = latestUser.id; live.error = '协作对话出现额外输入，已暂停；请核对后再继续。'; return run.id; }); return;
      }
      const following = turns.slice(turns.indexOf(user) + 1), nextUser = following.findIndex((turn) => turn.role === 'user');
      const segment = nextUser < 0 ? following : following.slice(0, nextUser);
      const failed = ['failed', 'canceled'].includes(user.status) || segment.some((turn) => turn.items?.some((item) => item.type === 'system_notice' && item.name === 'chat_failed'));
      const assistants = segment.filter((turn) => turn.role === 'assistant' && turn.userTurnId === step.turnId);
      const waiting = assistants.some((turn) => turn.items?.some((item) => item.permissionRequest && !item.permissionRequest.outcome));
      const complete = !waiting && assistants.length > 0 && assistants.every((turn) => turn.finished || turn.endedAt) && meta?.status?.type === 'idle'
        && meta?.latestGoal?.status !== 'active';
      if (failed || complete || waiting !== run.waiting) await this.update((runs) => {
        if (!current()) return false;
        const live = runs.find((row) => row.id === run.id); live.waiting = waiting;
        if (failed) { live.steps[run.index].phase = 'failed'; live.steps[run.index].doneAt = stamp(); live.state = 'paused'; live.waiting = false; live.error = '当前步骤失败或被停止，后续步骤未执行；核对结果后可重试此步。'; }
        else if (complete) { live.steps[run.index].phase = 'completed'; live.steps[run.index].doneAt = stamp(); ++live.index; live.waiting = false; if (live.index === live.steps.length) live.state = 'completed'; }
        return run.id;
      });
    } catch (error) {
      await this.update((runs) => { if (!this.enabled || generation !== this.generation) return false; const live = runs.find((row) => row.id === run.id); if (!live || live.index !== run.index || !['running', 'planning'].includes(live.state)) return false; if (live.state === 'planning') { live.waiting = false; live.error = String(error.message || error).slice(0, 500); return run.id; } live.state = 'paused'; live.error = String(error.message || error).slice(0, 500); return run.id; });
    }
  }

  // Planning phase (auto collaboration): dispatch the lead's plan prompt once,
  // watch the turn to completion, then parse the reply into relay steps and
  // switch the run to the ordinary running state. Failures keep the run in
  // planning with an error so it can be retried (resume) or ended.
  async planningHistory(run, author) {
    let page = null;
    try { page = await author.read({ sessionId: run.sessionId }); }
    catch (error) {
      if (error.message !== '会话不属于当前本地工作空间') throw error;
    }
    let turns = page?.turns || [];
    let user = turns.find((turn) => turn.id === run.planTurnId && turn.role === 'user');
    const cursors = new Set(); let size = Buffer.byteLength(JSON.stringify(turns));
    while (!user && page?.cursor) {
      if (cursors.has(page.cursor) || size > 8 * 1024 * 1024) throw new Error('筹划历史过长或分页未推进，请打开对话核对');
      cursors.add(page.cursor); page = await author.read({ sessionId: run.sessionId, cursor: page.cursor });
      size += Buffer.byteLength(JSON.stringify(page.turns || [])); turns = [...(page.turns || []), ...turns];
      user = turns.find((turn) => turn.id === run.planTurnId && turn.role === 'user');
    }
    if (!user) return { user };
    const following = turns.slice(turns.indexOf(user) + 1), nextUser = following.findIndex((turn) => turn.role === 'user');
    const segment = nextUser < 0 ? following : following.slice(0, nextUser);
    const failed = ['failed', 'canceled'].includes(user.status) || segment.some((turn) => turn.items?.some((item) => item.type === 'system_notice' && item.name === 'chat_failed'));
    const assistants = segment.filter((turn) => turn.role === 'assistant' && turn.userTurnId === run.planTurnId);
    const waiting = assistants.some((turn) => (turn.items || []).some((item) => item.permissionRequest && !item.permissionRequest.outcome));
    const idle = page?.meta?.status?.type === 'idle';
    const complete = !waiting && user.status === 'handled' && assistants.length > 0
      && assistants.every((turn) => turn.finished || turn.endedAt) && idle && page?.meta?.latestGoal?.status !== 'active';
    return { user, failed, waiting, idle, complete, assistants };
  }

  async advancePlanning(run, current) {
    const author = await this.client();
    if (!current()) return;
    let history;
    try { history = await this.planningHistory(run, author); }
    catch (failure) { await this.update((runs) => { if (!current()) return false; const live = runs.find((row) => row.id === run.id); if (!live || live.state !== 'planning') return false; live.error = '筹划读取失败：' + String(failure.message || failure).slice(0, 400); return run.id; }); return; }
    const { user, failed, waiting, complete, assistants } = history;
    if (!current()) return;
    if (!user) {
      if (this.planSent.get(run.id) === run.planTurnId) return;
      const catalog = await author.catalog();
      if (!current()) return;
      this.planSent.set(run.id, run.planTurnId);
      await author.send(planInput(run, catalog));
      return;
    }
    const deliveryUnknown = user.status === 'delivery_unknown';
    if (failed || deliveryUnknown || waiting !== run.waiting) await this.update((runs) => {
      if (!current()) return false;
      const live = runs.find((row) => row.id === run.id); if (!live || live.state !== 'planning') return false;
      live.waiting = failed || deliveryUnknown ? false : waiting;
      if (failed) live.error = '指挥 Agent 未能完成筹划；可重试筹划或结束任务。';
      if (deliveryUnknown) live.error = '筹划输入的回执未知；请在执行对话核对原回合，或结束任务。';
      return run.id;
    });
    if (failed || deliveryUnknown || waiting || !complete) return;
    const reply = assistants.flatMap((turn) => (turn.items || []).filter((item) => item.type === 'text' && typeof item.text === 'string').map((item) => item.text)).join('\n');
    const catalog = await (await this.client()).catalog();
    if (!current()) return;
    const pool = run.participants?.length ? catalog.filter((agent) => run.participants.includes(agent.id)) : catalog;
    // Parallel mode: the plan carries a trailing [reviewer=名称] line naming the
    // merge/verify Agent; it is handed to the parallel engine instead of the
    // sequential relay.
    const reviewerMatch = run.execution === 'parallel' ? /^\s*\[\s*reviewer\s*[=：:]\s*([^\]｜|]+?)\s*\]\s*$/m.exec(reply) : null;
    const branchReply = reviewerMatch ? reply.replace(reviewerMatch[0], '') : reply;
    let steps;
    try { steps = parsePlan(branchReply, pool); }
    catch (failure) {
      await this.update((runs) => { if (!current()) return false; const live = runs.find((row) => row.id === run.id); if (!live || live.state !== 'planning') return false; live.waiting = false; live.error = String(failure.message || failure).slice(0, 500); return run.id; });
      return;
    }
    if (run.execution === 'parallel') {
      const roster = new Map();
      for (const agent of pool) {
        if (!agent.supported) continue;
        const clean = String(agent.name || '').replace(/（Magpie）$/u, '').trim();
        if (clean) roster.set(clean.toLowerCase(), agent.id);
        roster.set(String(agent.id).toLowerCase(), agent.id);
      }
      const reviewer = reviewerMatch && roster.get(reviewerMatch[1].trim().toLowerCase());
      if (!reviewer) throw new Error('筹划未指定可用的汇总审阅 Agent，请重试筹划。');
      if (!this.onPlan) throw new Error('并行执行通道未接入');
      await this.onPlan({ ...run, steps, reviewer }, current);
      await this.update((runs) => {
        if (!current()) return false;
        const live = runs.find((row) => row.id === run.id);
        live.waiting = false;
        live.state = 'ended';
        live.handedOff = true;
        delete live.error;
        return run.id;
      });
      this.planSent.delete(run.id);
      return;
    }
    await this.update((runs) => {
      if (!current()) return false;
      const live = runs.find((row) => row.id === run.id); if (!live || live.state !== 'planning') return false;
      live.steps = steps.map((step) => ({ ...step, turnId: randomUUID(), phase: 'queued', ...(live.models?.[step.configId] ? { model: live.models[step.configId] } : {}) }));
      live.plannedAt = stamp();
      live.index = 0; live.state = 'running'; live.waiting = false; delete live.error;
      this.planSent.delete(run.id);
      return run.id;
    });
  }
}
