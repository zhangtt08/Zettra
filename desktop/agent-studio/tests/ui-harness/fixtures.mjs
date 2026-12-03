// Drives the real desktop page against a stubbed invoke surface so the chat
// wiring can be checked without a GUI. The bridge protocol itself is covered by
// chat-integration.mjs; this file only proves the UI reacts correctly.
export const stub = String.raw`


(() => {
  const now = () => new Date().toISOString();
  const calls = [];
  const connectedAgents = [];
  const saveAgent = (payload, preset) => {
    const id = preset ? 'cfg-' + preset : 'cfg-extension-' + payload.agentType;
    const name = preset ? ({ zcode: 'ZCode', qoder: 'Qoder CN', deepseek: 'DeepSeek Harness', codex: 'Codex' })[preset] : payload.name;
    if (!connectedAgents.some((row) => row.id === id)) connectedAgents.push({ id, name, cliType: payload.cliType || 'custom', agentType: preset === 'qoder' ? 'qoder-cn' : preset || payload.agentType, supported: true, models: [] });
    return { id, name, reused: false };
  };
  const dshModels = [{"id":"auto/deepseek-v4.1-flash","name":"DeepSeek V4.1 Flash"},{"id":"auto/MiniMax-M3.1-Flash","name":"MiniMax-M3.1-Flash"},{"id":"modelscope/deepseek-ai/DeepSeek-V4.1-Flash-1017","name":"DeepSeek V4.1 Flash 1017"},{"id":"workbuddy/deepseek-v4.1-flash","name":"DeepSeek-V4.1-Flash"},{"id":"workbuddy/minimax-m3.1-flash","name":"MiniMax-M3.1-Flash"},{"id":"trae-cn/deepseek-v4.1-flash-max","name":"DeepSeek-V4.1-Flash (Max)"},{"id":"trae-cn/minimax-m3.1-flash-max","name":"MiniMax-M3.1-Flash (Max)"},{"id":"codearts/deepseek-v4.1-flash-1017","name":"DeepSeek-V4.1-Flash-1017"},{"id":"raccoon/sn-deepseek-v4-1-flash-1017","name":"DeepSeek-V4.1-Flash-1017"},{"id":"minimax-code/MiniMax-M3.1-Flash","name":"M3.1-Flash"}];
  const dshEfforts = Object.fromEntries(dshModels.map((m) => [m.id, ["off", "low", "high", "max"]]));
  window.__calls = calls;
  const failedSession = { id: "sess-2", title: "失败的会话", configId: "cfg-1", projectId: "p-1", status: { type: "idle" }, createdAt: now() };
  const session = { id: "sess-1", title: "昨天的会话", configId: "cfg-1", projectId: "p-1", status: { type: "idle" }, createdAt: now() };
  const archiveFlags = new Map();
  let branchTarget;
  let pendingFork;
  const forkSegment = 'synthetic-fork-segment';
  let pendingMove, activeMovedSegment;
  const historyTurn = { id: "turn-old", role: "user", status: "handled", finished: true, items: [{ type: "text", text: "上次的问题" }] };
  const historicalProject = { projectId: 'p-1', revision: 1, fields: { goal: 'HISTORICAL_CHAT_CONTEXT <img src=x onerror=alert(1)>', constraints: '', decisions: 'PAST_DECISION', progress: '', issues: '', files: '' } };
  historyTurn.desktopProjectContext = { projectId: 'p-1', revision: 1 };
  historyTurn.inputConfig = { prompt: '<agent-studio-project-reference-v1>\n' + JSON.stringify(historicalProject) + '\n</agent-studio-project-reference-v1>\n' + historyTurn.items[0].text };
  const historyReply = { id: "assistant-old", role: "assistant", agent: { name: "Codex", configId: "cfg-1" }, modelInfo: { name: "GPT-6.1 Sol" }, finished: true, endedAt: Date.now(), userTurnId: "turn-old", items: [{ type: "text", text: "这是上次的回复" }] };
  historyReply.items.push(
    { type: "tool_call", toolCallId: "history-read", status: "completed", title: "读取 C:/Synthetic/" + "deep-path-".repeat(28) + "reference.md" },
    { type: "tool_call", toolCallId: "history-check", status: "failed", title: "核对 <img src=x onerror=alert(1)>" }
  );
  let phase = "old";
  let sentTurnId = "";
  let engineState = "stopped";
  const pendingPermission = () => window.__permissionOverride || ({
    type: "tool_call", toolCallId: "tool-1", title: "Read file 'project-marker.txt'", status: "pending", kind: "read",
    permissionRequest: { requestId: "req-1", _meta: { lodyPermissionScope: {
      version: 1, requestId: "req-1", kind: "read", toolName: "read_file",
      locations: [{ path: "C:/synthetic/project-marker.txt" }],
    } },
      options: [{ optionId: "allow_once", kind: "allow_once", name: "Yes, proceed" }, { optionId: "deny", kind: "reject_once", name: "No" }] },
  });
  const schedules = new Map();
  const desktopPreferences = { background: true, reminders: true, theme: "dark" };
  const eventHandlers = new Map();
  window.__emitDesktop = (name, payload) => { for (const handler of eventHandlers.get(name) || []) handler({ payload }); };
  let noticeRows = [{ id: 'notice-1', title: '合成任务完成', kind: 'completed', sessionId: 'sess-1', at: 1792900000000, read: false }];
  const respond = {
    schedules: (payload) => {
      if (payload.action === "list") return { supported: true, schedules: [...schedules.values()].map((row) => ({ ...row.schedule.definition, nextAt: Date.now()+3600000, lastSessionId: row.runtimes[0]?.lastDispatch?.sessionId })) };
      if (["create", "edit"].includes(payload.action)) {
        if (window.__failScheduleSave) throw new Error("synthetic schedule save failure");
        const existing = schedules.get(payload.scheduleId);
        schedules.set(payload.scheduleId, { schedule: { definition: { scheduleId: payload.scheduleId, title: payload.title, enabled: existing?.schedule.definition.enabled ?? true, agent: { agentConfigId: payload.configId, modelId: payload.model }, project: payload.projectId ? { localProjectId: payload.projectId } : undefined, historyBackend: "roost", trigger: { kind: "cron" }, misfirePolicy: { kind: payload.missed }, machineId: "machine" }, prompt: payload.prompt }, recurrence: payload.rule, next: [Date.now()+3600000], runtimes: existing?.runtimes || [] });
        return { ok: true, scheduleId: payload.scheduleId };
      }
      const row = schedules.get(payload.scheduleId); if (!row) throw new Error("Schedule not found");
      if (payload.action === "show") return structuredClone(row);
      if (payload.action === "pause" || payload.action === "resume") row.schedule.definition.enabled = payload.action === "resume";
      if (payload.action === "run") row.runtimes = [{ machineId: "machine", lastDispatch: { sessionId: "sess-1", dispatchedAt: Date.now() } }];
      if (payload.action === "delete") schedules.delete(payload.scheduleId);
      return { ok: true, scheduleId: payload.scheduleId };
    },
    start: () => { if (window.__failStart) { engineState = "failed"; throw new Error("connect ECONNREFUSED lody-oss-probe-synthetic"); } if (window.__holdStart) return new Promise((resolve) => { window.__releaseStart = () => { window.__holdStart = false; engineState = "ready"; resolve(respond.status()); }; }); engineState = "ready"; return respond.status(); },
    stop: () => { engineState = "stopped"; return respond.status(); },
    idleStop: () => {
      const finish = () => { if (window.__holdNotices && window.__releaseNotices) return { ...respond.status(), idleBlocked: '有操作正在处理，保留引擎' }; if (window.__blockIdle) return { ...respond.status(), idleBlocked: '合成持续目标尚未结束' }; engineState = 'stopped'; return { ...respond.status(), recycled: true }; };
      if (window.__holdIdle) return new Promise((resolve) => { window.__releaseIdle = () => resolve(finish()); });
      return finish();
    },
    status: () => ({ state: engineState, chatReady: engineState === "ready", version: "0.104.0", pid: 1234, resources: { freeMemoryGB: 4 } }),
    projects: () => [{ id: "p-1", name: "项目甲", path: "C:/tmp/p-1" }, ...(window.__moveUi ? [{ id: "p-2", name: "项目乙", path: "C:/tmp/p-2" }] : [])],
    chatCatalog: () => [{ id: "cfg-1", name: "Codex", agentType: "codex", supported: true, models: [] }, { id: "cfg-2", name: "Qoder CN", agentType: "qoder-cn", cliType: "custom", supported: true, models: [] }, { id: "cfg-3", name: "ACP 扩展", agentType: "custom-acp", cliType: "custom", supported: false, models: [] }, { id: "cfg-magpie-codex", name: "Codex", agentType: "codex", supported: false, viaMagpie: true, models: [] }, ...(window.__nativeDuplicate ? [{ id: "cfg-native-dsh", name: "DeepSeek Harness", agentType: "deepseek", supported: true, models: window.__equalDshModels ? dshModels : [{ id: "native-only", name: "Native only" }], fetchedAt: Date.now() }] : []), ...(window.__magpieSynced ? [{ id: "cfg-magpie-dsh", name: "DeepSeek Harness（Magpie）", agentType: "deepseek", supported: true, viaMagpie: true, models: window.__magpieEmpty ? [] : dshModels, fetchedAt: window.__magpieEmpty ? undefined : Date.now(), controls: { options: [], reasoningEfforts: dshEfforts, declared: {} } }] : [])],
    chatConnectAgent: (payload) => {
      if (window.__failConnect) throw new Error("connection timeout fixture");
      if (window.__holdConnect) return new Promise((resolve) => { window.__releaseConnect = () => { window.__holdConnect = false; resolve(saveAgent(payload, payload.preset)); }; });
      return saveAgent(payload, payload.preset);
    },
    chatAddAgent: (payload) => saveAgent(payload),
    chatAgentDirectory: () => {
      const rows = [
      { id: 'gemini', name: 'Gemini CLI', cliType: 'registry', version: '1.0.0', supported: true },
      { id: 'claude', name: 'Claude Code', cliType: 'builtin', version: '', supported: true },
      { id: 'unix-only', name: 'Unix Only', cliType: 'registry', version: '1.0.0', supported: false, unavailableReason: '此版本没有当前系统的程序包' },
      ];
      if (window.__holdDirectory) return new Promise((resolve) => { window.__releaseDirectory = () => resolve([...rows, { id:'retired-agent', name:'Retired Agent', cliType:'registry', supported:false }]); });
      return rows;
    },
    chatMagpie: () => { window.__magpieSynced = true; return { providers: [{ id: "cfg-magpie-dsh", name: "DeepSeek Harness" }] }; },
    chatRefresh: (payload) => {
      if (payload.configId === window.__authConfigId) return { models: [], modes: [], authRequired: true };
      if (payload.configId === window.__failProbeConfigId) throw new Error('fixture probe failure');
      if (payload.configId === 'cfg-extension-gemini') return { models: [], modes: [], controls: { options: [], reasoningEfforts: {}, declared: {} } };
      if (payload.configId === "cfg-magpie-dsh") {
        if (window.__magpieEmpty) throw new Error('Magpie returned an invalid or empty model catalog (data: too_small)');
        return { models: dshModels, modes: [], controls: { options: [], reasoningEfforts: dshEfforts, declared: {} } };
      }
      if (payload.configId === "cfg-native-dsh") return {
        models: window.__equalDshModels ? dshModels : [{ id: "native-only", name: "Native only" }],
        modes: [{ id: "native-confirm", name: "本机确认" }], controls: { options: [], reasoningEfforts: dshEfforts, declared: {} },
      };
      const value = ({ authRequired: false, models: [{ id: "gpt-6.1-sol", name: "GPT-6.1 Sol" }, { id: "gpt-6.1-mini", name: "GPT-6.1 Mini" }], modes: [{ id: "default", name: "请求确认" }, { id: "acceptEdits", name: "允许编辑" }], controls: { options: [{ id: "reasoning_effort", name: "Reasoning effort", category: "thought_level", type: "select", currentValue: "medium", options: [{ value: "low" }, { value: "medium" }, { value: "high" }] }, { id: "fast-mode", name: "Fast mode", type: "boolean", currentValue: false, options: [] }, { id: "plan_mode", name: "Plan mode", category: "mode", type: "boolean", currentValue: false, options: [] }], reasoningEfforts: { "gpt-6.1-sol": ["low", "high"], "gpt-6.1-mini": ["medium"] }, declared: {} } });
      value.controls.options.push({ id: 'model', category: 'model', currentValue: payload.configId === 'cfg-2' ? 'gpt-6.1-mini' : 'gpt-6.1-sol', options: [] });
      if (payload.configId === 'cfg-1' && window.__nextNativeCatalog) {
        value.models = [{ id: 'provider/build-next', name: 'Build Next (Preview)' }, { id: 'plain', name: 'Plain' }];
        value.modes = [{ id: 'ask-once', name: '逐次确认' }];
        value.controls.options.at(-1).currentValue = 'provider/build-next';
        value.controls.reasoningEfforts = { 'provider/build-next': ['focused'], plain: [] };
      }
      if (window.__slowConfig === payload.configId) return new Promise((resolve) => { window.__resolveProbe = () => { window.__probeResolved = true; resolve(value); }; });
      return value;
    },
    chatCommands: (payload) => {
      const result = { ...(window.__savedCapabilities?.[payload.configId]?.controls || { options: [] }), commands: payload.configId === 'cfg-1' ? [{ name: 'goal', description: 'Persistent goal' }, { name: 'review', description: 'Review changes' }] : [{ name: 'help', description: 'Help' }], goalActions: payload.configId === 'cfg-1' ? ['set', 'pause', 'resume', 'clear'] : [] };
      if (window.__holdCommandCatalog) return new Promise(resolve => { window.__releaseCommandCatalog = () => resolve(result); });
      return result;
    },
    chatGoal: (payload) => {
      if (window.__failGoal) throw new Error('synthetic goal failure');
      if (payload.action === 'clear') window.__currentGoal = { ...(window.__currentGoal || {}), status: 'cleared' };
      else window.__currentGoal = { type: 'goal', threadId: 'goal-thread', objective: payload.objective || window.__currentGoal?.objective || '合成目标', status: payload.action === 'pause' ? 'paused' : 'active' };
      return { accepted: true, disposition: ['set', 'resume'].includes(payload.action) ? 'queued' : 'applied', sessionId: payload.sessionId, action: payload.action };
    },
    taskNotices: (payload) => {
      const snapshot = () => ({ notices:noticeRows, unread:noticeRows.filter((row)=>!row.read).length });
      if (payload.action==='list' && window.__holdNotices) return new Promise((resolve)=>{ window.__releaseNotices=()=>resolve({ notices:[{...noticeRows[0],id:'retired-notice',title:'Retired notice',read:false}], unread:1 }); });
      const read = () => { noticeRows=noticeRows.map((row)=>!payload.id||payload.id===row.id?{...row,read:true}:row);return snapshot(); };
      if (payload.action==='read' && window.__holdNoticeAck) return new Promise((resolve)=>{ window.__releaseNoticeAck=()=>resolve(read()); });
      return payload.action==='read'?read():snapshot();
    },
    collaboration: (payload) => {
      const snapshot = () => ({ runs: window.__relayRun ? [{ ...window.__relayRun, total: window.__relayRun.steps.length }] : [], run: window.__relayRun || null });
      if (payload.action === 'results') {
        if (window.__failRelayResults) throw new Error('synthetic result read failure');
        const value = { run: structuredClone(window.__relayRun), steps: window.__relayRun.steps.map((step, index) => ({ ...step, agentName: index ? 'Qoder CN' : 'Codex', text: step.phase === 'queued' ? '' : index ? '合成后续结果' : '## 合成成果\n\n**已验证**\n\n~~~js\nconst safe = 1;\n~~~\n\n[文档](https://example.com/fixture)\n\n![远程图](https://invalid.example/track)<script>window.__relayXss=true</script>', truncated: step.phase !== 'queued' && !index })) };
        if (window.__holdRelayResults) return new Promise((resolve) => { window.__releaseRelayResults = () => resolve(value); });
        return value;
      }
      if (payload.action === 'edit') {
        if (!Array.isArray(payload.expectedTurnIds) || JSON.stringify(payload.expectedTurnIds) !== JSON.stringify(window.__relayRun.steps.map((step) => step.turnId))) throw new Error('synthetic stale assignment identity');
        if (window.__failRelayEdit) throw new Error('synthetic queued edit failure');
        window.__relayRun.steps = payload.steps.map((step, index) => ({ ...window.__relayRun.steps[index], ...step, turnId: step.instruction === window.__relayRun.steps[index].instruction && step.configId === window.__relayRun.steps[index].configId && step.model === window.__relayRun.steps[index].model ? window.__relayRun.steps[index].turnId : crypto.randomUUID() }));
        return structuredClone(snapshot());
      }
      if (payload.action === 'list' && window.__holdRelayList) return new Promise((resolve) => { window.__releaseRelayList = () => resolve(snapshot()); });
      if (payload.action === 'start') {
        if (window.__failRelayStart) throw new Error('synthetic relay save failure');
        window.__relayRun = { ...payload, sessionId: 'sess-1', index: 0, state: 'running', waiting: false, ...(payload.leadId ? { plannedAt: new Date().toISOString() } : {}), steps: (payload.steps || []).map((step) => ({ ...step, turnId: crypto.randomUUID(), phase: 'queued' })) };
        if (window.__holdRelayStart) return new Promise((resolve) => { window.__releaseRelayStart = () => resolve(structuredClone(snapshot())); });
      } else if (window.__relayRun && payload.action !== 'list') window.__relayRun.state = { pause: 'paused', resume: 'running', end: 'ended' }[payload.action];
      return structuredClone(snapshot());
    },
    projectReview: (payload) => {
      if (payload.action === 'changes') return { git: true, files: [{ file: 'src/synthetic.js', state: ' M' }, { file: 'new-note.txt', state: '??' }] };
      if (payload.action === 'list') return { files: [{ name: '<img src=x onerror=alert(1)>.js', file: 'src/synthetic.js', directory: false }, { name: 'binary.bin', file: 'binary.bin', directory: false }] };
      if (payload.action === 'diff') {
        const diff = { text: '--- before\n+++ after\n@@ -1 +1 @@\n-old line\n+synthetic change', truncated: false };
        return window.__holdProjectDiff ? new Promise((resolve) => { window.__releaseProjectDiff = () => resolve(diff); }) : diff;
      }
      return payload.file === 'binary.bin' ? { binary: true, reason: '二进制文件，仅显示信息', size: 4 } : { text: '<script>window.__fileXss=true</script>\nsynthetic file content', size: 64 };
    },
    parallel: (payload) => {
      const snapshot = () => ({ runs: window.__parallelRun ? [structuredClone(window.__parallelRun)] : [], run: structuredClone(window.__parallelRun || null) });
      if (payload.action === 'mergeRecoveryPlan') return { id:payload.id, turnId:payload.expectedTurnId, expectedDigest:'c'.repeat(64), plan:{ kind:'integration', prefix:1,total:2,canContinue:!window.__unknownMerge,currentTree:'<img src=x onerror=alert(1)>',indexTree:'a'.repeat(40),unmerged:window.__unknownMerge?['conflict.txt']:[],proofs:[{source:'pinned',file:'worker-1.patch'}] } };
      if (payload.action === 'recoverMerge') { if(window.__failMergeRecovery)throw new Error('synthetic stale integration preview');window.__parallelRun.state='paused';window.__parallelRun.resumeState='reviewing';return snapshot(); }
      if (payload.action === 'recoveryPlan') return { id: payload.id, index: payload.index, turnId: payload.expectedTurnId, expectedDigest: 'e'.repeat(64), plan: { kind: 'seal', source: 'pinned', currentTree: '<img src=x onerror=alert(1)>', targetTree: 'f'.repeat(40) } };
      if (payload.action === 'recover') { if (window.__failRecovery) throw new Error('synthetic stale recovery preview'); window.__parallelRun.steps[payload.index].phase = 'completed'; return snapshot(); }
      if (payload.action === 'projectContext') return structuredClone(window.__projectContext || { projectId: payload.projectId, revision: 0, fields: { goal: '', constraints: '', decisions: '', progress: '', issues: '', files: '' } });
      if (payload.action === 'saveProjectContext') {
        if (window.__failProjectContextSave) throw new Error('synthetic project context save failure');
        if ((window.__projectContext?.revision || 0) !== payload.expectedRevision) throw new Error('synthetic stale project context');
        window.__projectContext = { projectId: payload.projectId, revision: payload.expectedRevision + 1, fields: structuredClone(payload.context) }; return structuredClone(window.__projectContext);
      }
      if (payload.action === 'start') {
        if (window.__failParallelStart) throw new Error('synthetic parallel save failure');
        window.__parallelRun = { ...payload, autoReviewsUsed: 0, state: 'running', base: 'a'.repeat(40), dirty: true, steps: payload.steps.map((step) => ({ ...step, phase: 'running', inputDigest: 'b'.repeat(64), notesRevision: 0, sessionId: crypto.randomUUID(), turnId: crypto.randomUUID() })), reviewer: { ...payload.reviewer, phase: 'queued', sessionId: crypto.randomUUID(), turnId: crypto.randomUUID() }, lanes: [{ projectId: 'lane-1', path: 'C:/synthetic/worker-1' }, { projectId: 'lane-2', path: 'C:/synthetic/worker-2' }], review: { projectId: 'review', path: 'C:/synthetic/review' } };
      } else if (payload.action === 'results') return { run: structuredClone(window.__parallelRun), steps: [...window.__parallelRun.steps, window.__parallelRun.reviewer].map((step) => ({ ...step, text: '**合成并行成果**<script>window.__parallelXss=true</script>', truncated: false })) };
      else if (payload.action === 'notes') {
        if (window.__failNotes) throw new Error('synthetic notes save failure');
        if ((window.__parallelRun.context?.revision || 0) !== payload.expectedRevision) throw new Error('synthetic stale notes revision');
        window.__parallelRun.context = { revision: payload.expectedRevision + 1, text: payload.notes }; delete window.__parallelRun.acceptance;
      }
      else if (payload.action === 'input') {
        const steps = [...window.__parallelRun.steps, window.__parallelRun.reviewer, ...(window.__parallelRun.reviewHistory || []), ...window.__parallelRun.steps.flatMap((step) => step.attempts || [])];
        const step = steps.find((entry) => entry.turnId === payload.turnId);
        return { id: payload.id, turnId: payload.turnId, configId: step.configId, notes: { revision: step.notesRevision || 0, text: 'ORIGINAL_FROZEN_NOTES' }, input: { turnId: payload.turnId, sessionId: step.sessionId, configId: step.configId, text: 'FROZEN_DESKTOP_INPUT <script>window.__contextXss=true</script>' } };
      }
      else if (payload.action === 'retry') {
        if (window.__failBranchRetry) throw new Error('synthetic branch retry failure');
        const step = window.__parallelRun.steps[payload.index], { attempts = [], ...previous } = step;
        window.__parallelRun.steps[payload.index] = { ...step, turnId: payload.turnId, instruction: payload.instruction, phase: 'queued', attempts: [...attempts, previous] };
        window.__parallelRun.state = 'running';
      }
      else if (payload.action === 'review') return { run: structuredClone(window.__parallelRun), review: { tree: window.__parallelTree || 'b'.repeat(40), base: 'a'.repeat(40), unmerged: window.__parallelUnmerged ? ['src/synthetic.js'] : [], files: [{ file: 'src/synthetic.js', add: 3, del: 1, binary: false }], truncated: false } };
      else if (payload.action === 'accept') {
        if (window.__failAcceptance) throw new Error('synthetic acceptance save failure');
        if (payload.expectedTurnId !== window.__parallelRun.reviewer.turnId || payload.tree !== (window.__parallelTree || 'b'.repeat(40))) throw new Error('synthetic stale candidate');
        window.__parallelRun.acceptance = { tree: payload.tree, turnId: payload.expectedTurnId };
      }
      else if (payload.action === 'deliver') {
        if (window.__failDelivery) throw new Error('synthetic delivery failure');
        const value = { id: payload.id, turnId: payload.expectedTurnId, deliveryId: payload.deliveryId, tree: payload.tree, folder: 'C:/synthetic/private/deliveries/' + payload.deliveryId, report: 'DELIVERY_REPORT <script>window.__deliveryXss=true</script>' }; (window.__deliveries ||= []).push(value); return value;
      }
      else if (payload.action === 'deliveries') {
        if (window.__failDeliveryList) throw new Error('synthetic delivery list failure');
        return { id: payload.id, entries: (window.__deliveries || []).filter((entry) => entry.id === payload.id).map(({ deliveryId, turnId, tree }) => ({ deliveryId, turnId, tree })), truncated: false };
      }
      else if (payload.action === 'delivery') {
        if (window.__corruptDelivery === payload.deliveryId) throw new Error('synthetic delivery checksum failure');
        const value = window.__deliveries.find((entry) => entry.id === payload.id && entry.deliveryId === payload.deliveryId); if (!value) throw new Error('unknown delivery'); return structuredClone(value);
      }
      else if (payload.action === 'revise') {
        if (window.__failRevision) throw new Error('synthetic revision save failure');
        (window.__parallelRun.reviewHistory ||= []).push(structuredClone(window.__parallelRun.reviewer));
        window.__parallelRun.reviewer = { ...window.__parallelRun.reviewer, turnId: payload.turnId, instruction: payload.instruction, phase: 'queued' };
        window.__parallelRun.state = 'reviewing'; delete window.__parallelRun.acceptance;
      }
      else if (payload.action === 'pause') { window.__parallelRun.resumeState = window.__parallelRun.state; window.__parallelRun.state = 'paused'; }
      else if (payload.action === 'resume') window.__parallelRun.state = window.__parallelRun.resumeState;
      else if (payload.action === 'end') window.__parallelRun.state = 'ended';
      return snapshot();
    },
    chatMagpiePreview: () => [{ agentType: "codex", configured: false, models: [] }, { agentType: "deepseek", configured: true, models: dshModels }],
    chatList: ({ archived = false } = {}) => {
      const rows = [session, failedSession, ...(branchTarget ? [branchTarget] : [])].filter((row) => Boolean(archiveFlags.get(row.id)) === archived);
      if (!archived && window.__holdList) return new Promise((resolve) => { window.__releaseList = () => { window.__holdList = false; resolve([...rows, ...(window.__retiredList ? [{...session,id:'retired-session',title:'Retired history'}] : [])]); }; });
      return rows;
    },
    chatArchive: ({ sessionId, archived, legacy }) => {
      if (legacy && window.__failArchive === sessionId) throw new Error("synthetic archive migration failure");
      if (!legacy || !archiveFlags.has(sessionId)) archiveFlags.set(sessionId, archived);
      return { sessionId, archived: archiveFlags.get(sessionId) };
    },
    chatFork: ({ sessionId, sourceSegmentId, sourceTurnId, targetSessionId, discard }) => {
      if (sessionId !== session.id || sourceTurnId !== historyReply.id || sourceSegmentId !== forkSegment) throw new Error("Unexpected fork boundary");
      if (discard) {
        if (pendingFork?.targetSessionId !== targetSessionId) throw new Error("Unexpected discard target");
        pendingFork = undefined;
        return { success: true, discarded: true };
      }
      if (window.__failFork) {
        window.__failFork = false;
        pendingFork = { sessionId, sourceSegmentId, sourceTurnId, targetSessionId };
        throw new Error("Synthetic uncertain fork receipt");
      }
      pendingFork = undefined;
      branchTarget = { ...session, id: targetSessionId, title: "合成分叉" };
      return { success: true, sessionId: targetSessionId, warnings: [] };
    },
    chatMove: ({ sessionId, expectedSegmentId, projectId, targetSessionId, discard }) => {
      if (sessionId !== session.id || expectedSegmentId !== (activeMovedSegment || session.id)) throw new Error("Unexpected move boundary");
      if (pendingMove && pendingMove.targetSessionId !== targetSessionId) throw new Error("Unexpected move recovery target");
      if (window.__failMove) {
        window.__failMove = false;
        pendingMove = { expectedSegmentId, projectId, targetSessionId };
        throw new Error("Synthetic uncertain move receipt");
      }
      pendingMove = undefined;
      if (discard) return { sessionId, projectId: session.projectId, discarded: true };
      activeMovedSegment = targetSessionId;
      session.projectId = projectId;
      return { sessionId, projectId };
    },
    taskContext: (payload) => {
      if (payload.action === 'save') window.__taskNote = { revision: payload.expectedRevision + 1, text: payload.text };
      return window.__taskNote || { revision: 0, text: '' };
    },
    chatContextPreview: () => ({ excerpts: [{ source: { role: 'assistant' }, excerpt: '上次已核对 <script>window.__taskPreviewScript=true</script>' }] }),
    chatSend: (payload) => { if (window.__failSend) throw new Error("会话请求超时；请刷新原会话核对结果，不要重复发送"); session.configId = payload.configId; sentTurnId = payload.turnId; phase = "running"; return { ok: true }; },
    chatPermission: () => ({ applied: true }),
    chatCancel: () => { phase = "canceled"; return { ok: true }; },
    chatHandoff: (payload) => {
      if (window.__interruptHandoff) {
        window.__interruptHandoff = false;
        window.__pendingHandoff = payload;
        throw new Error("Synthetic interruption after saving handoff");
      }
      const saved = window.__pendingHandoff || payload;
      if (saved.targetSessionId !== payload.targetSessionId) throw new Error("Unexpected handoff target");
      delete window.__pendingHandoff;
      session.configId = saved.configId; sentTurnId = saved.turnId; phase = "running";
      return { sessionId: session.id, configId: saved.configId };
    },
    chatRead: ({ sessionId, cursor, contextPreview }) => {
      if (sessionId === 'legacy-magpie') return { meta: { id: sessionId, title: '旧 Magpie 对话', configId: 'cfg-magpie-dsh', status: { type: 'idle' } }, turns: [historyTurn] };
      if (contextPreview) return Promise.resolve(respond.chatRead({ sessionId, cursor })).then(page => ({
        ...page, meta: { ...page.meta, suggestedHandoff: '{"source":{"turnId":"synthetic-verified"},"excerpt":"合成交接建议"}' },
      }));
      if (window.__moveUi && sessionId === session.id) return { meta: { ...session, status: { type: 'idle' },
        activeSegmentId: activeMovedSegment || session.id, pendingWorkspaceMove: pendingMove, workspaceMoved: Boolean(activeMovedSegment) },
        turns: [{ ...historyTurn, desktopProjectId: "p-1" }, { ...historyReply, desktopProjectId: "p-1" }] };
      if (window.__forkUi && sessionId === session.id) return { meta: { ...session, status: { type: 'idle' }, pendingForks: pendingFork ? [pendingFork] : [] },
        turns: [historyTurn, { ...historyReply, desktopSegmentId: forkSegment, agent: { ...historyReply.agent, sessionId: forkSegment } }] };
      if (branchTarget?.id === sessionId) return { meta: branchTarget, turns: [historyTurn,
        { ...historyReply, id: "frozen-origin-reply" },
        { ...historyReply, desktopSegmentId: sessionId, agent: { ...historyReply.agent, sessionId } },
        { id: 'fork-origin', role: 'system', items: [{ type: 'system_notice', name: 'session_fork_origin', meta: { sourceTitle: session.title } }] }] };
      if (window.__relayReading && sessionId === 'sess-1') return { meta: { id: sessionId, status: { type: 'idle' } }, turns: [
        { id: window.__relayRun.steps[1].turnId, role: 'user', status: 'handled', items: [{ type: 'text', text: '合成协作步骤' }] },
        { id: 'relay-result', role: 'assistant', userTurnId: window.__relayRun.steps[1].turnId, finished: true, agent: { configId: 'cfg-2', name: 'Qoder CN' }, items: [{ type: 'text', text: '合成协作第二步结果已到达' }] },
      ] };
      if (window.__delayRead) return new Promise((resolve) => { window.__releaseRead = () => resolve({ meta: { id: sessionId, title: "迟到的旧会话", status: { type: "idle" } }, turns: [historyReply] }); });
      if (cursor) return { meta: { id: sessionId }, turns: [{ id: "older-user", role: "user", finished: true, items: [{ type: "text", text: "四十条以前的消息" }] }, historyTurn], cursor: null };
      if (sessionId === "sess-2") return { meta: { id: sessionId, title: failedSession.title, status: { type: "idle" } }, turns: [
        { id: "turn-bad", role: "user", status: "failed", finished: true, items: [{ type: "text", text: "只回复 OK 两个字母。" }] },
        { id: "assistant-bad", role: "assistant", finished: true, endedAt: Date.now(), userTurnId: "turn-bad", items: [] },
        { id: "system-bad", role: "system", finished: true, items: [{ type: "system_notice", name: "chat_failed", meta: { message: "You’ve hit your usage limit. Upgrade to Pro.", reason: "acp_internal_error" } }] },
        { id: "system-warning", role: "system", finished: true, items: [{ type: "system_notice", name: "agent_warning", meta: { message: "Selected model rejected <script>injection</script>" } }] },
      ], revision: 3, count: 4 };
      if (sessionId !== "sess-1") return { meta: { id: sessionId, title: "新会话", status: { type: phase === "running" ? "running" : "idle" } }, turns: [], revision: 1, count: 0 };
      if (phase === "canceled") return { meta: { id: session.id, title: "新问题", status: { type: "idle" } }, turns: [
        { id: sentTurnId, role: "user", status: "canceled", finished: true, items: [{ type: "text", text: "新问题" }] },
        { id: "assistant-new", role: "assistant", finished: true, endedAt: Date.now(), userTurnId: sentTurnId, items: [{ type: "text", text: "我先看一下" }] },
      ], revision: 5, count: 3 };
      if (phase === "old") return { meta: { id: session.id, title: session.title, status: { type: "idle" } }, turns: [historyTurn, historyReply], revision: 2, count: 42, cursor: "older-page-1" };
      if (phase === "running") return { meta: { id: session.id, title: "新问题", status: { type: "requestPermission" } }, turns: [
        { id: sentTurnId, role: "user", status: "handled", finished: true, items: [{ type: "text", text: "新问题" }] },
        { id: "assistant-new", role: "assistant", finished: false, userTurnId: sentTurnId, items: [pendingPermission(), { type: "text", text: "我先看一下" }] },
      ], revision: 3, count: 3 };
      return { meta: { id: session.id, title: "新问题", status: { type: "idle" } }, turns: [
        { id: sentTurnId, role: "user", status: "handled", finished: true, items: [{ type: "text", text: "新问题" }] },
        { id: "assistant-new", role: "assistant", finished: true, endedAt: Date.now(), userTurnId: sentTurnId, items: [pendingPermission(), { type: "text", text: "标记是 STUDIO_TEST" }] },
      ], revision: 4, count: 3 };
    },
  };
  window.__TAURI__ = {
    core: { invoke: async (command, args) => {
      if (command === 'profile_backup') {
        const {password,...safe} = args.request;
        (window.__backupCalls ||= []).push({...safe,hasPassword:typeof password==='string'&&password.length>0});
        window.__restoreDecisionCache ||= new Map();
        const decisionKey=(sessionId,target,inputIndex)=>sessionId+'-'+(target==='goal'?'goal':'input-'+(inputIndex||0));
        const savedDecision=(sessionId,field,inputIndex)=>window.__restoreDecisionCache.get(decisionKey(sessionId,field==='goal'?'goal':'input',inputIndex))||{decision:null,decisionSha256:null};
        if(safe.action==='decide'){
          if(window.__holdDecision)await new Promise(resolve=>{window.__releaseDecision=resolve;});
          const key=decisionKey(safe.sessionId,safe.target,safe.inputIndex),prior=window.__restoreDecisionCache.get(key);
          if(prior?.decision.requestId===safe.requestId)return structuredClone(prior);
          if((prior?.decisionSha256??null)!==safe.expectedDecisionSha256)throw Error('恢复安排已被更新，请重新读取');
          if(safe.choice==='new-input'&&safe.inputIndex!==2&&!safe.acknowledgeUnknownDelivery)throw Error('请明确确认原输入可能已执行');
          const source={restorationId:safe.restorationId,sessionId:safe.sessionId,target:safe.target,inputIndex:safe.target==='goal'?null:safe.inputIndex,indexSha256:safe.expectedIndexSha256,recordSha256:safe.expectedRecordSha256};
          const decision={version:1,source,requestId:safe.requestId,requestSha256:'f'.repeat(64),previousDecisionSha256:safe.expectedDecisionSha256,choice:safe.choice,acknowledgeUnknownDelivery:safe.acknowledgeUnknownDelivery,newInputId:['new-input','new-goal'].includes(safe.choice)?crypto.randomUUID():null,...(safe.choice==='new-goal'?{newTokenBudget:safe.tokenBudget}:{}),budgetProtocolRequired:safe.choice==='new-goal'&&safe.tokenBudget!==null,attachmentReviewRequired:safe.choice==='new-input',executionAllowed:false,activationAllowed:false};
          window.__decisionRevision=(window.__decisionRevision||0)+1;
          const result={copyId:safe.copyId,restorationId:safe.restorationId,sessionId:safe.sessionId,target:safe.target,inputIndex:source.inputIndex,indexSha256:safe.expectedIndexSha256,recordSha256:safe.expectedRecordSha256,decision,decisionSha256:window.__decisionRevision.toString(16).padStart(64,'0'),executionAllowed:false,activationAllowed:false};
          window.__restoreDecisionCache.set(key,structuredClone(result));
          if(window.__unknownDecisionReply){window.__unknownDecisionReply=false;throw Error('SYNTHETIC_UNCONFIRMED_DECISION <img src=x>');}
          if(window.__malformedDecision)return {...result,activationAllowed:true};
          return structuredClone(result);
        }
        if(safe.action==='review'){
          if(window.__failReview)throw Error('SYNTHETIC_REVIEW_FAILURE <img src=x onerror=alert(1)>');
          if(window.__holdReview)await new Promise(resolve=>{window.__releaseReview=resolve;});
          const sid='22222222-2222-4222-8222-222222222222',base={copyId:safe.copyId,restorationId:safe.restorationId,indexSha256:'c'.repeat(64),executionAllowed:false,activationAllowed:false};
          if(!safe.sessionId)return {...base,offset:safe.offset||0,total:3,nextOffset:null,sessions:[{sessionId:sid,title:'原对话 <img src=x>',pendingInputs:2,queuedInputs:1,goal:true},{sessionId:'33333333-3333-4333-8333-333333333333',title:'已完成的对话',pendingInputs:0,queuedInputs:0,goal:false},{sessionId:'44444444-4444-4444-8444-444444444444',title:'另一条历史',pendingInputs:0,queuedInputs:0,goal:false}]};
          if(safe.sessionId!==sid)return {...base,decision:null,decisionSha256:null,sessionId:safe.sessionId,title:'已完成的对话',recordSha256:'d'.repeat(64),contentSha256:'e'.repeat(64),totalInputs:0,inputIndex:0,kind:'none',sourceId:'',delivery:'none',ownerMatches:false,field:safe.field||'visible',available:false,text:'',textOffset:0,nextTextOffset:null,totalCharacters:0,otherItems:0,itemTypes:[],goal:null};
          const inputIndex=safe.inputIndex||0,field=safe.field||'visible',full=field==='goal'?'SYNTHETIC_RESTORED_OBJECTIVE':inputIndex===2?'QUEUED_RETAINED_INPUT':field==='frozen'?'FROZEN_INPUT_REFERENCES\n<old-instructions>\n':inputIndex===0?'<img src=x onerror=alert(1)>\n'+'保留输入📚'.repeat(1200):inputIndex===1?'SECOND_RETAINED_INPUT':'QUEUED_RETAINED_INPUT',chars=Array.from(full),offset=safe.textOffset||0;
          return {...base,...savedDecision(safe.sessionId,field,inputIndex),sessionId:safe.sessionId,title:'原对话 <img src=x>',recordSha256:'d'.repeat(64),contentSha256:'e'.repeat(64),totalInputs:3,inputIndex,kind:inputIndex===2?'queued':'pending',sourceId:'old-input-'+inputIndex,delivery:inputIndex===2?'not-replayed':'unknown',ownerMatches:inputIndex!==2,field,available:true,text:chars.slice(offset,offset+4096).join(''),textOffset:offset,nextTextOffset:offset+4096<chars.length?offset+4096:null,totalCharacters:chars.length,otherItems:1,itemTypes:['image'],goal:{status:'paused',continuation:'explicit-new-goal',budget:{kind:'finite',limit:100,tokensUsed:30,remaining:window.__malformedReview?-1:70,transfer:'unsupported'}}};
        }
        if(safe.action==='activation-status'){
          if(window.__holdActivation)await new Promise(resolve=>{window.__releaseActivation=resolve;});
          return {copyId:safe.copyId,state:'no-activation-journal',activationAllowed:false,rollbackAvailable:false};
        }
        if(safe.action==='activate'){
          if(window.__holdActivation)await new Promise(resolve=>{window.__releaseActivation=resolve;});
          if(window.__unconfirmedActivation)return {copyId:safe.copyId,restorationId:safe.restorationId,phase:'live-moved',state:'unknown',activationAllowed:false};
          return {copyId:safe.copyId,restorationId:safe.restorationId,phase:'verified-live',state:'live-activated',activationAllowed:true,rollbackAvailable:true,previousPath:'C:/synthetic/agent-studio-archive-ABC123-previous',livePath:'C:/synthetic/engine'};
        }
        if(safe.action==='rollback'){
          if(window.__holdActivation)await new Promise(resolve=>{window.__releaseActivation=resolve;});
          return {copyId:safe.copyId,phase:'rolled-back',state:'rolled-back',activationAllowed:false,rollbackAvailable:false};
        }
        if (window.__failBackup) throw new Error('SYNTHETIC_BACKUP_FAILURE <img src=x onerror=alert(1)>');
        if (window.__holdBackup) await new Promise(resolve=>{window.__releaseBackup=resolve;});
        if (safe.action === 'inspect' && safe.migrate) return { files: 12, bytes: 4096, archiveSha256: 'b'.repeat(64), restoreCompatible: true, sameProfile: false, sameRuntime: true, externalProjects: ['C:/old/project'] };
        if (safe.action === 'inspect' && window.__unsupportedBackup) return {files:12,bytes:4096,archiveSha256:'b'.repeat(64),restoreCompatible:false,sameProfile:true,sameRuntime:true,activationAllowed:false};
        if(safe.action==='prepare') return {copyId:'agent-studio-archive-ABC123',restorationId:'11111111-1111-4111-8111-111111111111',file:safe.source,files:12,bytes:4096,archiveSha256:'b'.repeat(64),sameProfile:true,sameRuntime:true,stagedProfile:'C:/synthetic/prepared/'+'中文目录/'.repeat(24)+'<img src=x onerror=alert(1)>',state:'session-controls-retired',executionPreparationComplete:false,activationAllowed:false,review:{verified:true,executionAllowed:false,sessions:3,pendingInputs:2,queuedInputs:1,goals:1,pausedWorkflows:2,unresolvedReferences:1,pausedSchedules:1,retiredOperations:1,...(window.__malformedPrepare?{pendingInputs:'not-a-count'}:{})}};
        return {file:safe.destination,sha256:'b'.repeat(64),archiveSha256:'b'.repeat(64),files:12,bytes:4096,sameProfile:true,sameRuntime:true,activationAllowed:false,...(safe.action==='stage'?{stagedProfile:'C:/synthetic/stage/<img src=x onerror=alert(1)>',state:'verified-not-active'}:{})};
      }
      if (command === 'desktop_action') {
        if (args.action === 'visibility') return { visible: !window.__hiddenNative };
        if (args.action === 'openMagpieProviders') { window.__magpieOpened = args.payload; return null; }
        if (args.action === 'openLicenses') { (window.__openedLicenseFolders ||= []).push(args.payload); return null; }
        if (args.action === 'setPreferences') Object.assign(desktopPreferences, args.payload);
        if (args.action === 'exit') window.__desktopExited = true;
        return { ...desktopPreferences };
      }
      if (command === 'update_action') {
        const settings = window.__updateSettings ||= { endpoint: 'https://releases.example.test/latest.json', automatic: true, currentVersion: '1.13.31' };
        if (args.action === 'configure') Object.assign(settings, args.payload);
        if (args.action === 'check') settings.available = { version: '1.13.32', notes: '<img src=x> release notes', installable: true, releasePage: false };
        if (args.action === 'openRelease') window.__updateRelease = args;
        if (args.action === 'install') window.__updateInstall = args;
        return structuredClone(settings);
      }
      if (command !== "runtime_request") throw new Error("unexpected command " + command);
      calls.push({ action: args.action, payload: args.payload });
      const handler = respond[args.action];
      if (!handler) throw new Error("no stub for " + args.action);
      const result = await handler(args.payload || {});
      if (args.action === 'chatRead') { result.meta.latestGoal = window.__currentGoal || null; if (args.payload.sessionId === 'sess-1') { result.meta.configId = session.configId; result.meta.projectId = session.projectId; result.meta.pendingHandoff = window.__pendingHandoff; for (const turn of result.turns || []) if (turn.role === 'assistant' && !turn.agent) turn.agent = { configId: session.configId, name: session.configId === 'cfg-2' ? 'Qoder CN' : 'Codex' }; } }
      window.__savedCapabilities ||= {};
      if (args.action === "chatRefresh") window.__savedCapabilities[args.payload.configId] = { ...result, fetchedAt: Date.now() };
      return args.action === "chatCatalog" ? [...result, ...connectedAgents].map((row) => ({ ...row, ...window.__savedCapabilities[row.id] })) : result;
    } },
    event: { listen: async (name, handler) => { eventHandlers.set(name, [...(eventHandlers.get(name) || []), handler]); return () => {}; } },
    window: { getCurrentWindow: () => ({ minimize: async () => { calls.push({ window: 'minimize' }); }, toggleMaximize: async () => { window.__maximized = !window.__maximized; calls.push({ window: 'toggleMaximize' }); }, close: async () => { calls.push({ window: 'close' }); }, isMaximized: async () => !!window.__maximized, onResized: async () => {}, onFocusChanged: async () => {} }) },
  };
  window.__finishTurn = () => { phase = "finished"; };
})();
`;

export const test = String.raw`
(() => {
  const results = [];
  const errors = [];
  addEventListener("error", (event) => errors.push(String(event.message) + " @ " + String(event.filename) + ":" + String(event.lineno) + " " + String(event.error && event.error.stack).slice(0, 900)));
  addEventListener("unhandledrejection", (event) => errors.push("REJ " + String(event.reason && event.reason.stack || event.reason).slice(0, 900)));
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const waitFor = async (check, label) => {
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline) {
      try { if (check()) return true; } catch (error) { errors.push(label + ": " + String(error)); }
      await sleep(60);
    }
    throw new Error("timeout: " + label);
  };
  const assert = (value, label) => { if (!value) throw new Error(label); results.push(label); };
  let submitSeen = 0;
  document.addEventListener("submit", () => { submitSeen += 1; }, true);
  const calls = () => window.__calls.filter((entry) => entry.action);
  const lastCall = (action) => [...window.__calls].reverse().find((entry) => entry.action === action);

  async function run() {
    await waitFor(() => window.AgentStudioDesktop?.ready && document.documentElement.dataset.theme === "dark",
      'a fresh webview applies the saved native theme');
    assert(!calls().some((entry) => entry.action === 'start'), 'launching the page does not start an engine');
    const homePermission = document.querySelector('#home-mode-picker');
    const permissionPicker = homePermission.closest('.picker-select');
    const permissionWidth = permissionPicker.getBoundingClientRect().width;
    permissionPicker.click();
    assert(permissionWidth > 0 && homePermission.disabled && permissionPicker.querySelector('.picker-value').textContent === '默认权限' &&
      !permissionPicker.querySelector('.picker-menu') && !calls().some(({ action }) => action === 'start'),
      'the cold home shows default permissions without opening a menu or waking the engine');
    assert(!document.querySelector('.engine-callout'), 'launching the page shows no engine startup banner');
    assert(getComputedStyle(document.querySelector('#project-picker')).display === 'none' && document.querySelector('.workbench-project .picker-value').textContent === '默认工作区',
      'the cold home shows one workspace control with its default and no native select popup');
    assert([...document.querySelectorAll('.navigation button')].map(node=>node.textContent.trim()).join('|')==='协作任务' && !document.querySelector('.navigation [data-action="projects"], .navigation [data-action="agents"]') && document.querySelector('#new-chat')?.classList.contains('new-chat-button') && document.querySelector('#new-chat')?.textContent.includes('新对话'), 'home navigation holds only collaboration while projects and Agents live in settings, with new chat as the wide workspace button');
    assert(!document.querySelector('.sidebar [data-action="extensions"], .sidebar [data-action="help"], .sidebar #theme-toggle, .sidebar [data-action="prompts"], .sidebar [data-action="schedules"], .sidebar [data-action="notices"]'), 'retired product entries and secondary settings are absent from the home sidebar');
    assert(!document.querySelector('#notices-page, #schedules-page, .suggestions, .aurora'), 'retired page modules and template decorations are not mounted');
    window.AgentStudioRuntime.open();
    assert(!calls().some(row=>row.action==='start')&&document.querySelector('#pref-theme')&&!document.querySelector('#pref-reminders'), 'general settings expose appearance without retired reminders or starting the engine');
    window.AgentStudioRuntime.close();
    window.AgentStudioRuntime.open('backup');
    assert(!calls().some(row=>row.action==='start'), 'opening backup settings leaves the engine cold');
    const backupSubmit=(action,password='SYNTHETIC_PASSWORD')=>{
      const form=document.querySelector('#profile-backup-form');form.elements.file.value='C:/synthetic/studio.asbackup';form.elements.password.value=password;
      form.requestSubmit(form.querySelector('[value="'+action+'"]'));
    };
    window.__holdBackup=true;backupSubmit('create');
    await waitFor(()=>window.__releaseBackup,'backup request can remain pending');
    document.querySelector('#profile-backup-form').dispatchEvent(new SubmitEvent('submit',{bubbles:true,cancelable:true,submitter:document.querySelector('#profile-backup-form [value="create"]')}));
    assert(window.__backupCalls.length===1,'repeated submit cannot create a second backup while one is pending');
    assert(document.querySelector('#profile-backup-form').elements.password.value===''&&!document.querySelector('#runtime-dialog').innerHTML.includes('SYNTHETIC_PASSWORD'),'backup secrets are cleared from the form while pending');
    window.__holdBackup=false;window.__releaseBackup();await waitFor(()=>document.querySelector('#backup-result').textContent.includes('备份已完成'),'backup success is displayed');
    assert(window.__backupCalls[0].destination==='C:/synthetic/studio.asbackup'&&!('source' in window.__backupCalls[0])&&window.__backupCalls[0].hasPassword,'create submits only a destination and the supplied password to the dedicated native command');
    assert(document.querySelector('.backup-summary').textContent.includes('12 个文件'),'backup confirmation displays file inventory and checksum');
    window.__unsupportedBackup=true;
    backupSubmit('inspect');
    await waitFor(()=>document.querySelector('#backup-result').textContent.includes('暂不支持此资料格式'),'an intact backup with incompatible data is called out before preparing a copy');
    assert(document.querySelector('.backup-summary').textContent.includes('资料格式暂不支持恢复') &&
      !document.querySelector('#backup-activation'),'a matching runtime cannot show an incompatible backup as ready to activate');
    window.__unsupportedBackup=false;
    backupSubmit('inspect');await waitFor(()=>document.querySelector('#backup-result').textContent.includes('归档验证通过'),'archive inspection shows its own confirmation');
    assert(window.__backupCalls.at(-1).source==='C:/synthetic/studio.asbackup'&&!('destination' in window.__backupCalls.at(-1)),'inspection submits a source without a destination');
    assert(document.querySelector('#profile-backup-form [value="prepare"]')?.textContent.includes('准备恢复副本'),'backup settings offers preparation of a separate paused copy');
    window.__holdBackup=true;backupSubmit('prepare');await waitFor(()=>window.__releaseBackup,'copy preparation can remain pending without starting an engine');
    const preparationCount=window.__backupCalls.length;document.querySelector('#profile-backup-form').dispatchEvent(new SubmitEvent('submit',{bubbles:true,cancelable:true,submitter:document.querySelector('#profile-backup-form [value="prepare"]')}));assert(window.__backupCalls.length===preparationCount,'repeated preparation joins the existing maintenance request');
    assert(document.querySelector('#profile-backup-form').elements.password.value===''&&!calls().some(row=>row.action==='start'),'copy preparation clears the password and leaves a cold engine stopped');
    window.__holdBackup=false;window.__releaseBackup();await waitFor(()=>document.querySelector('#backup-result').textContent.includes('副本准备完成'),'copy preparation has its own passive confirmation');
    assert(window.__backupCalls.at(-1).action==='prepare'&&window.__backupCalls.at(-1).source==='C:/synthetic/studio.asbackup'&&!('dataDir' in window.__backupCalls.at(-1)),'preparation submits only the archive and secret to its host owner');
    assert(document.querySelector('.backup-summary').textContent.includes('<img src=x onerror=alert(1)>')&&!document.querySelector('.backup-summary img'),'prepared paths are escaped literal text');
    const review=document.querySelector('#backup-review');assert(review.textContent.includes('3')&&review.textContent.includes('派发未确认')&&review.textContent.includes('2')&&review.textContent.includes('1'),'the preparation summary exposes retained sessions, uncertain inputs and queue/goal counts');
    assert(review.textContent.includes('引用需要核对')&&review.textContent.includes('预算')&&!review.querySelector('[data-engine], [data-restore-activate]'),'unresolved references and goals remain passive requirements with no resume control');
    assert(review.textContent.includes('旧输入的重发仍未开放')&&!review.textContent.includes('正式恢复、重发及回退尚未开放'),'the restoration note names the shipped directory swap while old-input redelivery stays closed');
    assert(document.querySelector('#backup-activation')&&!document.querySelector('#backup-activation [data-activation="activate"]').disabled&&document.querySelector('#backup-activation [data-activation="rollback"]').disabled,'a prepared cold copy offers transaction activation while rollback waits for an activated journal');
    document.querySelector('#backup-activation [data-activation="status"]').click();
    await waitFor(()=>document.querySelector('#activation-state').textContent.includes('尚未由本软件替换过'),'an absent activation journal is explained as no previous swap');
    window.__unconfirmedActivation=true;
    document.querySelector('#backup-activation [data-activation="activate"]').click();
    await waitFor(()=>document.querySelector('#activation-state').textContent.includes('操作未完成'),'an activation receipt without a verified journal phase is refused');
    assert(!document.querySelector('#activation-state').textContent.includes('已切换资料。')&&document.querySelector('#backup-activation [data-activation="rollback"]').disabled,'a refused activation never claims success nor opens rollback');
    window.__unconfirmedActivation=false;
    document.querySelector('#backup-activation [data-activation="activate"]').click();
    await waitFor(()=>document.querySelector('#activation-state').textContent.includes('已切换资料。'),'activation confirms from its own journal receipt');
    const swapCall=window.__backupCalls.at(-1);
    assert(swapCall.action==='activate'&&swapCall.copyId==='agent-studio-archive-ABC123'&&swapCall.restorationId==='11111111-1111-4111-8111-111111111111'&&swapCall.hasPassword===false&&Object.keys(swapCall).sort().join()==='action,copyId,hasPassword,restorationId','activation binds the prepared copy identity, carries no password and no extra field');
    assert(document.querySelector('#backup-activation [data-activation="activate"]').disabled&&!document.querySelector('#backup-activation [data-activation="rollback"]').disabled,'an activated copy offers rollback instead of a second swap');
    document.querySelector('#backup-activation [data-activation="rollback"]').click();
    await waitFor(()=>document.querySelector('#activation-state').textContent.includes('已恢复之前的资料'),'rollback confirms from its own journal receipt');
    assert(document.querySelector('#backup-activation [data-activation="activate"]').disabled&&document.querySelector('#backup-activation [data-activation="rollback"]').disabled,'a finished transaction offers no duplicate swap in either direction');
    assert(!calls().some(row=>row.action==='start'),'neither activation nor rollback starts the execution engine by itself');
    const panel=document.querySelector('.settings-scroll'),panelRect=panel.getBoundingClientRect(),buttons=[...document.querySelectorAll('#profile-backup-form button')].map(node=>node.getBoundingClientRect());
    assert(panel.scrollWidth<=panel.clientWidth+1,'backup content stays inside its panel without horizontal scrolling');
    assert(buttons.every(rect=>rect.left>=panelRect.left-1&&rect.right<=panelRect.right+1),'all backup actions fit inside the supported window width');
    assert(buttons.every((a,i)=>buttons.every((b,j)=>i===j||Math.min(a.right,b.right)-Math.max(a.left,b.left)<=1||Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top)<=1)),'backup actions wrap without overlapping one another');
    const reviewLive=document.querySelector('#backup-review'),title=reviewLive.querySelector('h2,h3').getBoundingClientRect(),list=reviewLive.querySelector('dl').getBoundingClientRect(),warning=reviewLive.querySelector('p'),warningStyle=getComputedStyle(warning);
    assert(list.top-title.bottom>=12&&parseFloat(warningStyle.lineHeight)>=parseFloat(warningStyle.fontSize)*1.5,'restoration summary retains heading spacing and readable multiline notes');
    const details=document.querySelector('.backup-details');assert(!details.open,'prepared counts take priority over collapsed technical archive details');details.querySelector('summary').click();assert(details.open&&details.textContent.includes('校验摘要'),'archive verification remains available through the existing details disclosure');assert(panel.scrollWidth<=panel.clientWidth+1,'expanded verification details wrap long Unicode paths without shifting the panel');
    const restoreDetails=document.querySelector('#restore-review-details');assert(!restoreDetails.open,'record review starts collapsed inside the existing backup section');restoreDetails.querySelector('summary').click();document.querySelector('#restore-load').click();
    await waitFor(()=>document.querySelector('#restore-session option[value]')?.nextElementSibling,'only an explicit read loads the verified recovery conversation list');
    const readCall=window.__backupCalls.at(-1);assert(readCall.action==='review'&&!readCall.hasPassword&&!('source' in readCall)&&!('dataDir' in readCall),'review uses an owned copy identity without archive passwords or selected data paths');
    const chooseRestore=()=>{const select=document.querySelector('#restore-session');select.value='22222222-2222-4222-8222-222222222222';select.dispatchEvent(new Event('change',{bubbles:true}));};
    chooseRestore();await waitFor(()=>document.querySelector('.restore-record-text')?.textContent.includes('保留输入'),'selecting a retained input displays its verified visible text');
    assert(!document.querySelector('.restore-record img')&&document.querySelector('.restore-record-text').textContent.includes('<img'),'retained body HTML is escaped literal text');
    document.querySelector('.restore-record').scrollIntoView({block:'start'});assert(document.querySelector('.studio').scrollTop===0&&document.querySelector('.brand').getBoundingClientRect().top>=document.querySelector('.window-titlebar').getBoundingClientRect().bottom,'reading long retained content never shifts the application shell or sidebar under the titlebar');const bodyRect=document.querySelector('.restore-record-text').getBoundingClientRect(),pagerRect=document.querySelector('#restore-next-text').getBoundingClientRect(),viewportRect=document.querySelector('.settings-scroll').getBoundingClientRect();assert(bodyRect.bottom+8<=pagerRect.top&&pagerRect.bottom<=viewportRect.bottom+1, 'long-text paging stays visible and separated at the supported minimum height');
    assert(document.querySelector('.restore-record').textContent.includes('派发结果未确认')&&!document.querySelector('.restore-record').textContent.includes('原预算'),'input review shows its unknown delivery without unrelated goal budget copy');
    document.querySelector('#restore-next-text').click();await waitFor(()=>document.querySelector('.restore-record .settings-status')?.textContent.includes('派发结果'),'a later body page retains delivery context');await waitFor(()=>document.querySelector('#restore-prev-text')&&!document.querySelector('#restore-prev-text').disabled,'long retained text is paged rather than silently truncated');
    const field=document.querySelector('#restore-field');field.value='frozen';field.dispatchEvent(new Event('change',{bubbles:true}));await waitFor(()=>document.querySelector('.restore-record-text')?.textContent.startsWith('FROZEN_INPUT_REFERENCES'),'frozen input can be inspected separately without rebuilding it from visible text');
    const remembered=JSON.parse(localStorage.getItem('agent-studio-restore-copy-v1'));assert(remembered.copyId==='agent-studio-archive-ABC123'&&remembered.sessions===3&&Object.keys(remembered).sort().join(',')==='copyId,restorationId,sessions,version','restart stores only bounded opaque copy identities and a session count, never archive paths or secrets');
    const decideCount=()=>window.__backupCalls.filter(row=>row.action==='decide').length;
    const chooseDecision=value=>{const select=document.querySelector('#restore-choice');select.value=value;select.dispatchEvent(new Event('change',{bubbles:true}));};
    chooseDecision('new-input');assert(document.querySelector('#restore-acknowledge').required&&!document.querySelector('#restore-acknowledge').checked,'planning a new input requires explicit acknowledgement of unknown old delivery');
    const beforeAck=decideCount();document.querySelector('#restore-decision-form').dispatchEvent(new SubmitEvent('submit',{bubbles:true,cancelable:true}));assert(decideCount()===beforeAck,'an unacknowledged duplicate-work risk never reaches the native arrangement command');
    const acknowledge=document.querySelector('#restore-acknowledge');acknowledge.checked=true;acknowledge.dispatchEvent(new Event('change',{bubbles:true}));
    window.__holdDecision=true;document.querySelector('#restore-decision-form').requestSubmit();await waitFor(()=>window.__releaseDecision,'a staged arrangement can remain explicitly pending');
    const heldDecisions=decideCount();document.querySelector('#restore-decision-form').dispatchEvent(new SubmitEvent('submit',{bubbles:true,cancelable:true}));assert(decideCount()===heldDecisions&&document.querySelector('#restore-save-decision').disabled,'duplicate arrangement submission shares the existing maintenance owner');
    window.__holdDecision=false;window.__releaseDecision();await waitFor(()=>document.querySelector('#backup-result').textContent.includes('恢复安排已保存'),'the saved arrangement is confirmed without executing old work');
    assert(document.querySelector('.restore-decision').textContent.includes('上次核对的安排：恢复后另建输入')&&!calls().some(row=>row.action==='start'),'planning a fresh input remains inside the existing review and starts no engine');
    chooseDecision('exclude');window.__unknownDecisionReply=true;document.querySelector('#restore-decision-form').requestSubmit();await waitFor(()=>document.querySelector('.settings-error')?.textContent.includes('UNCONFIRMED_DECISION'),'an unknown arrangement reply stays visible rather than claiming it was not saved');
    const uncertain=window.__backupCalls.at(-1);assert(!document.querySelector('.settings-error img')&&document.querySelector('#backup-result').textContent.includes('请勿据此判断尚未保存'),'uncertain-save feedback is escaped and preserves receipt uncertainty');
    document.querySelector('#restore-decision-form').requestSubmit();await waitFor(()=>!document.querySelector('.settings-error')&&document.querySelector('#backup-result').textContent.includes('恢复安排已保存'),'the same arrangement can be retried after an uncertain reply');assert(window.__backupCalls.at(-1).requestId===uncertain.requestId&&document.querySelector('.restore-decision').textContent.includes('上次核对的安排：恢复后不再执行'),'uncertain retry retains its request identity and reads back the committed disposition');
    document.querySelector('#restore-next-input').click();await waitFor(()=>document.querySelector('.restore-record')?.textContent.includes('2 / 3'),'input navigation keeps its selected session');document.querySelector('#restore-next-input').click();await waitFor(()=>document.querySelector('.restore-record')?.textContent.includes('3 / 3'),'queued input is separately selectable');
    assert(document.querySelector('.restore-record').textContent.includes('原作者与对话所有者不一致'),'a retained queue does not inherit the current owner');assert(document.querySelector('#restore-choice option[value="new-input"]').disabled,'a foreign-author queue cannot be planned as a new owned input');
    const goalField=document.querySelector('#restore-field');goalField.value='goal';goalField.dispatchEvent(new Event('change',{bubbles:true}));await waitFor(()=>document.querySelector('.restore-record-text')?.textContent==='SYNTHETIC_RESTORED_OBJECTIVE','goal content is read without native resume');
    assert(document.querySelector('.restore-goal-heading').textContent==='原持续目标'&&!document.querySelector('.restore-input-context')&&!document.querySelector('.restore-attachments')&&document.querySelector('.restore-record').textContent.includes('原预算 100'),'goal review shows its original budget without unrelated input navigation, delivery or attachment copy');
    assert(document.querySelector('#restore-choice').value===''&&!document.querySelector('#restore-acknowledge'),'switching from an input to a goal clears the former arrangement draft and acknowledgement');chooseDecision('new-goal');assert(document.querySelector('#restore-budget-mode').value==='','a new goal never inherits an implicit unlimited or old remaining budget');
    const beforeBudget=decideCount();document.querySelector('#restore-decision-form').dispatchEvent(new SubmitEvent('submit',{bubbles:true,cancelable:true}));assert(decideCount()===beforeBudget,'missing new budget cannot be saved as unlimited');
    const budgetMode=document.querySelector('#restore-budget-mode');budgetMode.value='finite';budgetMode.dispatchEvent(new Event('change',{bubbles:true}));const budget=document.querySelector('#restore-budget');budget.value='70';budget.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('#restore-decision-form').requestSubmit();await waitFor(()=>document.querySelector('.restore-decision')?.textContent.includes('新预算 70'),'an explicit finite new budget is retained as a nonexecuting arrangement');assert(window.__backupCalls.at(-1).tokenBudget===70&&window.__backupCalls.at(-1).target==='goal'&&!calls().some(row=>row.action==='start'),'saving a budget sends a number with goal ownership and starts no native goal');
    chooseDecision('keep-paused');window.__malformedDecision=true;document.querySelector('#restore-decision-form').requestSubmit();await waitFor(()=>document.querySelector('.settings-error')?.textContent.includes('恢复安排回执无法确认'),'an invalid arrangement activation receipt cannot become UI success');assert(document.querySelector('.restore-decision').textContent.includes('上次核对的安排：恢复后另建目标'),'a malformed save receipt retains only the previous explicitly labelled review snapshot');window.__malformedDecision=false;document.querySelector('#restore-decision-form').requestSubmit();await waitFor(()=>!document.querySelector('.settings-error')&&document.querySelector('.restore-decision')?.textContent.includes('上次核对的安排：保持暂停'),'the committed nonexecuting decision can be confirmed by an identical retry');
    const reviewPanel=document.querySelector('.settings-scroll'),reviewBounds=[...document.querySelectorAll('#restore-review-details button, #restore-review-details select, .restore-record-text')].filter(node=>!node.hidden).map(node=>node.getBoundingClientRect());assert(reviewPanel.scrollWidth<=reviewPanel.clientWidth+1&&reviewBounds.every(rect=>rect.right<=reviewPanel.getBoundingClientRect().right+1),'record controls and long text remain inside the supported width');
    const emptySession=document.querySelector('#restore-session');emptySession.value='33333333-3333-4333-8333-333333333333';emptySession.dispatchEvent(new Event('change',{bubbles:true}));await waitFor(()=>document.querySelector('.restore-record')?.textContent.includes('没有待核对输入'),'a completed conversation has an explicit empty retained-input state');assert(!document.querySelector('.restore-record-text')&&document.querySelector('#restore-next-input').disabled&&document.querySelector('#restore-field option[value=goal]').disabled&&!document.querySelector('.restore-record').textContent.includes('原预算'),'selecting an empty conversation clears the former body and budget without allowing navigation or goal review');assert(!document.querySelector('#restore-decision-form'),'an empty input selection has no arrangement form');
    window.__malformedReview=true;chooseRestore();await waitFor(()=>document.querySelector('.settings-error')?.textContent.includes('恢复审阅结果无法确认'),'malformed budget evidence cannot become a verified review');assert(!document.querySelector('.restore-record-text'),'a failed selection clears the earlier successful body');window.__malformedReview=false;
    window.__failReview=true;chooseRestore();await waitFor(()=>document.querySelector('.settings-error')?.textContent.includes('SYNTHETIC_REVIEW_FAILURE'),'record read failures stay visible and retryable');assert(!document.querySelector('.settings-error img'),'review read errors remain escaped');window.__failReview=false;chooseRestore();await waitFor(()=>document.querySelector('.restore-record-text'),'the same prepared copy can be re-read after a failure');
    document.querySelector('#restore-review-details > summary').click();assert(!document.querySelector('#restore-review-details').open&&!calls().some(row=>row.action==='start'),'closing a review stays cold and starts no work');
    window.__malformedPrepare=true;backupSubmit('prepare');await waitFor(()=>document.querySelector('.settings-error')?.textContent.includes('恢复准备结果无法确认'),'malformed preparation output cannot become a verified UI summary');
    assert(!document.querySelector('#backup-review'),'an invalid preparation clears the old verified summary');window.__malformedPrepare=false;
    window.__failBackup=true;backupSubmit('inspect');await waitFor(()=>document.querySelector('.settings-error')?.textContent.includes('SYNTHETIC_BACKUP_FAILURE'),'archive failure remains visible and retryable');
    assert(!document.querySelector('.backup-summary')&&!document.querySelector('.settings-error img'),'failed inspection clears stale success and escapes errors');
    assert(document.querySelector('#profile-backup-form').elements.file.value==='C:/synthetic/studio.asbackup'&&document.querySelector('#profile-backup-form').elements.password.value==='','failure preserves the path without retaining the password');
    window.__failBackup=false;const backupCount=window.__backupCalls.length;backupSubmit('inspect','short');await waitFor(()=>document.querySelector('.settings-error')?.textContent.includes('8至1024字节'),'short passwords receive local validation');
    assert(window.__backupCalls.length===backupCount&&!calls().some(row=>row.action==='start'),'invalid password never invokes maintenance or starts the engine');
    const migrationButton = document.querySelector('[value="inspect-migration"]');
    migrationButton.form.elements.password.value = 'synthetic-password';
    migrationButton.click();
    await waitFor(() => document.querySelector('[name="migration-0"]'), 'verified migration inspection lists the archived external project');
    const mapping = document.querySelector('[name="migration-0"]');
    mapping.value = 'D:/new/project';
    mapping.dispatchEvent(new Event('input', { bubbles: true }));
    backupSubmit('prepare');
    await waitFor(() => document.querySelector('#backup-review'), 'migration prepares an ordinary paused recovery copy');
    const migration = window.__backupCalls.at(-1);
    assert(migration.migrate && migration.archiveSha256 === 'b'.repeat(64) &&
      JSON.stringify(migration.projectMappings) === JSON.stringify([{ sourcePath: 'C:/old/project', targetPath: 'D:/new/project' }]),
    'the native owner receives the archive digest and explicit project mapping');
    window.AgentStudioRuntime.close();
    window.__holdStart = true;
    document.querySelector('#prompt').value = 'cold draft before startup';
    document.querySelector('#composer-form').dispatchEvent(new Event('submit', { bubbles:true, cancelable:true }));
    await waitFor(() => window.__releaseStart, 'cold send requests the first engine startup');
    const startup = Promise.all([window.AgentStudioRuntime.ensureReady(), window.AgentStudioRuntime.ensureReady()]);
    document.querySelector('#composer-form').dispatchEvent(new Event('submit', { bubbles:true, cancelable:true }));
    document.querySelector('#prompt').value = 'edited during startup';
    window.__releaseStart(); await startup; await sleep(60);
    assert(!calls().some((entry) => entry.action === 'chatSend'), 'a changed cold draft and repeated submit cannot send stale input');
    assert(document.querySelector('#prompt').value === 'edited during startup', 'first-use startup preserves the newer draft');
    document.querySelector('#prompt').value = '';
    document.querySelector('#window-maximize').click();
    await waitFor(() => document.querySelector('#window-maximize').ariaLabel === '还原窗口', 'maximize state appears in integrated titlebar');
    document.querySelector('#window-maximize').click();
    await waitFor(() => document.querySelector('#window-maximize').ariaLabel === '最大化', 'restore state appears in integrated titlebar');
    document.querySelector('#window-minimize').click();
    document.querySelector('#window-close').click();
    assert(window.__calls.filter((entry) => entry.window).map((entry) => entry.window).join(',') === 'toggleMaximize,toggleMaximize,minimize,close', 'integrated controls invoke only their native window actions');
    assert(document.querySelector('.brand').getBoundingClientRect().top >= document.querySelector('.window-titlebar').getBoundingClientRect().bottom, 'the drag region clears sidebar controls at compact window sizes');
    const historySearchToggle = document.querySelector('#recent-search-toggle');
    historySearchToggle.click();
    assert(document.activeElement.id === 'recent-search' && historySearchToggle.ariaExpanded === 'true',
      'history search opens from a single control and focuses the input');
    document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    assert(historySearchToggle.ariaExpanded === 'false' && document.activeElement === historySearchToggle && document.querySelector('#recent-tools').hidden,
      'Escape closes history search and returns focus to its trigger');
    historySearchToggle.click();
    const sidebar=document.querySelector('.sidebar'),navigation=document.querySelector('.navigation'),historyTools=document.querySelector('.workspace-tools'),sidebarBottom=document.querySelector('.sidebar-bottom');
    assert(sidebarBottom.getBoundingClientRect().bottom<=sidebar.getBoundingClientRect().bottom&&historyTools.getBoundingClientRect().bottom<=sidebarBottom.getBoundingClientRect().top,'short-window sidebar search and bottom controls stay inside the window without overlapping');
    assert(['#recent-search', '#refresh-sessions'].every(selector => {
      const control = document.querySelector(selector);
      const bounds = control.getBoundingClientRect();
      return bounds.width > 0 && bounds.height > 0 && control.contains(document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2));
    }), 'history search and refresh remain clickable with the sidebar expanded');
    const lastNavigation=navigation.querySelector('button:last-child');lastNavigation.focus();const lastNavigationBounds=lastNavigation.getBoundingClientRect(),navigationBounds=navigation.getBoundingClientRect();assert(lastNavigationBounds.top>=navigationBounds.top&&lastNavigationBounds.bottom<=navigationBounds.bottom&&document.querySelector('.studio').scrollTop===0,'keyboard focus reaches the last navigation action by scrolling its pane without moving the application shell');navigation.scrollTop=0;
    await waitFor(() => document.querySelectorAll("#recent-list [data-session]").length === 2, "session list renders");
    await waitFor(() => document.querySelectorAll("#model-picker option").length === 2, "capability probe fills the model list");
    assert(calls().filter((entry) => entry.action === "start").length === 1 && window.AgentStudioRuntime.ready, "concurrent first-use requests start exactly one engine");
    assert(document.querySelector("#thinking-controls").hidden && !document.querySelector(".composer-permission .picker-trigger").disabled,
      "Agent controls are exposed through the toolbar while their state fields stay hidden");
    assert(document.querySelectorAll("#effort-select option").length === 3, "the effort ladder follows the selected model and preserves Agent defaults");
    assert(document.querySelectorAll("#thinking-controls [data-setting]").length === 2, "fast and independent plan toggles are offered");
    assert(document.querySelectorAll("#home-mode-picker option").length === 3, "permission choices come from the agent with a default option");
    assert(!homePermission.disabled && homePermission.options.length === 3 &&
      Math.abs(permissionPicker.getBoundingClientRect().width - permissionWidth) <= 1,
      'capability discovery enables the permission picker without changing its width');
    assert(document.querySelector("#recent-list").textContent.includes("昨天的会话"), "session list shows the engine title");
    const agents = document.querySelectorAll("#agent-picker option");
    assert(agents.length === 3, "agent picker lists every builtin agent");
    assert(agents[2].disabled && agents[2].textContent.includes("未连接"), "an agent without a chat adapter is shown as unavailable");
    assert(document.querySelector("#agent-picker").value === "cfg-1", "Codex is the selected agent");
    const projectBeforeNotes=document.querySelector('#project-picker').value,draftBeforeNotes=document.querySelector('#prompt').value,sendsBeforeNotes=calls().filter(row=>row.action==='chatSend').length;
    window.AgentStudioRuntime.open('projects');await waitFor(()=>document.querySelector('#runtime-dialog [data-project-context]'),'project management exposes shared notes beside its project');
    const projectInput = document.querySelector('#engine-project-path').getBoundingClientRect();
    const addProject = document.querySelector('#engine-project-form button').getBoundingClientRect();
    assert(projectInput.width >= 220 && projectInput.right < addProject.left && Math.abs(projectInput.top - addProject.top) <= 2,
      'the project path has room for a directory and shares a line with submit');
    document.querySelector('#runtime-dialog [data-project-context]').click();await waitFor(()=>document.querySelector('#project-context-dialog').open&&document.querySelector('#project-context-dialog textarea:not(:disabled)'),'shared project notes open from the project management page');
    assert(document.querySelector('#project-context-dialog textarea').value!==undefined&&document.querySelector('#project-picker').value===projectBeforeNotes&&document.querySelector('#prompt').value===draftBeforeNotes&&calls().filter(row=>row.action==='chatSend').length===sendsBeforeNotes,'opening shared notes preserves project selection and chat draft without dispatch');
    document.querySelector('#project-context-dialog [data-project-context-close]').click();window.AgentStudioRuntime.close();

    const sidebarWidth = document.querySelector(".sidebar").getBoundingClientRect().width;
    document.querySelector("#sidebar-toggle").click();
    assert(document.querySelector(".sidebar").getBoundingClientRect().width < sidebarWidth && document.querySelector("#sidebar-toggle").getAttribute("aria-expanded") === "false", "collapsing the sidebar gives space back to the workspace");
    document.querySelector("#sidebar-toggle").click();
    const settingsButton = document.querySelector('#runtime-open');
    settingsButton.focus();
    settingsButton.click();
    const settingsModal = document.querySelector('#runtime-dialog');
    assert(settingsModal.matches('dialog:modal') && document.activeElement.matches('[data-settings-tab="general"]') &&
      settingsModal.querySelectorAll('[data-settings-tab]').length === 4 && !settingsModal.querySelector('.settings-heading'),
      'settings opens one modal with four categories in a single header');
    const modalPrompt = document.querySelector('#prompt');
    modalPrompt.focus();
    assert(settingsModal.contains(document.activeElement), 'keyboard focus remains inside settings while the background is inert');
    settingsModal.dispatchEvent(new Event('cancel', { cancelable: true }));
    assert(settingsModal.hidden && !settingsModal.open && document.activeElement === settingsButton, 'cancel dismisses settings and restores the invoking control');
    window.AgentStudioRuntime.open();
    const themeRadio=value=>document.querySelector('#pref-theme input[value="'+value+'"]');
    themeRadio('light').click();
    themeRadio('dark').click();
    assert(document.documentElement.dataset.theme==='dark'&&localStorage.getItem('agent-studio-theme')==='dark', 'appearance settings change and persist the actual theme');
    window.AgentStudioRuntime.close();window.AgentStudioRuntime.open();
    assert(themeRadio('dark').checked, 'reopening Settings retains the selected dark appearance');
    themeRadio('system').click();
    assert(document.documentElement.dataset.theme===(matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light')&&localStorage.getItem('agent-studio-theme')==='system', 'system appearance saves the mode and uses the current system color scheme');
    themeRadio('light').click();window.AgentStudioRuntime.close();
    const sessionState = window.AgentStudioSessionState;
    sessionState.togglePin('sess-2');
    sessionState.toggleFavorite('sess-2');
    assert(document.querySelector('.history-group').getAttribute('aria-label') === '置顶' &&
      document.querySelectorAll('[data-session="sess-2"]').length === 1 &&
      document.querySelector('#history-recent [data-session="sess-1"]') && !document.querySelector('#history-favorites'),
      'a pinned and favorite session appears once above regular history without date headers');
    const historyHeading = document.querySelector(".history-heading");
    historyHeading.click();
    assert(historyHeading.nextElementSibling.hidden, "pinned conversations can collapse");
    historyHeading.click();
    sessionState.togglePin('sess-2');
    assert(document.querySelector('#history-favorites [data-session="sess-2"]'), 'removing a pin returns a starred conversation to Favorites');
    sessionState.toggleFavorite('sess-2');
    const workspaceTrigger = document.querySelector(".workbench-project .picker-trigger");
    assert(workspaceTrigger.closest('.composer-toolbar') && !document.querySelector('.brand[href]'),
      'the workspace is available beside send and the app mark does not duplicate New Chat');
    workspaceTrigger.click();
    document.querySelector(".workbench-project [data-value='p-1']").click();
    assert(document.querySelector("#project-picker").value === "p-1" && workspaceTrigger.textContent.includes("项目甲"),
      "choosing a workspace beside send updates the next conversation project");
    workspaceTrigger.click();
    document.querySelector(".workbench-project [data-value='']").click();
    document.querySelector("#prompt").value = "";
    document.querySelector("#prompt").dispatchEvent(new Event("input"));
    assert(document.querySelector("#effort-select").options.length > 1, "the effort picker uses the real Agent controls");
    const modelTrigger = document.querySelector(".model-pill .picker-trigger");
    modelTrigger.click();
    const modelMenu = document.querySelector(".picker-menu-model");
    const modelBounds = modelMenu.getBoundingClientRect();
    assert(modelMenu.querySelectorAll(".picker-menu-item").length === 2 && modelTrigger.getAttribute("aria-expanded") === "true" &&
      modelBounds.left >= 0 && modelBounds.right <= document.documentElement.clientWidth, "one click shows the model choices inside the window");
    document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    assert(document.activeElement.dataset.value === "gpt-6.1-sol", "arrow keys move from search to the first model");
    assert([...document.querySelectorAll(".composer-pickers select")].every((select) => getComputedStyle(select).display === "none" &&
      !select.labels.length && !select.closest("button")), "all composer selects are hidden state with no second native popup or tab stop");
    document.querySelector("[data-picker-agent]").click();
    assert(document.querySelectorAll(".picker-menu").length === 1 &&
      document.querySelector(".picker-menu-agents [data-value='cfg-1']")?.getAttribute("aria-selected") === "true",
      "the same popup switches from model choices to the active Agent");
    document.querySelector(".picker-menu-back").click();
    assert(document.activeElement === document.querySelector("[data-picker-agent]"), "returning from Agent selection restores its menu focus");
    document.querySelector("[data-picker-reasoning]").click();
    const effortItems = [...document.querySelectorAll(".picker-menu .picker-menu-item")];
    document.querySelector(".picker-menu-back").click();
    assert(document.querySelectorAll(".picker-menu").length === 1 && document.activeElement === document.querySelector("[data-picker-reasoning]"),
      "back replaces the current popup and restores focus to the originating action");
    document.activeElement.click();
    const currentEffortItems = [...document.querySelectorAll(".picker-menu .picker-menu-item")];
    const stripCheck = (text) => String(text || "").replace("✓", "");
    assert(stripCheck(effortItems[0]?.textContent) === "默认" && effortItems.length > 1, "the effort submenu shows a localized default and the available ladder");
    const lastEffort = Array.from(document.querySelector("#effort-select").options).at(-1).value;
    const lastLabel = stripCheck(effortItems.at(-1).textContent);
    currentEffortItems.at(-1).click();
    assert(document.querySelector("#effort-select").value === lastEffort, "picking a translated effort drives its native value");
    assert(document.querySelector(".model-pill .picker-effort").textContent === lastLabel && document.activeElement === modelTrigger &&
      !document.querySelector(".picker-menu"), "picking an effort updates the chip, closes the one popup, and restores focus");
    const selectTop = (id) => { const top = document.querySelector("#agent-picker"); top.value = id; top.dispatchEvent(new Event("change", { bubbles: true })); };
    window.__slowConfig = "cfg-2";
    selectTop("cfg-2");
    await waitFor(() => window.__resolveProbe, "a slow first probe is pending");
    selectTop("cfg-1");
    assert(document.querySelector("#agent-picker").value === "cfg-1" && document.querySelectorAll("#model-picker option").length === 2 && document.querySelector("#effort-select"), "switching away from a slow probe immediately restores the selected Agent models and controls");
    assert(calls().filter((entry) => entry.action === "chatRefresh" && entry.payload.configId === "cfg-1").length === 1, "returning to a known Agent does not start another capability probe");
    selectTop("cfg-2");
    assert(calls().filter((entry) => entry.action === "chatRefresh" && entry.payload.configId === "cfg-2").length === 1, "returning to a pending Agent joins its existing probe");
    selectTop("cfg-1");
    window.__resolveProbe();
    await waitFor(() => window.__probeResolved, "the old probe resolves");
    await sleep(60);
    assert(document.querySelector("#agent-picker").value === "cfg-1" && document.querySelector("#agent-picker").value === "cfg-1", "a late probe cannot replace the current Agent selection");
    window.__slowConfig = "";
    selectTop("cfg-2");
    assert(document.querySelectorAll("#model-picker option").length === 2 && calls().filter((entry) => entry.action === "chatRefresh" && entry.payload.configId === "cfg-2").length === 1, "a probe completed in the background is reused on the next switch");
    selectTop("cfg-1");
    const refreshBefore = calls().filter((entry) => entry.action === "chatRefresh").length;
    document.querySelector(".model-pill").click();
    const searchModels = document.querySelector(".picker-menu-search");
    searchModels.value = "no match";
    searchModels.dispatchEvent(new Event("input"));
    assert(!document.querySelector(".picker-menu [role=status]").hidden && !document.querySelector(".picker-menu-item:not([hidden])"),
      "an empty model search has a clear status and no selectable result");
    searchModels.value = "Build Next";
    searchModels.dispatchEvent(new Event("input"));
    window.__nextNativeCatalog = true;
    document.querySelector(".picker-model-refresh").click();
    await waitFor(() => document.querySelector("#model-picker").value === "provider/build-next", "the refreshed native default is selected");
    assert(calls().filter((entry) => entry.action === "chatRefresh").length === refreshBefore + 1 && lastCall("chatRefresh").payload.force === true, "the visible refresh button bypasses saved capabilities");
    assert(document.querySelector(".picker-menu-search").value === "Build Next" &&
      document.querySelector(".picker-menu-item:not([hidden])").textContent.includes("Build Next (Preview)") &&
      !document.querySelector(".picker-menu .picker-menu-header")?.textContent.includes("Magpie"), "the open menu preserves search and reflects the exact provider label and model ID");
    const refreshedSearch = document.querySelector(".picker-menu-search");
    refreshedSearch.value = "provider/build-next";
    refreshedSearch.dispatchEvent(new Event("input"));
    refreshedSearch.focus();
    refreshedSearch.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    assert(document.activeElement.dataset.value === 'provider/build-next', "full provider IDs are searchable and the visible option is reachable by keyboard");
    assert(document.querySelector('#home-mode-picker option[value="ask-once"]') &&
      document.querySelector('#effort-select option[value="focused"]'), "permissions and reasoning changes arrive with the refreshed model list");
    const refreshedPicker = document.querySelector("#model-picker");
    refreshedPicker.value = "plain"; refreshedPicker.dispatchEvent(new Event("change", { bubbles: true }));
    assert(!document.querySelector("#effort-select"), "an explicit empty ladder does not inherit another model's reasoning options");
    window.__failProbeConfigId = "cfg-1";
    document.querySelector(".picker-model-refresh").click();
    await waitFor(() => document.querySelector("#model-status").textContent.includes("显示上次"), "failed refresh is reported");
    assert(refreshedPicker.value === "plain" && refreshedPicker.options.length === 2, "failed refresh keeps the existing catalog and explicit selection");
    window.__nextNativeCatalog = false;
    window.__failProbeConfigId = "";
    const realNow = Date.now;
    try {
      Date.now = () => realNow() + 61000;
      const probesBeforeHide = calls().filter((entry) => entry.action === 'chatRefresh').length;
      window.__hiddenNative = true;
      window.dispatchEvent(new Event("focus"));
      await new Promise((resolve) => setTimeout(resolve, 50));
      assert(calls().filter((entry) => entry.action === 'chatRefresh').length === probesBeforeHide,
        'a hidden native window does not start automatic capabilities probes even when the browser reports focus');
      window.__hiddenNative = false;
      window.dispatchEvent(new Event("focus"));
      await waitFor(() => refreshedPicker.value === "gpt-6.1-sol", "returning to Zettra revalidates the stale catalog");
    } finally { Date.now = realNow; window.__hiddenNative = false; }
    assert(lastCall("chatRefresh").payload.force === true && !refreshedPicker.querySelector('[value="plain"]'), "automatic refresh removes retired models and falls back to the new Agent default");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    const logo = document.querySelector('.sidebar .brand-mark img');
    assert(logo?.complete && logo.naturalWidth > 0 && logo.getBoundingClientRect().width > 0 &&
      !document.querySelector('#home-view img') && document.querySelector('#home-view h1').textContent === '新对话',
      'the original Zettra mark stays in navigation while the home heading introduces the task');
    assert(permissionPicker.closest('.composer-toolbar') && permissionPicker.getBoundingClientRect().height > 0,
      'the new conversation permissions are reachable alongside the other composer settings');
    const draftField = document.querySelector('#prompt');
    const sendColor = () => getComputedStyle(document.querySelector('#action-button')).backgroundColor;
    const emptySendColor = sendColor();
    draftField.value = 'synthetic draft';
    await waitFor(() => sendColor() !== emptySendColor, 'send becomes visually prominent once a draft is present');
    draftField.value = '';
    const composerRect=document.querySelector('#composer-form').getBoundingClientRect(),welcomeRect=document.querySelector('.welcome').getBoundingClientRect(),sendRect=document.querySelector('#action-button').getBoundingClientRect();
    assert(welcomeRect.bottom+16<=composerRect.top&&sendRect.bottom<=innerHeight&&document.documentElement.scrollWidth<=innerWidth, 'the focused welcome and composer keep breathing room without overlap or horizontal overflow '+JSON.stringify({welcome:welcomeRect.toJSON(),composer:composerRect.toJSON(),send:sendRect.toJSON(),width:innerWidth,height:innerHeight,scrollWidth:document.documentElement.scrollWidth}));
    assert(document.querySelector('.sidebar-history').getBoundingClientRect().height>=200, 'removing secondary navigation gives recent conversations a usable pane');

    document.querySelector('[data-session="sess-1"]').click();
    await waitFor(() => document.querySelectorAll("#messages .message").length >= 2, "history renders");
    assert(permissionPicker.getBoundingClientRect().height > 0 && !homePermission.disabled,
      'opening a saved conversation keeps the same permission picker available');
    const chatComposer = document.querySelector('#composer-form').getBoundingClientRect();
    const chatViewport = document.querySelector('#conversation-view');
    const chatScrollbar = chatViewport.offsetWidth - chatViewport.clientWidth;
    const headingBounds = document.querySelector('.conversation-heading').getBoundingClientRect();
    const messageBounds = document.querySelector('#messages').getBoundingClientRect();
    assert(Math.abs(headingBounds.left - chatComposer.left) <= 1 && Math.abs(headingBounds.right - chatComposer.right) <= 1 &&
      Math.abs(messageBounds.left - chatComposer.left) <= 1 && Math.abs(messageBounds.right + chatScrollbar - chatComposer.right) <= 1 &&
      headingBounds.bottom <= chatViewport.getBoundingClientRect().top,
      'conversation heading shares the composer column and stays outside the scrolling messages');
    assert(document.querySelector("#messages").textContent.includes("这是上次的回复"), "history shows the last reply");
    assert(workspaceTrigger.closest('.composer-toolbar') && document.querySelectorAll('#project-picker').length === 1,
      'the same workspace stays beside send on the conversation view');
    const toolbar = document.querySelector('.composer-toolbar');
    assert([...toolbar.querySelectorAll('.picker-trigger, #commands-open, #action-button')].every((control) => {
      const bounds = control.getBoundingClientRect();
      const row = toolbar.getBoundingClientRect();
      return bounds.left >= row.left && bounds.right <= row.right && bounds.height >= 28;
    }), 'workspace, permission, model and send controls fit on the same compact row');
    const latestButton = document.querySelector('#conversation-latest');
    const messages = document.querySelector('#messages');
    messages.style.minHeight = '1100px';
    chatViewport.scrollTop = chatViewport.scrollHeight;
    await waitFor(() => latestButton.hidden, 'the latest-message affordance stays hidden at the bottom');
    chatViewport.scrollTop = 0;
    await waitFor(() => !latestButton.hidden, 'scrolling back reveals the latest-message affordance');
    assert(latestButton.getBoundingClientRect().bottom <= chatComposer.top, 'latest-message navigation does not cover composer controls');
    latestButton.click();
    assert(latestButton.hidden && chatViewport.scrollHeight - chatViewport.clientHeight - chatViewport.scrollTop < 2 &&
      document.activeElement.id === 'prompt', 'returning to the latest message restores the bottom and composer focus');
    messages.style.minHeight = '';
    const conversationMenu = document.querySelector("#conversation-more");
    const conversationActions = () => [...document.querySelectorAll('.row-menu [role="menuitem"]')];
    const chooseConversationAction = (text) => {
      conversationMenu.click();
      const action = conversationActions().find((item) => item.textContent.includes(text));
      assert(action, 'the conversation menu includes ' + text);
      action.click();
    };
    const conversationSearch = document.querySelector("#conversation-search");
    const readsBeforeSearch = calls().filter((row) => row.action === "chatRead").length;
    chooseConversationAction("在对话中查找");
    assert(document.activeElement === conversationSearch && conversationMenu.getAttribute("aria-expanded") === "false", "search closes the menu and focuses the search field");
    conversationSearch.value = "上次";
    conversationSearch.dispatchEvent(new Event("input", { bubbles: true }));
    assert(document.querySelector("#conversation-search-status").textContent === "1 / 2" &&
      document.querySelector(".search-match").dataset.searchTurn === "turn-old", "conversation search locates matches in the loaded messages");
    conversationSearch.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    assert(document.querySelector(".search-match").dataset.searchTurn === "assistant-old" &&
      calls().filter((row) => row.action === "chatRead").length === readsBeforeSearch, "search moves between matches without an extra engine read");
    conversationSearch.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    assert(document.activeElement === conversationMenu && !document.querySelector(".search-match"), "closing search clears its match and restores focus");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "f", ctrlKey: true, bubbles: true, cancelable: true }));
    assert(document.activeElement === conversationSearch, "Ctrl+F opens search without first opening the conversation menu");
    document.querySelector('#conversation-search-close').click();
    conversationMenu.click();
    const menuBounds = document.querySelector('.row-menu').getBoundingClientRect();
    assert(conversationMenu.getAttribute('aria-expanded') === 'true' && document.activeElement === conversationActions()[0] &&
      conversationActions().length === 5 && conversationActions().some((item) => item.textContent.includes('归档会话')) &&
      menuBounds.left >= 0 && menuBounds.right <= innerWidth && menuBounds.bottom <= innerHeight,
      'the unified menu contains history actions, focuses the first item and fits the window');
    document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    assert(document.activeElement === conversationMenu && conversationMenu.getAttribute('aria-expanded') === 'false', 'Esc closes the unified menu and returns focus');
    chooseConversationAction('文件与差异');
    const projectReview = document.querySelector('#project-review');
    await waitFor(() => projectReview.open && projectReview.querySelector('[data-review-changes][aria-pressed="true"]') &&
      projectReview.querySelector('[data-review-file="src/synthetic.js"]'), 'the conversation menu opens its registered project in changes mode');
    assert(lastCall('projectReview').payload.projectId === 'p-1' && projectReview.querySelector('[data-review-copy]').hidden,
      'project review uses the conversation binding and hides file actions until selection');
    projectReview.querySelector('[data-review-file="src/synthetic.js"]').click();
    await waitFor(() => projectReview.querySelector('.review-diff-add')?.textContent.includes('+synthetic change'), 'modified files open a highlighted diff without opening full content first');
    assert(projectReview.querySelector('[data-review-file="src/synthetic.js"][aria-current="true"]') &&
      projectReview.querySelector('.review-diff-remove').textContent.includes('-old line'), 'review identifies the selected file and preserves both sides of its diff');
    window.__holdProjectDiff = true;
    projectReview.querySelector('[data-review-diff]').click();
    await waitFor(() => window.__releaseProjectDiff, 'a pending diff can be interrupted by another file choice');
    projectReview.querySelector('[data-review-file="new-note.txt"]').click();
    await waitFor(() => projectReview.querySelector('#review-content').textContent.includes('synthetic file content'), 'untracked files open content directly');
    window.__holdProjectDiff = false;
    window.__releaseProjectDiff();
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert(projectReview.querySelector('#review-filename').textContent === 'new-note.txt' &&
      !projectReview.querySelector('.review-diff-add'), 'a late diff cannot overwrite the newly selected file');
    projectReview.querySelector('[data-review-close]').click();
    assert(document.activeElement === conversationMenu && !projectReview.open, 'closing project review restores focus to the conversation menu');
    const archivedTools = document.querySelector('[data-tool-turn="assistant-old"]');
    assert(!archivedTools.open && archivedTools.querySelectorAll('li').length === 2 && archivedTools.querySelector('summary').textContent.includes('1 项失败'), 'history groups completed tool records and shows a failure in the collapsed summary');
    archivedTools.querySelector('summary').click();
    assert(archivedTools.open && archivedTools.querySelector('li').textContent.includes('reference.md') && archivedTools.scrollWidth <= archivedTools.clientWidth + 1 && !archivedTools.querySelector('img'), 'opening tool activity reveals complete escaped titles and wraps long paths');
    const historyPrompt = document.querySelector('[data-search-turn="turn-old"]');
    assert(historyPrompt.querySelector('.message-time [data-copy-turn]') && !historyPrompt.querySelector('.prompt-bubble button'), 'historical prompts without timestamps still have a copy control outside the bubble');
    assert(!document.querySelector("#agent-picker").disabled, "an open conversation can select the next Agent without changing its project");
    assert(document.querySelector("#messages .stream-caret") === null, "finished history has no streaming caret");
    assert(document.querySelector("#project-picker").value === "p-1", "opening history restores its registered project");
    assert(document.querySelector("#project-picker").disabled && workspaceTrigger.disabled &&
      workspaceTrigger.textContent.includes("项目甲"), "an existing session shows its assigned workspace without changing it");
    const chatReference = document.querySelector('[data-chat-project-context="turn-old"]'); assert(chatReference?.closest('.message.user .message-time'), 'historical messages expose their frozen project version with the user message');
    chatReference.click(); const chatReferenceDialog = document.querySelector('#project-context-dialog');
    assert(chatReferenceDialog.open && chatReferenceDialog.textContent.includes('HISTORICAL_CHAT_CONTEXT') && !chatReferenceDialog.querySelector('textarea') && !chatReferenceDialog.querySelector('img'), 'historical project references are read-only escaped snapshots');
    chatReferenceDialog.querySelector('[data-project-context-close]').click();
    document.querySelector("#load-history").click();
    await waitFor(() => document.querySelector("#messages").textContent.includes("四十条以前"), "older history renders");
    assert(lastCall("chatRead").payload.cursor === "older-page-1", "older history uses the owner's opaque cursor");
    assert(document.querySelectorAll("#messages .message.user").length === 2, "overlapping page entries are not duplicated");
    assert(!document.querySelector("#load-history"), "the beginning of history has no more-pages button");
    assert(document.querySelector('[data-tool-turn="assistant-old"]').open, 'prepending older messages preserves the open tool group');

    const effort = document.querySelector("#effort-select");
    effort.value = "high";
    effort.dispatchEvent(new Event("change", { bubbles: true }));
    const plan = document.querySelector('[data-setting="plan_mode"]');
    plan.checked = true;
    plan.dispatchEvent(new Event("change", { bubbles: true }));
    const permission = document.querySelector(".composer-permission .picker-trigger");
    assert(permission.getBoundingClientRect().width > 0, "permission remains available in the composer for an existing conversation");
    permission.click();
    document.querySelector('.composer-permission [data-value="default"]').click();
    const prompt = document.querySelector("#prompt");
    window.__holdList = true;
    prompt.value = "新问题";
    document.querySelector("#composer-form").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await waitFor(() => document.querySelector("#action-button").dataset.mode === "stop", "send button turns into stop while generating");
    assert(document.querySelector("#action-button").getAttribute("aria-label") === "停止生成", "stop mode is announced for screen readers");
    const sent = lastCall("chatSend");
    assert(sent && sent.payload.text === "新问题", "send carries the typed text");
    assert(sent.payload.configId === "cfg-1", "send carries the selected config");
    assert(sent.payload.settings?.reasoning_effort === "high", "the chosen thinking intensity travels with the turn");
    assert(sent.payload.settings?.plan_mode === true && sent.payload.modeId === "default", "planning and permission remain independent in the dispatched turn");
    assert(sent.payload.projectId === "p-1", "continuing history sends its original project");
    assert(sent.payload.sessionId === "sess-1", "an open session keeps its own id");

    await waitFor(() => document.querySelector(".permission-card"), "permission card appears");
    assert(document.querySelector('.tool-activity > summary').textContent.includes('等待执行') && !document.querySelector('.permission-card').closest('details'), 'pending tool activity shows its status and keeps the approval outside the disclosure');
    assert(document.querySelector('.permission-card').textContent.includes('C:/synthetic/project-marker.txt'), 'permission details show the current target from the real request shape');
    const { renderPermissionDetails } = await import('/message-renderer.js');
    const detail = document.createElement('div');
    const scoped = (scope) => ({ title: 'STALE_TITLE', locations: [{path: 'STALE_PATH'}], permissionRequest: { requestId: 'next', _meta: { lodyPermissionScope: { version: 1, requestId: 'next', ...scope } } } });
    detail.innerHTML = renderPermissionDetails(scoped({kind: 'edit', toolName: '<img src=x onerror=alert(1)>', title: 'CURRENT_TITLE <script>alert(1)</script>', locations:[{path:'C:/项目/<目标>.json'}]}));
    assert(detail.textContent.includes('CURRENT_TITLE') && detail.textContent.includes('C:/项目/<目标>.json') && !detail.textContent.includes('STALE_'), 'new permission details use current fields even when stored tool fields are older');
    assert(!detail.querySelector('img,script,a'), 'permission names, descriptions and paths render as literal text without active content');
    detail.innerHTML = renderPermissionDetails(scoped({toolName:'mcp__agentstudio__session_history',historyRead:{sessionId:'OWNED_SESSION',limit:5}}));
    assert(detail.textContent.includes('读取会话历史') && detail.textContent.includes('OWNED_SESSION') && detail.textContent.includes('5'), 'history permission identifies its target session and page limit');
    for (const scope of [{version:2}, {requestId:'old'}]) {
      detail.innerHTML = renderPermissionDetails(scoped(scope));
      assert(detail.textContent.includes('未提供本次操作详情') && !detail.textContent.includes('STALE_'), 'unknown or stale permission evidence cannot display old tool details');
    }
    detail.innerHTML = renderPermissionDetails({title:'STALE_TITLE',permissionRequest:{requestId:'legacy'}});
    assert(detail.textContent.includes('未提供本次操作详情'), 'legacy requests remain answerable while missing current details are explicit');
    detail.innerHTML = renderPermissionDetails(scoped({kind:{toString:0},title:'X'.repeat(600)}));
    assert(detail.textContent.includes('说明（已截断）') && detail.textContent.includes('X'.repeat(512)) && !detail.textContent.includes('X'.repeat(513)), 'long descriptions are bounded and labelled instead of overflowing or pretending complete');
    detail.innerHTML = renderPermissionDetails(scoped({kind:'edit',locations:[{path:'C:/项目/'+ '长目标'.repeat(300) +'.json'}]}));
    document.querySelector('.permission-card').append(detail);
    const wrapped = detail.querySelector('.permission-details');
    assert(wrapped.scrollWidth <= wrapped.clientWidth + 1 && detail.textContent.includes('长目标'.repeat(300)), 'full long target paths wrap inside the card instead of horizontal overflow or hidden suffixes');
    detail.remove();
    window.__permissionOverride = {type:'tool_call',toolCallId:'tool-1',title:'STALE_TITLE',kind:'read',permissionRequest:{
      requestId:'req-2', options:[{optionId:'allow_once',kind:'allow_once',name:'仅允许这次'},{optionId:'deny',kind:'reject_once',name:'拒绝'}],
      _meta:{lodyPermissionScope:{version:1,requestId:'req-2',kind:'edit',title:'CURRENT_SECOND_REQUEST',locations:[{path:'C:/synthetic/next-target.json'}]}}
    }};
    await waitFor(() => document.querySelector('.permission-card')?.dataset.request === 'req-2', 'a new request on the same tool replaces its displayed permission card');
    assert(document.querySelector('.permission-card').textContent.includes('CURRENT_SECOND_REQUEST') && !document.querySelector('.permission-card').textContent.includes('STALE_TITLE'), 'the replacement card displays the new request details');
    assert(window.__holdList && window.__releaseList, "streaming and tool permissions render while sidebar history remains pending");
    window.__releaseList();
    const options = document.querySelectorAll(".permission-card [data-option]");
    assert(options.length === 2, "permission card lists every offered option");
    assert(document.querySelector(".permission-card [data-primary='true']").dataset.option === "allow_once", "one-shot grant is the primary action");
    assert(document.querySelector("#messages .stream-caret") !== null, "streaming caret shows while unfinished");
    options[0].click();
    await waitFor(() => lastCall("chatPermission"), "permission answered through the bridge");
    assert(lastCall("chatPermission").payload.optionId === "allow_once", "permission answer carries the chosen option id");
    assert(lastCall('chatPermission').payload.requestId === 'req-2', 'permission answer carries the displayed request identity after replacement');

    window.__finishTurn();
    await waitFor(() => document.querySelector("#action-button").dataset.mode === "send", "button returns to send when the turn ends");
    await waitFor(() => document.querySelector("#messages").textContent.includes("STUDIO_TEST"), "final reply renders");
    assert(document.querySelector("#messages .stream-caret") === null, "caret disappears when the turn finishes");
    const model = document.querySelector("#model-picker");
    model.value = "gpt-6.1-mini";
    model.dispatchEvent(new Event("change", { bubbles: true }));
    assert(document.querySelectorAll("#effort-select option").length === 2 && document.querySelector("#effort-select").value === "", "changing model rebuilds its own effort ladder without inventing a selection");
    assert(!document.querySelector('[data-setting="plan_mode"]').checked, "model-dependent settings reset when switching models");

    document.querySelector("#project-picker").value = "p-1";
    document.querySelector("#project-picker").dispatchEvent(new Event("change"));
    prompt.value = "带项目的问题";
    document.querySelector("#composer-form").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await waitFor(() => calls().filter((entry) => entry.action === "chatSend").length === 2, "second send dispatched");
    assert(lastCall("chatSend").payload.projectId === "p-1", "chosen project is sent with the next turn");
    assert(!lastCall("chatSend").payload.settings, "a stale high effort is never carried into the next model");
    await waitFor(() => document.querySelector("#action-button").dataset.mode === "stop", "button returns to stop for the second turn");
    document.querySelector("#action-button").click();
    await waitFor(() => lastCall("chatCancel"), "the same button reaches the bridge for stop");
    assert(lastCall("chatCancel").payload.sessionId === "sess-1", "stop names the active session");
    await waitFor(() => document.querySelector(".stopped-note"), "a canceled turn says it was stopped");
    assert(document.querySelector(".stopped-note").textContent.includes("已停止"), "the stopped note is explicit");

    document.querySelector('[data-session="sess-2"]').click();
    await waitFor(() => document.querySelector(".error-note"), "a failed turn shows the engine reason");
    assert(document.querySelector(".error-note").textContent.includes("usage limit"), "the provider reason is shown verbatim");
    assert(document.querySelector(".stream-caret") === null, "a failed turn is not rendered as generating");
    assert(document.querySelector("#messages").textContent.includes("Selected model rejected <script>injection</script>") && !document.querySelector("#messages script"), "rejected Agent settings are visible and escaped");

    window.__failSend = true;
    const before = calls().filter((entry) => entry.action === "chatSend").length;
    prompt.value = "会失败的一条";
    document.querySelector("#composer-form").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await waitFor(() => document.querySelector("[data-check-receipt]:not(:disabled)") && document.querySelector(".receipt-note").textContent.includes("不要重复发送"), "an unknown send result explains what to do");
    await sleep(1200);
    assert(calls().filter((entry) => entry.action === "chatSend").length === before + 1, "an unknown send result is never retried automatically");
    window.__failSend = false;

    assert(document.querySelector('#update-open').hidden, 'the update shortcut starts hidden');
    const savedUpdateSource = window.__updateSettings.endpoint;
    window.__updateSettings.available = { version: '1.14.0', notes: '<img src=x> GitHub notes', installable: false, releasePage: true };
    window.__emitDesktop('zettra:update', structuredClone(window.__updateSettings));
    await waitFor(() => !document.querySelector('#update-open').hidden, 'a background update reaches the sidebar');
    assert(document.querySelector('#update-open').textContent.includes('1.14.0'), 'the sidebar names the new release');
    window.__emitDesktop('desktop:open-notice', { kind:'update' });
    await waitFor(() => document.querySelector('#update-settings input[name="automatic"]:enabled'), 'a desktop update notification opens software update settings');
    assert(!document.querySelector('[data-update-action="install"]') && document.querySelector('#update-settings').textContent.includes('<img src=x> GitHub notes'), 'release-only updates show escaped notes and no install action');
    document.querySelector('[data-update-action="openRelease"]').click();
    await waitFor(() => window.__updateRelease?.payload === null, 'opening GitHub uses the native release identity');
    await waitFor(() => document.querySelector('#update-settings input[name="automatic"]:enabled'), 'update settings remain usable after opening a release');
    document.querySelector('#update-settings [name="automatic"]').click();
    await waitFor(() => window.__updateSettings.automatic === false && !document.querySelector('[data-update-action="check"]').disabled, 'the automatic check switch saves immediately and leaves manual checking enabled');
    assert(window.__updateSettings.endpoint === savedUpdateSource, 'toggling automatic checks preserves the configured signed feed');
    document.querySelector('[data-update-action="check"]').click();
    await waitFor(() => document.querySelector('[data-update-action="install"]'), 'checking exposes the available version');
    // notes 文本经 escape 渲染（探针已验证 textContent 转义）；断言收敛到文本出现。
    assert(document.querySelector('#update-settings').textContent.includes('<img src=x> release notes'), 'update notes render as plain text');
    document.querySelector('[data-update-action="install"]').click();
    await waitFor(() => window.__updateInstall?.payload === null, 'installation uses the native updater and sends no renderer-provided installer');
    // 引擎已彻底隐形：设置页不再渲染引擎控件，生命周期改由运行时 API 验证。
    assert(!document.querySelector('#settings-engine') && !document.querySelector('[data-engine="stop"]') && !document.querySelector('[data-engine="start"]') && !document.querySelector('[data-engine="refresh"]'), 'general settings render no engine controls');
    await window.AgentStudioRuntime.stop();
    await waitFor(() => document.documentElement.dataset.runtimeState === "stopped", "the runtime API stop stays stopped");
    assert(!window.AgentStudioRuntime.ready && document.documentElement.dataset.runtimeState === "stopped", "the home page and settings share the stop state");
    window.__failStart = true;
    await window.AgentStudioRuntime.start().catch(() => {});
    await waitFor(() => document.documentElement.dataset.runtimeState === "failed", "a real startup failure is visible");
    assert(document.querySelector("#runtime-dialog").innerText.includes("连接中断"), "settings show an actionable connection failure");
    const callout = document.querySelector(".engine-callout").textContent;
    assert(callout.includes("连接中断") && /ZT-\d+/.test(callout) && !/lody|ENOENT/i.test(callout), "the home error identifies the incident without exposing the transport");
    const support = document.querySelector("#settings-support");
    assert(support && !support.open && !/lody/i.test(document.querySelector("#runtime-dialog").innerText), "ordinary settings use product branding");
    support.querySelector("summary").click();
    assert(support.open && support.innerText.includes("后台服务") && /ZT-\d+.*CONNECTION_LOST/.test(support.innerText) &&
      !/lody|ECONNREFUSED/i.test(support.innerText), "expanded diagnostics retain the reference and error code with a neutral service label");
    support.querySelector('[data-license-folder="notices"]').click();
    support.querySelector('[data-license-folder="runtime"]').click();
    await waitFor(() => window.__openedLicenseFolders?.join(",") === "notices,runtime", "both open-source license folders remain available from settings");
    window.__failStart = false;
    const beforeRetry = calls().length;
    await window.AgentStudioRuntime.start();
    await waitFor(() => window.AgentStudioRuntime.ready, "retry returns both surfaces to ready");
    assert(calls().slice(beforeRetry, beforeRetry + 2).map((entry) => entry.action).join(",") === "stop,start", "retry drains the failed owner before retrying");
    document.querySelector('[data-settings-tab="agents"]').click();
    document.querySelector('[data-settings-tab="agents"]').click();
    await waitFor(() => !document.querySelector('[data-settings-refresh]').disabled, "the settings page reads model sources");
    await waitFor(() => {
      const dialog = document.querySelector('#runtime-dialog');
      const panel = dialog.getBoundingClientRect();
      return dialog.matches('dialog:modal') && panel.width <= innerWidth - 40 && panel.height < innerHeight &&
        Math.abs(panel.left + panel.width / 2 - innerWidth / 2) < 2 &&
        Math.abs(panel.top + panel.height / 2 - innerHeight / 2) < 2;
    }, 'settings stays centered in a native modal layer');
    assert(!document.querySelector("#top-agent-picker") && !document.querySelector("#engine-badge") && !document.querySelector(".composer-caption"), "the duplicate picker and persistent microcopy are removed");
    assert(document.querySelector(".settings-source-list").textContent.includes("未在 Magpie 中配置"), "unconfigured Codex gateway models are not presented as configured models");
    assert(!window.__magpieOpened, "viewing model sources does not launch the Magpie manager");
    document.querySelector('#magpie-providers').click();
    await waitFor(() => window.__magpieOpened?.gateway === 'http://127.0.0.1:3425' && !document.querySelector('#magpie-providers').disabled, "the provider manager receives only the current gateway on explicit click");
    assert(!lastCall('chatMagpie'), "opening the provider manager does not synchronize or save model configuration");
    assert([...document.querySelectorAll("#engine-agent-form select option")].map((option) => option.value).join(",") === "zcode,deepseek,codex,qoder", "the main presets contain exactly the four requested Agents");
    assert(!lastCall("chatConnectAgent"), "opening the panel installs or connects no Agent");
    window.__holdConnect = true; window.__slowConfig = 'cfg-zcode';
    document.querySelector('[data-preset="zcode"]').click();
    await waitFor(() => window.__releaseConnect, 'the row connect button starts an actual connection request');
    assert(document.querySelector('[data-preset="zcode"]').disabled && document.querySelector('#runtime-dialog').textContent.includes('正在连接'), 'row connection immediately reports pending state');
    document.querySelector('[data-preset="zcode"]').click();
    window.__releaseConnect();
    await waitFor(() => document.querySelector('#runtime-dialog').textContent.includes('正在检测模型'), 'saving a connection does not claim it is ready before probing');
    document.querySelector('[data-settings-tab="general"]').click();
    assert(!document.querySelector('.settings-close').disabled, 'a pending Agent probe leaves the settings panel operable');
    document.querySelector('[data-settings-tab="projects"]').click();
    assert(document.querySelector('[data-settings-tab="projects"]').getAttribute('aria-current') === 'page', 'project navigation remains available while an Agent probe is pending');
    document.querySelector('[data-settings-tab="agents"]').click();
    window.__resolveProbe(); window.__slowConfig = null;
    await waitFor(() => !document.querySelector('[data-preset="zcode"]').disabled, 'a completed probe releases the connection controls');
    assert(document.querySelector('#runtime-dialog').textContent.includes('ZCode 能力已读取') && document.querySelector('#agent-picker option[value="cfg-zcode"]'), 'row connection adds a usable Agent to the ordinary picker');
    document.querySelector("#settings-agent-path summary").click();
    const preset = document.querySelector("#engine-agent-form");
    preset.elements.executable.value = "C:/Program Files/ZCode/resources/glm/zcode.cjs";
    preset.requestSubmit();
    await waitFor(() => lastCall("chatConnectAgent") && !document.querySelector("#engine-agent-form button").disabled, "an explicit preset action reaches the bridge");
    assert(lastCall("chatConnectAgent").payload.preset === "zcode" && lastCall("chatConnectAgent").payload.executable.includes("Program Files"), "the selected local program path is preserved");
    let retryForm = document.querySelector("#engine-agent-form");
    retryForm.elements.preset.value = "qoder";
    retryForm.elements.preset.dispatchEvent(new Event("change", { bubbles: true }));
    retryForm = document.querySelector("#engine-agent-form");
    retryForm.elements.executable.value = "C:/Qoder/qoderclicn.exe";
    window.__failConnect = true;
    retryForm.requestSubmit();
    await waitFor(() => document.querySelector("#runtime-dialog").textContent.includes("connection timeout fixture") && !document.querySelector("#engine-agent-form button").disabled, "an unavailable preset reports its actual error");
    assert(document.querySelector("#engine-agent-form").elements.preset.value === "qoder" && document.querySelector("#engine-agent-form").elements.executable.value === "C:/Qoder/qoderclicn.exe", "a failed connection retains the selected Agent and program draft");
    await sleep(200);
    assert(calls().filter((entry) => entry.action === "chatConnectAgent").length === 3, "a failed connection is not retried automatically");
    window.__failConnect = false;
    window.AgentStudioRuntime.open('extensions');
    assert(!document.querySelector('#settings-directory').open, 'the Agent directory starts collapsed');
    document.querySelector('#settings-directory').open = true;
    await waitFor(() => document.querySelectorAll('[data-directory-agent]').length === 3, 'the optional Agent directory loads without installing its entries');
    assert(document.querySelector('[data-directory-agent="registry:unix-only"]').disabled && !lastCall('chatAddAgent'), 'unsupported platforms are visible and directory browsing starts no Agent');
    const search = document.querySelector('#agent-directory-search'); search.focus(); search.value = 'Gemini'; search.dispatchEvent(new Event('input', { bubbles: true }));
    assert(document.activeElement === search && document.querySelectorAll('[data-directory-agent]').length === 1, 'directory search filters in place without losing keyboard focus');
    document.querySelector('[data-directory-agent="registry:gemini"]').click();
    await waitFor(() => document.querySelector('#runtime-dialog').textContent.includes('Gemini CLI 能力已读取'), 'a catalog entry connects and probes without entering a command');
    assert(lastCall('chatAddAgent').payload.cliType === 'registry' && lastCall('chatAddAgent').payload.agentType === 'gemini' && !lastCall('chatAddAgent').payload.customAcp, 'the catalog sends a validated Agent ID rather than an arbitrary launcher');
    window.AgentStudioRuntime.close();
    const defaultPicker = document.querySelector('#agent-picker'); defaultPicker.value = 'cfg-extension-gemini'; defaultPicker.dispatchEvent(new Event('change', { bubbles: true }));
    await waitFor(() => document.querySelector('#model-status').textContent.includes('默认模型'), 'a successful empty catalog completes capability verification');
    assert(document.querySelector('#model-picker').value === '' && document.querySelector('#model-status').textContent.includes('默认模型'), 'Agents without a model catalog retain their native default instead of inventing a model ID');
    defaultPicker.value = 'cfg-1'; defaultPicker.dispatchEvent(new Event('change', { bubbles: true }));
    window.AgentStudioRuntime.open('extensions');
    document.querySelector('#settings-directory').open = true;
    const agentSearch = document.querySelector('#agent-directory-search'); agentSearch.value = 'claude'; agentSearch.dispatchEvent(new Event('input', { bubbles: true }));
    window.__authConfigId = 'cfg-extension-claude';
    document.querySelector('[data-directory-agent="builtin:claude"]').click();
    await waitFor(() => !document.querySelector('[data-directory-agent="builtin:claude"]').disabled, 'an authentication-required result releases the connection controls');
    assert(document.querySelector('#agent-directory-list').textContent.includes('需要登录') && document.querySelector('#runtime-dialog').textContent.includes('原软件完成登录'), 'authentication is shown as a login requirement rather than a successful connection');
    window.__authConfigId = null; window.__failProbeConfigId = 'cfg-extension-claude';
    document.querySelector('[data-directory-agent="builtin:claude"]').click();
    await waitFor(() => document.querySelector('#runtime-dialog').textContent.includes('fixture probe failure'), 'a saved Agent with a failed probe reports its connection failure');
    assert(document.querySelector('#agent-directory-search').value === 'claude' && document.querySelector('#agent-directory-list').textContent.includes('连接失败'), 'a failed probe retains the directory search and exposes retry');
    window.__failProbeConfigId = null;
    document.querySelector('[data-directory-agent="builtin:claude"]').click();
    await waitFor(() => document.querySelector('#runtime-dialog').textContent.includes('Claude Code 能力已读取'), 'an explicit retry can make the existing saved Agent ready');
    document.querySelector("#settings-acp summary").click();
    const extension = document.querySelector("#engine-extension-form");
    extension.elements.name.value = "我的 Agent";
    extension.elements.command.value = "C:/Tools/my agent.exe";
    extension.elements.args.value = "invalid JSON";
    const addsBeforeInvalid = calls().filter((row) => row.action === 'chatAddAgent').length;
    extension.requestSubmit();
    assert(calls().filter((row) => row.action === 'chatAddAgent').length === addsBeforeInvalid && extension.elements.args.value === "invalid JSON", "invalid extension JSON keeps the draft and starts no program");
    extension.elements.args.value = '["--acp","two words"]';
    extension.elements.env.value = '{"TEST":"ok"}';
    extension.requestSubmit();
    await waitFor(() => lastCall("chatAddAgent") && !document.querySelector("#engine-extension-form button").disabled, "an ACP extension is saved only after explicit submission");
    assert(lastCall("chatAddAgent").payload.customAcp.args[1] === "two words" && lastCall("chatAddAgent").payload.env.TEST === "ok", "extension arguments and environment remain structured data");
    window.AgentStudioRuntime.close();
    document.querySelector('[data-session="sess-1"]').click();
    await waitFor(() => document.querySelector('#conversation-title').textContent === '新问题' && document.querySelector('#action-button').dataset.mode === 'send', 'a settled conversation allows inline Agent selection');
    conversationMenu.click();
    assert(conversationActions().some((item) => item.textContent.includes('交接给另一位 Agent')) &&
      !document.querySelector('#handoff-dialog').open, 'a settled conversation offers optional handoff in the conversation menu');
    conversationMenu.click();
    const beforeSwitchSends = calls().filter((row) => row.action === 'chatSend').length;
    const beforeSwitchUsers = document.querySelectorAll('#messages .message.user').length;
    const beforeSwitchToast = document.querySelector('#toast').textContent;
    const inlineAgent = document.querySelector('#agent-picker');
    prompt.value = '从当前项目继续'; inlineAgent.value = 'cfg-2'; inlineAgent.dispatchEvent(new Event('change', { bubbles: true }));
    await waitFor(() => inlineAgent.value === 'cfg-2' && document.querySelector('#model-picker').value, 'switching immediately adopts the target Agent model catalog');
    assert(document.querySelector('#model-picker').value === 'gpt-6.1-mini', 'a native Agent default is selected even when it is not the first catalog entry');
    assert(document.querySelector('#toast').textContent === beforeSwitchToast, 'an idle Agent selection adds no obstructive confirmation toast');
    assert(prompt.value === '从当前项目继续' && document.querySelector('#project-picker').value === 'p-1', 'inline selection keeps the draft and original project');
    assert(calls().filter((row) => row.action === 'chatSend').length === beforeSwitchSends && !lastCall('chatHandoff'), 'selection alone starts no model turn and requires no manual summary');
    const taskDialog = document.querySelector('#task-context-dialog');
    document.querySelector('#commands-open').click();
    document.querySelector('#command-menu [data-compose-action="notes"]').click();
    await waitFor(() => taskDialog.open && !document.querySelector('#task-context-save').disabled, 'task agreements can open in the active conversation');
    document.querySelector('#task-context-preview summary').click();
    await waitFor(() => document.querySelector('#task-context-excerpts').textContent.includes('上次已核对'), 'handoff preview reads selected historical excerpts');
    assert(lastCall('chatContextPreview').payload.text === prompt.value && !window.__taskPreviewScript && !taskDialog.querySelector('script'), 'preview uses the current draft and displays excerpts as plain text');
    document.querySelector('#task-context-text').value = '先核对来源';
    document.querySelector('#task-context-form').requestSubmit();
    await waitFor(() => !taskDialog.open, 'saving the agreement returns to the existing draft');
    assert(lastCall('taskContext').payload.sessionId === 'sess-1' && lastCall('taskContext').payload.text === '先核对来源' && calls().filter((row) => row.action === 'chatSend').length === beforeSwitchSends, 'saving targets only the active conversation and dispatches no model');
    document.querySelector('#composer-form').requestSubmit();
    await waitFor(() => lastCall('chatSend')?.payload.configId === 'cfg-2', 'the next normal send uses the selected Agent');
    assert(lastCall('chatSend').payload.sessionId === 'sess-1' && lastCall('chatSend').payload.projectId === 'p-1', 'switching sends into the same conversation and project');
    await waitFor(() => [...document.querySelectorAll('#messages .message.assistant')].some((row) => row.textContent.includes('Qoder CN') || row.querySelector('.stream-caret')), 'the next Agent reply renders in the conversation');
    assert(document.querySelectorAll('#messages .message.user').length > beforeSwitchUsers, 'loaded history remains visible when the next Agent replies');
    assert(lastCall('chatSend').payload.text === '从当前项目继续' && !lastCall('chatSend').payload.context, 'the UI sends the real user request and lets the owner prepare shared context');
    const cancellations = calls().filter((row) => row.action === 'chatCancel').length;
    const assistantsBefore = document.querySelectorAll('#messages .message.assistant').length;
    inlineAgent.value = 'cfg-1'; inlineAgent.dispatchEvent(new Event('change', { bubbles: true }));
    assert(inlineAgent.value === 'cfg-1' && document.querySelector('#action-button').dataset.mode === 'stop' && calls().filter((row) => row.action === 'chatCancel').length === cancellations, 'choosing the next Agent does not cancel a running task');
    assert(document.querySelectorAll('#messages .message.assistant').length === assistantsBefore, 'selecting another Agent does not relabel the running reply');
    window.__finishTurn();
    await waitFor(() => document.querySelector('#action-button').dataset.mode === 'send', 'the original Agent completes before another shared turn is sent');
    prompt.value = '切回 Codex 继续'; document.querySelector('#composer-form').requestSubmit();
    await waitFor(() => lastCall('chatSend')?.payload.configId === 'cfg-1', 'switching back keeps the same conversation');
    window.__finishTurn();
    await waitFor(() => document.querySelector('#action-button').dataset.mode === 'send', 'the switched-back Agent settles');
    prompt.value = '交接期间保留草稿';
    const handoff = document.querySelector('#handoff-form');
    chooseConversationAction('交接给另一位 Agent');
    await waitFor(() => handoff.elements.configId.options.length > 1, 'handoff reads the latest conversation before presenting targets');
    assert(!lastCall('chatHandoff') && ![...handoff.elements.configId.options].some((option) => option.value === 'cfg-1'), 'opening the handoff sends no request and excludes the current Agent');
    assert(handoff.elements.context.value.includes('synthetic-verified') && !handoff.elements.context.readOnly, 'the engine-sourced handoff suggestion is editable before explicit confirmation');
    const handoffBounds = document.querySelector('#handoff-dialog').getBoundingClientRect();
    const handoffFooter = document.querySelector('#handoff-submit').getBoundingClientRect();
    assert(handoffBounds.left >= 0 && handoffBounds.right <= innerWidth && handoffFooter.bottom <= innerHeight, 'handoff review and confirmation fit the supported window');
    handoff.elements.configId.value = 'cfg-2';
    handoff.elements.configId.dispatchEvent(new Event('change', { bubbles: true }));
    handoff.elements.context.value = '已确认的交接摘要';
    window.__interruptHandoff = true;
    handoff.requestSubmit();
    await waitFor(() => document.querySelector('#handoff-submit').textContent === '继续交接' && !document.querySelector('#handoff-submit').disabled, 'a durable interrupted handoff exposes its continuation');
    const confirmedHandoff = lastCall('chatHandoff').payload;
    assert(confirmedHandoff.sessionId === 'sess-1' && confirmedHandoff.expectedLastTurnId && confirmedHandoff.context === '已确认的交接摘要', 'confirmation binds the reviewed text and exact source history');
    assert(document.querySelector('#handoff-fields').disabled && prompt.value === '交接期间保留草稿', 'pending handoff protects the confirmed summary and preserves the composer draft');
    document.querySelector('#handoff-close').click();
    chooseConversationAction('继续交接');
    await waitFor(() => !document.querySelector('#handoff-submit').disabled && document.querySelector('#handoff-submit').textContent === '继续交接', 'reopening reads the persisted continuation');
    handoff.requestSubmit();
    await waitFor(() => !document.querySelector('#handoff-dialog').open && inlineAgent.value === 'cfg-2', 'handoff resumes in the original conversation with the target Agent');
    const resumedHandoff = lastCall('chatHandoff').payload;
    assert(resumedHandoff.targetSessionId === confirmedHandoff.targetSessionId && !resumedHandoff.turnId && prompt.value === '交接期间保留草稿', 'retry addresses the stored handoff and preserves the composer draft');
    window.__finishTurn();
    await waitFor(() => document.querySelector('#action-button').dataset.mode === 'send', 'the handoff acknowledgment settles');
    window.__delayRead = true;
    document.querySelector('[data-session="sess-1"]').click();
    await waitFor(() => window.__releaseRead, "an old history read is in flight");
    document.querySelector("#new-chat").click();
    window.__releaseRead();
    await sleep(100);
    assert(document.querySelector("#conversation-view").hidden, "a late old-session read cannot replace a new conversation");
    assert(!document.querySelector("#project-picker").disabled, "a new conversation can choose its own project");
    window.__delayRead = false;
    const sendsBeforeLongInput = calls().filter((entry) => entry.action === "chatSend").length;
    prompt.value = "测".repeat(23000);
    document.querySelector("#composer-form").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await waitFor(() => document.querySelector("#toast").textContent.includes("64 KiB"), "oversized UTF-8 input has an actionable error");
    assert(prompt.value.length === 23000 && calls().filter((entry) => entry.action === "chatSend").length === sendsBeforeLongInput, "an oversized draft is preserved without invoking the engine");
    prompt.value = "保留中的草稿";
    window.AgentStudioRuntime.open("agents");
    await waitFor(() => !document.querySelector('[data-settings-refresh]').disabled, "source preview settles before synchronization");
    window.__equalDshModels = true;
    window.__nativeDuplicate = true;
    window.__magpieEmpty = true;
    document.querySelector('#engine-magpie-form').requestSubmit();
    await waitFor(() => lastCall("chatMagpie") && !document.querySelector('#engine-magpie-form button').disabled, "explicit sync creates only configured client connections");
    assert(lastCall("chatMagpie").payload.agents.join(",") === "deepseek", "unconfigured Codex is excluded from Magpie synchronization");
    window.AgentStudioRuntime.close();
    const agentMenuPill = document.querySelector('.picker-select:has(> #agent-picker)');
    const agentMenuTrigger = agentMenuPill.querySelector('.picker-trigger');
    const showAgentChoices = () => {
      agentMenuTrigger.click();
      agentMenuPill.querySelector('[data-picker-agent]').click();
    };
    const dshFamily = () => agentMenuPill.querySelector('.picker-menu [data-connections="DeepSeek Harness"]');
    await waitFor(() => agentMenuPill.querySelector('option[value="cfg-native-dsh"]'), "the native connection enters the refreshed catalog");
    showAgentChoices();
    assert(!agentMenuPill.querySelector('option[value="cfg-magpie-dsh"]') && !dshFamily() &&
      agentMenuPill.querySelector('.picker-menu-item[data-value="cfg-native-dsh"] .picker-menu-item-label')?.textContent === 'DeepSeek Harness',
      'an empty but configured Magpie leaves one direct native Agent option');
    agentMenuTrigger.click();
    window.__magpieEmpty = false;
    delete window.__savedCapabilities?.['cfg-magpie-dsh'];
    window.dispatchEvent(new CustomEvent('agent-studio:providers'));
    await waitFor(() => document.querySelector('#agent-picker option[value="cfg-magpie-dsh"]'), "the synchronized gateway becomes selectable");
    assert(prompt.value === "保留中的草稿", "opening and leaving settings preserves the conversation draft");
    assert(!document.querySelector('#agent-picker option[value="cfg-magpie-codex"]'), "a legacy unconfigured Codex gateway is hidden from new conversations");
    const choose = (id) => { const picker = document.querySelector('#agent-picker'); picker.value = id; picker.dispatchEvent(new Event('change', { bubbles: true })); };
    const nativeDsh = document.querySelector('#agent-picker option[value="cfg-native-dsh"]');
    const gatewayDsh = document.querySelector('#agent-picker option[value="cfg-magpie-dsh"]');
    assert(nativeDsh?.textContent.endsWith('本机') && gatewayDsh?.textContent.endsWith('Magpie'),
      'native and gateway connections with the same Agent name remain independently selectable');
    choose('cfg-1');
    assert([...document.querySelectorAll('#model-picker option')].every((row) => row.value.startsWith('gpt-')), "native Codex keeps its native model list");
    showAgentChoices();
    assert(dshFamily() && [...agentMenuPill.querySelectorAll('.picker-menu-item-label')].filter(row => row.textContent.includes('DeepSeek Harness')).length === 1,
      'equal model catalogs share one visible Agent row');
    dshFamily().click();
    assert(document.querySelector('#agent-picker').value === 'cfg-1' &&
      [...agentMenuPill.querySelectorAll('.picker-menu-item-label')].map(row => row.textContent).join('/') === '本机/Magpie',
      'opening the connection menu changes no selection and lists each source once');
    agentMenuPill.querySelector('.picker-menu-back').click();
    assert(document.activeElement === dshFamily(), 'returning from connections restores focus to the same Agent');
    dshFamily().click();
    agentMenuPill.querySelector('.picker-menu-item[data-value="cfg-native-dsh"]').click();
    await waitFor(() => document.querySelector('#home-mode-picker option[value="native-confirm"]'), 'the native route keeps its own permission catalog');
    assert(agentMenuTrigger.title.includes('DeepSeek Harness · 本机') && agentMenuTrigger.querySelector('.picker-agent').textContent === 'DeepSeek Harness',
      'the toolbar keeps the short Agent label and exposes the selected connection');
    const dshNativeModels = [...document.querySelectorAll('#model-picker option')].map(option => option.value).filter(Boolean);
    const dshModelPicker = document.querySelector('#model-picker');
    dshModelPicker.value = dshNativeModels.at(-1);
    dshModelPicker.dispatchEvent(new Event('change', { bubbles: true }));
    showAgentChoices();
    assert(dshFamily().querySelector('.picker-menu-item-check').textContent === '本机', 'the expanded Agent menu identifies the active connection');
    dshFamily().click();
    agentMenuPill.querySelector('.picker-menu-item[data-value="cfg-native-dsh"]').click();
    assert(dshModelPicker.value === dshNativeModels.at(-1), 'reselecting the current connection keeps the manually selected model');
    showAgentChoices();
    dshFamily().click();
    agentMenuPill.querySelector('.picker-menu-item[data-value="cfg-magpie-dsh"]').click();
    assert(document.querySelector('#agent-picker').value === 'cfg-magpie-dsh' && !document.querySelector('#home-mode-picker option[value="native-confirm"]') &&
      document.activeElement === agentMenuTrigger, 'switching to Magpie changes the actual connection and restores focus without borrowing native permissions');
    await waitFor(() => document.querySelector('#model-picker option')?.value?.includes('/'), "the gateway uses its own client model list: " + [...document.querySelectorAll('#model-picker option')].map(o => (o.value||'').slice(0,44)).join(' || '));
    assert([...document.querySelectorAll('#model-picker option')].map(option => option.value).join() === dshNativeModels.join(),
      'a shared model list still permits selecting each independent connection');
    assert(document.querySelectorAll('#model-picker option').length === 10, 'the picker lists every configured model rather than only the default');
    const modelPicker = document.querySelector('#model-picker'); modelPicker.value = 'trae-cn/deepseek-v4.1-flash-max'; modelPicker.dispatchEvent(new Event('change', { bubbles: true }));
    assert(modelPicker.value === 'trae-cn/deepseek-v4.1-flash-max', 'the final configured model can be selected independently of the first');
    assert([...document.querySelectorAll('#model-picker optgroup')].some(g => g.label === 'Magpie'), "model provenance is visible inside the only composer picker");
    await waitFor(() => !document.querySelector('#refresh-models').disabled, 'the initial Magpie capability check finishes');
    window.__magpieEmpty = true;
    document.querySelector('#refresh-models').click();
    await waitFor(() => agentMenuPill.querySelector('#agent-picker').value === 'cfg-native-dsh', 'a gateway that loses its catalog falls back to the matching native Agent in a draft');
    assert(!agentMenuPill.querySelector('option[value="cfg-magpie-dsh"]') && prompt.value === "保留中的草稿",
      'confirmed model loss clears the stale route without discarding the draft');
    window.dispatchEvent(new CustomEvent('agent-studio:open-session', { detail: 'legacy-magpie' }));
    await waitFor(() => agentMenuPill.querySelector('#agent-picker').value === 'cfg-magpie-dsh' &&
      document.querySelector('#model-picker').textContent.includes('暂无可用模型'), 'legacy Magpie history retains its connection without inventing a default model');
    assert(agentMenuPill.querySelector('option[value="cfg-magpie-dsh"]').disabled, 'the historical unavailable connection cannot be newly selected');
    document.querySelector('#new-chat').click();
    assert(agentMenuPill.querySelector('#agent-picker').value === 'cfg-native-dsh', 'leaving a legacy session restores the usable native entry');
    window.__magpieEmpty = false;
    delete window.__savedCapabilities?.['cfg-magpie-dsh'];
    window.dispatchEvent(new CustomEvent('agent-studio:providers'));
    await waitFor(() => agentMenuPill.querySelector('option[value="cfg-magpie-dsh"]'), 'a populated gateway can return after revalidation');
    choose('cfg-1');
    window.__equalDshModels = false;
    delete window.__savedCapabilities['cfg-native-dsh'];
    assert([...document.querySelectorAll('#model-picker option')].every((row) => row.value.startsWith('gpt-')), "returning from Magpie immediately restores native Codex models");
    document.querySelector('#new-chat').click();
    const picker = document.querySelector('#agent-picker'); picker.value = 'cfg-1'; picker.dispatchEvent(new Event('change', { bubbles: true }));
    window.AgentStudioCommands.invalidate('cfg-1');
    window.__holdCommandCatalog = true;
    prompt.value = '/'; prompt.dispatchEvent(new Event('input', { bubbles: true }));
    await waitFor(() => window.__releaseCommandCatalog, 'command lookup has started');
    modelTrigger.click();
    window.__holdCommandCatalog = false;
    window.__releaseCommandCatalog();
    await Promise.resolve();
    await sleep(0);
    assert(document.querySelector('#command-menu').hidden && document.querySelector('.model-pill .picker-menu'),
      'a late command catalog cannot reopen the dismissed palette over the model picker');
    document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    prompt.value = '/'; prompt.dispatchEvent(new Event('input', { bubbles: true }));
    await waitFor(() => !document.querySelector('#command-menu').hidden && document.querySelector('#command-menu').textContent.includes('/goal'), 'the slash palette reads actual Agent commands');
    const commandBounds = document.querySelector('#command-menu').getBoundingClientRect();
    assert(commandBounds.top >= document.querySelector('.window-titlebar').getBoundingClientRect().bottom && commandBounds.bottom <= innerHeight, 'the command menu fits below the window titlebar at compact height');
    assert(document.querySelector('#command-menu').textContent.includes('/review'), 'native commands are listed from the selected Agent catalog');
    [...document.querySelectorAll('#command-menu [data-command-index]')].find(row => row.querySelector('strong')?.textContent === '/model').click();
    assert(document.querySelector('#command-menu').hidden && document.querySelector('.model-pill .picker-menu'),
      'the model command opens the shared selector in one action');
    document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    prompt.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    const sendsBeforeCommands = calls().filter((row) => row.action === 'chatSend').length;
    prompt.value = '/plan'; await window.AgentStudioCommands.handle(prompt.value);
    assert(document.querySelector('[data-setting="plan_mode"]').checked && calls().filter((row) => row.action === 'chatSend').length === sendsBeforeCommands, 'standalone plan changes the next-turn setting without sending model work');
    prompt.value = '/plan off'; await window.AgentStudioCommands.handle(prompt.value);
    assert(!document.querySelector('[data-setting="plan_mode"]').checked, 'plan off restores ordinary mode independently of permissions');
    prompt.value = '/plan 先分析测试';
    assert(await window.AgentStudioCommands.handle(prompt.value) === false && prompt.value === '先分析测试' && document.querySelector('[data-setting="plan_mode"]').checked, 'plan with content retains the request and applies the real plan setting');
    document.querySelector('#new-chat').click();
    const unsupported = document.querySelector('#agent-picker'); unsupported.value = 'cfg-2'; unsupported.dispatchEvent(new Event('change', { bubbles: true }));
    prompt.value = '/goal pause'; await window.AgentStudioCommands.handle(prompt.value);
    assert(prompt.value === '/goal pause' && document.querySelector('#toast').textContent.includes('不支持'), 'an Agent without goal capability keeps the command draft and reports unsupported');
    document.querySelector('[data-session="sess-2"]').click();
    await waitFor(() => document.querySelector('#agent-picker').value === 'cfg-1', 'a native Codex conversation opens for goal controls');
    prompt.value = '/goal 合成目标'; await window.AgentStudioCommands.handle(prompt.value);
    await waitFor(() => !document.querySelector('#goal-banner').hidden && document.querySelector('#goal-banner').textContent.includes('合成目标'), 'the goal banner renders the Agent published snapshot');
    assert(lastCall('chatGoal').payload.objective === '合成目标' && !Object.hasOwn(lastCall('chatGoal').payload, 'model') && !Object.hasOwn(lastCall('chatGoal').payload, 'settings'), 'goal control preserves model and mode instead of adding run configuration');
    prompt.value = '/goal pause'; await window.AgentStudioCommands.handle(prompt.value);
    await waitFor(() => document.querySelector('#goal-banner').textContent.includes('目标已暂停'), 'goal pause remains available while the goal is active');
    assert(document.querySelector('[data-goal-action="resume"]'), 'the paused snapshot offers only the supported continuation controls');
    document.querySelector('[data-goal-action="resume"]').click();
    await waitFor(() => document.querySelector('#goal-banner').textContent.includes('目标进行中'), 'resume follows the native accepted goal state');
    prompt.value = '/goal clear'; await window.AgentStudioCommands.handle(prompt.value);
    await waitFor(() => document.querySelector('#goal-banner').hidden, 'cleared native goal state removes the banner');
    window.__slowConfig = 'cfg-zcode'; window.__probeResolved = false;
    window.AgentStudioRuntime.open('agents');
    document.querySelector('[data-preset="zcode"]').click();
    await waitFor(() => document.querySelector('#runtime-dialog').textContent.includes('正在检测模型'), 'a second connection can wait for its real probe');
    document.querySelector('[data-settings-tab="general"]').click();
    await window.AgentStudioRuntime.stop();
    await waitFor(() => document.documentElement.dataset.runtimeState === 'stopped', 'engine stop completes while an Agent probe remains pending');
    window.__resolveProbe(); window.__slowConfig = null;
    await waitFor(() => window.__probeResolved, 'the retired probe is released');
    assert(!window.AgentStudioRuntime.ready && document.documentElement.dataset.runtimeState === 'stopped', 'a late probe cannot resurrect the stopped engine');
    await window.AgentStudioRuntime.start();
    await waitFor(() => window.AgentStudioRuntime.ready, 'the user can start a new engine after stopping a pending probe');
    document.querySelector('#runtime-open').click();
    await waitFor(() => !document.querySelector('#pref-background').disabled, 'native desktop preferences load before editing');
    document.querySelector('#pref-background').click();
    await waitFor(() => window.AgentStudioDesktop.preferences.background === false, 'the background switch reaches the native settings boundary');
    assert(!document.querySelector('#pref-background').checked, 'the stored close behavior is reflected in settings');
    document.querySelector('#pref-background').click();
    await waitFor(() => window.AgentStudioDesktop.preferences.background, 'the original background preference can be restored');
    window.AgentStudioRuntime.close();
    document.querySelector('[data-session="sess-1"]').click();
    await waitFor(()=>document.querySelector('#messages [data-copy-turn]'), 'history opens directly for message rendering and copy checks');
    await (await import('/__rich-tests.js')).run({ assert, waitFor, sleep, lastCall });
    const afterResponse = () => new Promise((resolve) => {
      const channel = new MessageChannel();
      channel.port1.onmessage = () => { channel.port1.close(); channel.port2.close(); resolve(); };
      channel.port2.postMessage(null);
    });
    const stopForCold = async () => {
      await window.AgentStudioRuntime.stop();
      await waitFor(() => document.documentElement.dataset.runtimeState === 'stopped', 'engine stops before the next first-use entry');
      window.AgentStudioRuntime.close();
    };
    for (const tab of ['agents','projects','extensions']) {
      await stopForCold();window.AgentStudioRuntime.open('general');
      assert(!window.AgentStudioRuntime.ready, 'general settings remain cold before opening '+tab);
      const settings = document.querySelector('#runtime-dialog');
      const panel = settings.querySelector('.settings-panel');
      if (tab === 'projects') await waitFor(() => !settings.classList.contains('entering'), 'settings entrance settles before selecting Projects');
      window.AgentStudioRuntime.open(tab);
      if (tab === 'projects') assert(settings.querySelector('.settings-panel') === panel && !settings.classList.contains('entering') && !panel.getAnimations().some((animation) => animation.animationName === 'zettra-fade'), 'switching General to Projects keeps the same panel and does not replay its fade');
      await waitFor(()=>window.AgentStudioRuntime.ready,'cold settings tab starts its owner: '+tab);
      await waitFor(()=>tab==='agents'?document.querySelector('[data-preset="codex"]').closest('.settings-agent-row').querySelector('[role="status"]').textContent!=='未连接':tab==='projects'?document.querySelector('.settings-project strong')?.textContent==='项目甲':Boolean(document.querySelector('[data-directory-agent="builtin:claude"]')),'cold settings tab displays its loaded content: '+tab);
    }
    await stopForCold();
    document.querySelector('#refresh-sessions').click();
    await waitFor(() => window.AgentStudioRuntime.ready && document.querySelector('[data-session="sess-2"]'), 'history refresh starts a cold engine and reads saved conversations');
    await stopForCold();
    const coldSearch = document.querySelector('#recent-search'); coldSearch.value = '失败的会话'; coldSearch.dispatchEvent(new Event('input',{bubbles:true}));
    await waitFor(() => window.AgentStudioRuntime.ready && document.querySelectorAll('#recent-list [data-session]').length === 1, 'history search starts a cold engine and retains the query');
    assert(document.querySelector('[data-session="sess-2"]'), 'cold search displays the matching saved conversation');
    coldSearch.value=''; coldSearch.dispatchEvent(new Event('input',{bubbles:true}));
    await stopForCold();
    const keyboardSends=calls().filter((row)=>row.action==='chatSend').length;
    document.querySelector('.picker-select:has(> #agent-picker) > button').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true}));
    await waitFor(() => window.AgentStudioRuntime.ready, 'keyboard interaction starts the cold Agent picker');
    assert(calls().filter((row)=>row.action==='chatSend').length===keyboardSends, 'keyboard startup never submits a conversation');
    window.__holdDirectory=true;window.__releaseDirectory=null;
    window.AgentStudioRuntime.open('extensions');
    document.querySelector('#settings-directory').open = true;
    const coldDirectorySearch=document.querySelector('#agent-directory-search');coldDirectorySearch.value='';coldDirectorySearch.dispatchEvent(new Event('input',{bubbles:true}));
    document.querySelector('[data-directory-refresh]').click();
    await waitFor(() => window.__releaseDirectory, 'an old directory read can remain pending');
    await stopForCold();window.__holdDirectory=false;
    await window.AgentStudioRuntime.ensureReady();window.AgentStudioRuntime.open('extensions');
    await waitFor(() => !document.querySelector('[data-directory-refresh]').disabled && document.querySelectorAll('[data-directory-agent]').length===3, 'restart can load the current Agent directory without waiting for the old read');
    window.__releaseDirectory();await afterResponse();
    assert(!document.querySelector('#agent-directory-list').textContent.includes('Retired Agent'), 'a retired directory response cannot overwrite the restarted engine');
    window.AgentStudioRuntime.close();
    window.__holdList=true;window.__retiredList=true;window.__releaseList=null;
    document.querySelector('#refresh-sessions').click();await waitFor(()=>window.__releaseList,'an old history list can remain pending');
    await stopForCold();window.__holdList=false;
    await window.AgentStudioRuntime.ensureReady();await waitFor(()=>document.querySelector('[data-session="sess-2"]'),'restart can restore the current history list');
    window.__releaseList();await afterResponse();window.__retiredList=false;
    assert(!document.querySelector('[data-session="retired-session"]'), 'a retired history list cannot replace the current conversations');
    const archiveKey = 'zettra-archived-sessions';
    const archivedRow = (id) => document.querySelector('[data-archive-restore="'+id+'"]');
    localStorage.setItem(archiveKey, JSON.stringify(['sess-1', { id: 'sess-2', title: '旧标题' }, 'unknown-legacy']));
    window.__failArchive = 'sess-2';
    await stopForCold();
    window.AgentStudioRuntime.open('archives');
    await waitFor(() => window.AgentStudioRuntime.ready && archivedRow('sess-1') && archivedRow('sess-2') && !document.querySelector('[data-archive-refresh]').disabled, 'cold archive settings reconcile string and object legacy entries');
    assert(archivedRow('sess-2').closest('.settings-archive-row').textContent.includes('旧归档待同步'), 'a failed legacy import retains a recoverable archive row');
    assert(!archivedRow('unknown-legacy') && JSON.parse(localStorage.getItem(archiveKey)).length === 2, 'only the acknowledged legacy entry is removed');
    assert(!document.querySelector('#recent-list [data-session="sess-1"], #recent-list [data-session="sess-2"]'), 'saved and pending legacy archives stay hidden in the sidebar');
    archivedRow('sess-2').click();
    await waitFor(() => !archivedRow('sess-2') && document.querySelector('#recent-list [data-session="sess-2"]'), 'settings can explicitly restore a failed legacy import');
    archivedRow('sess-1').click();
    await waitFor(() => !archivedRow('sess-1') && document.querySelector('#recent-list [data-session="sess-1"]'), 'settings restores an engine-owned archive into the original workspace');
    assert(JSON.stringify(JSON.parse(localStorage.getItem(archiveKey))) === '["unknown-legacy"]', 'restoring both conversations preserves only the unmatched legacy marker');
    window.__failArchive = '';
    window.AgentStudioRuntime.close();
    const archiveMenu = document.querySelector('#recent-list [data-row-more="sess-2"]');
    assert(!archiveMenu.closest(".recent-card"), "history actions use a button beside the conversation button");
    archiveMenu.focus();
    assert(document.activeElement === archiveMenu && getComputedStyle(archiveMenu).opacity !== "0", "keyboard focus reveals the history action");
    archiveMenu.click();
    const firstRowAction = document.activeElement;
    firstRowAction.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    assert(document.activeElement !== firstRowAction && document.activeElement.matches(".row-menu-item"), "arrow keys navigate the conversation action menu");
    document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    assert(document.activeElement === archiveMenu && !document.querySelector(".row-menu"), "Escape closes the history menu and restores its trigger");
    archiveMenu.click();
    const archiveAction = [...document.querySelectorAll('.row-menu button')].find((button) => button.textContent.includes('归档会话'));
    assert(Boolean(archiveAction), 'the session menu offers the engine archive action');
    archiveAction.click();
    await waitFor(() => !document.querySelector('#recent-list [data-session="sess-2"]'), 'the session menu hides a newly archived conversation after engine acknowledgement');
    window.AgentStudioRuntime.open('archives');
    await waitFor(() => archivedRow('sess-2') && !document.querySelector('[data-archive-refresh]').disabled, 'settings reads newly archived rows from the engine');
    archivedRow('sess-2').click();
    await waitFor(() => !archivedRow('sess-2') && document.querySelector('#recent-list [data-session="sess-2"]'), 'newly archived conversations can be restored from settings');
    window.AgentStudioRuntime.close();
    window.__forkUi = true;
    window.__failFork = true;
    document.querySelector('[data-row-more="sess-1"]').click();
    const forkAction = [...document.querySelectorAll('.row-menu button')].find((button) => button.textContent.includes('从最新回复分叉'));
    assert(Boolean(forkAction), 'the conversation menu offers a fork from the latest reply');
    forkAction.click();
    await waitFor(() => document.body.textContent.includes('Synthetic uncertain fork receipt'), 'uncertain fork failure is shown before retry');
    document.querySelector('#recent-list [data-session="sess-1"]').click();
    await waitFor(() => document.querySelector('[data-fork-turn="assistant-old"]'), 'a saved assistant reply offers an explicit fork boundary');
    document.querySelector('#prompt').value = 'FORK_PRESERVED_DRAFT';
    document.querySelector('[data-fork-turn="assistant-old"]').click();
    await waitFor(() => document.querySelector('#messages').textContent.includes('分叉来源 ·'), 'successful fork opens the independent history with its source label');
    const forkRequests = calls().filter((row) => row.action === 'chatFork');
    assert(forkRequests.length === 2 && forkRequests[0].payload.targetSessionId === forkRequests[1].payload.targetSessionId, 'fork retry sends the original target ID from either entry point');
    assert(document.querySelector('#prompt').value === 'FORK_PRESERVED_DRAFT', 'opening the fork preserves the composer draft');
    assert(!document.querySelector('[data-fork-turn="frozen-origin-reply"]'), 'the visible copy of earlier history does not claim a native fork boundary');
    document.querySelector('#recent-list [data-session="sess-1"]').click();
    await waitFor(() => document.querySelector('[data-fork-turn="assistant-old"]')?.dataset.forkSegment === 'synthetic-fork-segment', 'a completed reply after handoff carries its own segment');
    window.__failFork = true;
    document.querySelector('[data-fork-turn="assistant-old"]').click();
    await waitFor(() => document.querySelector('[data-fork-recovery-action="discard"]'), 'an uncertain fork exposes its durable recovery actions');
    document.querySelector('[data-fork-recovery-action="discard"]').click();
    assert(Boolean(document.querySelector('[role="alertdialog"] [data-confirm-delete]')), 'abandoning an incomplete fork requires explicit confirmation');
    document.querySelector('[role="alertdialog"] [data-confirm-delete]').click();
    await waitFor(() => !document.querySelector('[data-fork-recovery-action="discard"]'), 'confirmed discard clears only the pending fork entry');
    assert(calls().filter((row) => row.action === 'chatFork').at(-1).payload.discard === true && document.querySelector('[data-fork-turn="assistant-old"]'), 'discard sends the owned boundary and leaves the source open');
    window.__forkUi = false;
    window.__moveUi = true;
    window.__failMove = true;
    const openMoveMenu = () => {
      document.querySelector('[data-row-more="sess-1"]').click();
      const action = [...document.querySelectorAll('.row-menu button')].find((button) => button.textContent.includes('移动到工作区'));
      if (!action) throw new Error('Missing workspace move menu');
      action.click();
    };
    const movePicker = document.querySelector('#workspace-move-form select');
    const moveSubmit = document.querySelector('#workspace-move-submit');
    const sendCountBeforeMove = calls().filter((row) => row.action === 'chatSend').length;
    document.querySelector('#prompt').value = 'MOVE_PRESERVED_DRAFT';
    openMoveMenu();
    await waitFor(() => !movePicker.disabled && movePicker.querySelector('[value="p-2"]'), 'move menu offers registered destinations from the engine');
    assert(!movePicker.querySelector('[value="p-1"]') && moveSubmit.disabled, 'move requires selecting a destination distinct from the current workspace');
    movePicker.value = 'p-2'; movePicker.dispatchEvent(new Event('change', { bubbles: true }));
    moveSubmit.click();
    await waitFor(() => !moveSubmit.disabled && moveSubmit.textContent === '继续移动', 'an uncertain move locks the original destination for retry');
    assert(movePicker.disabled && movePicker.value === 'p-2' && !document.querySelector('#workspace-move-discard').hidden, 'pending move exposes continue and discard actions');
    document.querySelector('#workspace-move-close').click();
    document.querySelector('#recent-list [data-session="sess-1"]').click();
    await waitFor(() => document.querySelector('[data-workspace-move-recovery]'), 'reopened source offers the engine-owned pending move');
    document.querySelector('[data-workspace-move-recovery]').click();
    await waitFor(() => !moveSubmit.disabled, 'pending move can continue from the original conversation');
    moveSubmit.click();
    await waitFor(() => !document.querySelector('#workspace-move-dialog').open && document.querySelector('#project-picker').value === 'p-2', 'successful move refreshes the current project binding');
    const moves = calls().filter((row) => row.action === 'chatMove');
    assert(moves.length === 2 && moves[0].payload.targetSessionId === moves[1].payload.targetSessionId, 'move retry uses the original target ID');
    assert(document.querySelector('#messages').textContent.includes('工作区 · 项目甲') && document.querySelector('#prompt').value === 'MOVE_PRESERVED_DRAFT', 'move keeps the draft and labels earlier turns with their original workspace');
    assert(calls().filter((row) => row.action === 'chatSend').length === sendCountBeforeMove, 'workspace move does not submit a model input');
    window.__moveUi = false;
    await window.AgentStudioRuntime.ensureReady();await afterResponse();
    await window.AgentStudioRuntime.recycle();
    assert(!window.AgentStudioRuntime.ready, 'idle recycling remains available without a reminder page');
    const startsBeforeNoticeEvent=calls().filter(row=>row.action==='start').length;
    window.__emitDesktop('desktop:notices',{unread:99});await afterResponse();
    assert(calls().filter(row=>row.action==='start').length===startsBeforeNoticeEvent&&!document.querySelector('#notices-page'), 'retired reminder events neither open pages nor wake an idle engine');
    await window.AgentStudioRuntime.ensureReady();
    window.__blockIdle=true;await window.AgentStudioRuntime.recycle();
    window.AgentStudioRuntime.open();document.querySelector('[data-settings-tab="general"]').click();
    assert(document.querySelector('#runtime-dialog').textContent.includes('合成持续目标尚未结束'), 'a rejected idle proof explains why the engine stays available');
    assert(document.documentElement.dataset.runtimeState==='ready', 'a rejected idle proof does not retire the active engine');
    window.AgentStudioRuntime.close();window.__blockIdle=false;
    document.querySelector('#new-chat').click();document.querySelector('#prompt').value='PRESERVED_IDLE_DRAFT';document.querySelector('#prompt').dispatchEvent(new Event('input',{bubbles:true}));
    window.__holdIdle=true;const recycled=window.AgentStudioRuntime.recycle();await waitFor(()=>window.__releaseIdle,'idle release can remain in flight');
    const startsBeforeIdle=window.__calls.filter((row)=>row.action==='start').length;
    const awakened=window.AgentStudioRuntime.ensureReady();await afterResponse();
    assert(window.__calls.filter((row)=>row.action==='start').length===startsBeforeIdle, 'a new user intent joins committed recycling before starting another engine');
    window.__holdIdle=false;window.__releaseIdle();await recycled;await awakened;
    assert(document.documentElement.dataset.runtimeState==='ready', 'first intent restarts the engine after confirmed idle recycling');
    assert(document.querySelector('#prompt').value==='PRESERVED_IDLE_DRAFT', 'idle recycling and restart preserve the current draft');
    const nativeClock=Date.now;let idleNow=nativeClock();Date.now=()=>idleNow;
    try {
      window.__hiddenNative=true;await window.AgentStudioRuntime.checkIdle();idleNow+=15000;
      document.dispatchEvent(new Event('visibilitychange'));await afterResponse();idleNow+=15000;
      window.__blockIdle=true;
      await window.AgentStudioRuntime.checkIdle();await afterResponse();
      assert(window.AgentStudioRuntime.ready,'an unconfirmed engine remains available at the first eligible idle check');
      window.__blockIdle=false;idleNow+=10000;
      await window.AgentStudioRuntime.checkIdle();await afterResponse();
      assert(!window.AgentStudioRuntime.ready,'an eligible hidden engine retries after ten seconds and keeps its original hidden time');
      await window.AgentStudioRuntime.ensureReady();
      window.__hiddenNative=true;await window.AgentStudioRuntime.checkIdle();idleNow+=29000;
      window.__hiddenNative=false;await window.AgentStudioRuntime.checkIdle();window.__hiddenNative=true;await window.AgentStudioRuntime.checkIdle();idleNow+=29000;
      await window.AgentStudioRuntime.checkIdle();assert(window.AgentStudioRuntime.ready,'showing the native window resets the hidden idle interval');
      idleNow+=1000;await window.AgentStudioRuntime.checkIdle();await waitFor(()=>!window.AgentStudioRuntime.ready,'thirty seconds of native hidden time release the eligible runtime');
      assert(document.querySelector('#prompt').value==='PRESERVED_IDLE_DRAFT','automatic idle release also preserves the current draft');
    } finally {Date.now=nativeClock;window.__hiddenNative=false;window.__blockIdle=false;await window.AgentStudioRuntime.checkIdle(true);}
    window.AgentStudioRuntime.open('backup');
    const maintenanceForm=document.querySelector('#profile-backup-form');maintenanceForm.elements.file.value='C:/synthetic/second.asbackup';maintenanceForm.elements.password.value='SYNTHETIC_SECOND_PASSWORD';
    window.__holdBackup=true;window.__releaseBackup=null;maintenanceForm.requestSubmit(maintenanceForm.querySelector('[value="create"]'));
    await waitFor(()=>window.__releaseBackup,'cold maintenance can overlap a new user intent');
    const startsBeforeBackup=calls().filter(row=>row.action==='start').length,pendingIntent=window.AgentStudioRuntime.ensureReady();await afterResponse();
    assert(calls().filter(row=>row.action==='start').length===startsBeforeBackup,'first-use intent waits for the current backup before requesting an engine');
    window.__holdBackup=false;window.__releaseBackup();await pendingIntent;
    assert(window.AgentStudioRuntime.ready,'first-use intent starts normally after backup completion');
    assert(document.querySelector('#profile-backup-form [value="create"]').disabled&&!document.querySelector('#profile-backup-form [value="inspect"]').disabled,'live-engine settings disable snapshot creation while keeping inspection available');
    const inspectForm=document.querySelector('#profile-backup-form');inspectForm.elements.password.value='SYNTHETIC_INSPECTION_PASSWORD';window.__holdBackup=true;window.__releaseBackup=null;inspectForm.requestSubmit(inspectForm.querySelector('[value="inspect"]'));
    await waitFor(()=>window.__releaseBackup,'inspection can remain pending beside a live engine');
    let readyDuringInspection=false;const existingIntent=window.AgentStudioRuntime.ensureReady().then(()=>{readyDuringInspection=true;});await afterResponse();
    assert(readyDuringInspection,'an already-ready engine remains usable during independent archive inspection');
    window.__holdBackup=false;window.__releaseBackup();await existingIntent;await waitFor(()=>document.querySelector('#backup-result').textContent.includes('归档验证通过'),'live inspection can finish independently');
    for(const action of ['inspect','prepare']) {
      await window.AgentStudioRuntime.recycle();await waitFor(()=>!window.AgentStudioRuntime.ready,'the next independent maintenance starts cold');
      const form=document.querySelector('#profile-backup-form');form.elements.password.value='SYNTHETIC_INDEPENDENT_PASSWORD';
      window.__holdBackup=true;window.__releaseBackup=null;form.requestSubmit(form.querySelector('[value="'+action+'"]'));
      await waitFor(()=>window.__releaseBackup,'independent '+action+' is held at its native boundary');
      const starts=calls().filter(row=>row.action==='start').length,count=window.__backupCalls.length;
      window.__holdStart=true;window.__releaseStart=null;
      const intents=Promise.all([window.AgentStudioRuntime.ensureReady(),window.AgentStudioRuntime.ensureReady()]);await afterResponse();
      assert(calls().filter(row=>row.action==='start').length===starts+1&&window.__releaseStart,'cold first-use joins one startup without waiting for '+action);
      document.querySelector('#profile-backup-form').dispatchEvent(new SubmitEvent('submit',{bubbles:true,cancelable:true,submitter:document.querySelector('#profile-backup-form [value="'+action+'"]')}));
      assert(window.__backupCalls.length===count&&document.querySelector('#profile-backup-form').elements.password.value==='','startup cannot admit duplicate maintenance or restore its password');
      const idleCalls=calls().filter(row=>row.action==='idleStop').length;await window.AgentStudioRuntime.recycle();assert(calls().filter(row=>row.action==='idleStop').length===idleCalls,'maintenance and startup cannot be retired by idle recycling');
      if(action==='inspect') {
        window.__holdBackup=false;window.__releaseBackup();await waitFor(()=>document.querySelector('#backup-result').textContent.includes('归档验证通过'),'inspection can settle before startup');
        assert(!window.AgentStudioRuntime.ready&&document.querySelector('#profile-backup-form [value="inspect"]').disabled,'maintenance completion does not clear the pending startup busy state');
        window.__releaseStart();await intents;
      } else {
        window.__releaseStart();await intents;
        assert(window.AgentStudioRuntime.ready&&document.querySelector('#profile-backup-form [value="inspect"]').disabled,'startup completion preserves the independent maintenance busy state');
        window.__holdBackup=false;window.__releaseBackup();await waitFor(()=>document.querySelector('#backup-result').textContent.includes('副本准备完成'),'preparation can settle after startup');
      }
      assert(window.AgentStudioRuntime.ready&&!document.querySelector('#profile-backup-form [value="inspect"]').disabled,'both independent owners finish with the engine usable');
    }
    await window.AgentStudioRuntime.recycle();await waitFor(()=>!window.AgentStudioRuntime.ready,'record review can overlap first use from a cold engine');
    document.querySelector('#restore-review-details > summary').click();window.__holdReview=true;window.__releaseReview=null;document.querySelector('#restore-load').click();await waitFor(()=>window.__releaseReview,'read-only review is held independently');
    const startsDuringReview=calls().filter(row=>row.action==='start').length,reviewCalls=window.__backupCalls.length;document.querySelector('#restore-load').dispatchEvent(new MouseEvent('click',{bubbles:true}));assert(window.__backupCalls.length===reviewCalls,'pending read-only review cannot be duplicated');
    await Promise.all([window.AgentStudioRuntime.ensureReady(),window.AgentStudioRuntime.ensureReady()]);assert(window.AgentStudioRuntime.ready&&calls().filter(row=>row.action==='start').length===startsDuringReview+1,'cold first use starts once without waiting for independent record review');
    const idleDuringReview=calls().filter(row=>row.action==='idleStop').length;await window.AgentStudioRuntime.recycle();assert(calls().filter(row=>row.action==='idleStop').length===idleDuringReview,'pending record review remains part of idle exclusion');
    window.__holdReview=false;window.__releaseReview();await waitFor(()=>document.querySelector('#restore-session')&&!document.querySelector('#restore-load').disabled,'record review completes beside the ready source engine');
    assert(document.querySelector('#restore-review-details').open,'review disclosure survives startup and completion renders');document.querySelector('#restore-review-details > summary').click();await window.AgentStudioRuntime.ensureReady();assert(!document.querySelector('#restore-review-details').open,'user-closed review stays collapsed');
    await window.AgentStudioRuntime.recycle();await waitFor(()=>!window.AgentStudioRuntime.ready,'startup failure is tested from a cold engine');
    const maintenanceRetryForm=document.querySelector('#profile-backup-form');maintenanceRetryForm.elements.password.value='SYNTHETIC_RETRY_PASSWORD';window.__holdBackup=true;window.__releaseBackup=null;
    maintenanceRetryForm.requestSubmit(maintenanceRetryForm.querySelector('[value="inspect"]'));await waitFor(()=>window.__releaseBackup,'inspection remains owned during a failed first-use request');
    window.__failStart=true;let startupFailure;try{await window.AgentStudioRuntime.ensureReady();}catch(failure){startupFailure=String(failure);}
    assert(startupFailure?.includes('连接中断')&&!window.AgentStudioRuntime.ready,'startup failure is reported without waiting for independent inspection');
    assert(document.querySelector('#profile-backup-form [value="inspect"]').disabled,'a failed startup does not clear maintenance ownership');
    window.__failStart=false;await window.AgentStudioRuntime.ensureReady();assert(window.AgentStudioRuntime.ready,'a failed startup can retry while the same independent inspection remains pending');
    window.__holdBackup=false;window.__releaseBackup();await waitFor(()=>document.querySelector('#backup-result').textContent.includes('归档验证通过'),'independent inspection remains completable after startup recovery');
    window.AgentStudioRuntime.close();
    await window.AgentStudioRuntime.ensureReady();
    await (await import('/__collaboration-tests.js')).run({ assert, waitFor, lastCall });
  }

  addEventListener("load", async () => {
    await sleep(200);
    try {
      await run();
      document.documentElement.dataset.uiTest = JSON.stringify({ ok: true, results, errors, viewport: { width: innerWidth, height: innerHeight } });
    } catch (error) {
      document.documentElement.dataset.uiTest = JSON.stringify({ ok: false, error: String(error) + ' | STACK: ' + String(error.stack || '').split(String.fromCharCode(10)).slice(0, 4).join(' << '), results, errors, debug: { layout: { rootScroll: document.scrollingElement?.scrollTop, studioScroll: document.querySelector('.studio')?.scrollTop, settingsScroll: document.querySelector('.settings-scroll')?.scrollTop, mainScroll: document.querySelector('.main-pane')?.scrollTop, brand: document.querySelector('.brand').getBoundingClientRect().toJSON(), titlebar: document.querySelector('.window-titlebar')?.getBoundingClientRect()?.toJSON(), sidebarScroll: document.querySelector('.sidebar')?.scrollTop, body: document.body.getBoundingClientRect().toJSON(), studio: document.querySelector('.studio').getBoundingClientRect().toJSON() }, engineText: document.querySelector("#runtime-dialog")?.textContent?.slice(0, 3600), dialogHTML: document.querySelector("#runtime-dialog")?.innerHTML.slice(-900), engineDisabled: document.querySelector("#engine-agent-form button")?.disabled, runtimeState: document.documentElement.dataset.runtimeState, calls: window.__calls.map((entry) => entry.action), stopHidden: document.querySelector("#stop-button")?.hidden, errorNote: document.querySelector(".error-note")?.textContent, prompt: document.querySelector("#prompt")?.value?.slice(0, 120), forms: document.querySelectorAll("#composer-form").length, submitSeen, messages: document.querySelector("#messages")?.textContent?.slice(0, 120) } });
    }
  });
})();
`;
