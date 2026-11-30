const invoke = window.__TAURI__.core.invoke;
const request = (payload) => invoke("runtime_request", { action: "schedules", payload });
const bridge = (action, payload) => invoke("runtime_request", { action, payload: payload ?? null });
const escape = (text) => String(text ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]));
const dateText = (at) => at ? new Date(at).toLocaleString("zh-CN", { hour12: false }) : "—";
const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const page = document.createElement("section");
page.id = "schedules-page";
page.hidden = true;
page.setAttribute("aria-label", "定时任务");
document.querySelector(".main-pane").append(page);
let rows = [], agents = [], projects = [], detail, draft, busy = false, loading = false, supported = true;
let error = "", message = "", nextOffset, selectedId = "", deleting = "", timer, generation = 0, modelGeneration = 0;
const mutationIds = new Map();
const initialDraft = () => ({ scheduleId: crypto.randomUUID(), requestId: crypto.randomUUID(), title: "", prompt: "", configId: agents.find((row) => row.supported && !row.viaMagpie)?.id || "", model: "", projectId: "", frequency: "daily", timeZone, time: "09:00", at: "", missed: "skip" });
function runState(runtime) {
  if (runtime?.queueState === 'waiting_for_agent') return '等待 Agent 空闲';
  if (runtime?.queueState === 'retrying') return '调度暂时失败，等待重试';
  if (runtime?.blockedCode) return '任务等待处理，请检查 Agent 和项目配置';
  if (runtime?.lastDispatch) return `最近调度 ${dateText(runtime.lastDispatch.dispatchedAt)}`;
  return '尚未调度';
}
const provider = () => agents.find((row) => row.id === draft?.configId);
const models = () => provider()?.models || [];
function renderList() {
  const list = page.querySelector("#schedule-list");
  if (!list) return;
  page.querySelector('.schedule-layout')?.classList.toggle('empty', !rows.length);
  list.innerHTML = rows.map((row) => `<button class="schedule-card ${selectedId === row.scheduleId ? "selected" : ""}" data-schedule-id="${escape(row.scheduleId)}"><span class="schedule-card-heading"><strong>${escape(row.title)}</strong><span class="schedule-tag">${row.lastSessionStatus === "requestPermission" ? "等待权限确认" : row.lastSessionStatus === "running" || row.lastSessionStatus === "initializing" ? "执行中" : row.enabled ? "已启用" : "已暂停"}</span></span><span>${row.enabled ? row.nextAt ? `下次 ${escape(dateText(row.nextAt))}` : row.trigger.kind === "manual" ? "手动运行" : "无后续执行时间" : "自动执行已暂停"}</span></button>`).join("");
  const more = page.querySelector("#schedule-more");
  more.hidden = nextOffset === undefined; more.disabled = loading;
}
function renderEditor() {
  const host = page.querySelector("#schedule-editor");
  if (!host) return;
  if (!draft) { host.innerHTML = `<div class="schedule-editor-empty"><h2>${loading ? "正在读取任务…" : rows.length ? "选择一个任务" : "还没有定时任务"}</h2><p>选择时间和执行内容，结果会保存为独立对话。</p><button class="primary-button" data-schedule-new ${loading || !supported ? "disabled" : ""}>创建任务</button></div>`; return; }
  const options = models();
  if (!draft.model) draft.model = options[0]?.id || "";
  const disabled = busy || !window.AgentStudioRuntime?.ready || !supported;
  const unsupported = !["manual", "once", "daily", "weekdays"].includes(draft.frequency);
  const definition = detail?.schedule.definition;
  const runtime = detail?.runtimes.find((row) => row.machineId === definition?.machineId);
  const latest = definition?.historyBackend === 'roost' ? rows.find((row) => row.scheduleId === selectedId)?.lastSessionId || runtime?.lastDispatch?.sessionId : undefined;
  host.innerHTML = `<header class="schedule-editor-header"><h2>${selectedId ? "任务详情" : "新建任务"}</h2>${selectedId ? `<span class="schedule-tag">${definition?.enabled ? "已启用" : "已暂停"}</span>` : ""}</header>
    ${selectedId ? `<div class="schedule-run-bar"><span id="schedule-run-state">${escape(runState(runtime))}</span>${latest ? `<button class="secondary-button" data-schedule-session="${escape(latest)}">查看执行对话</button>` : ""}</div><div class="schedule-actions"><button class="secondary-button" data-schedule-action="run" ${disabled ? "disabled" : ""}>立即运行</button><button class="secondary-button" data-schedule-action="${definition?.enabled ? "pause" : "resume"}" ${disabled ? "disabled" : ""}>${definition?.enabled ? "暂停任务" : "恢复任务"}</button><button class="text-button schedule-delete" data-schedule-action="delete" ${disabled ? "disabled" : ""}>${deleting === selectedId ? "确认删除任务" : "删除任务"}</button></div>${deleting === selectedId ? '<p class="settings-warning">删除后不再调度，已有对话保留。</p>' : ""}` : ""}
    <form id="schedule-form" class="settings-form"><label class="dialog-field">任务名称<input name="title" required maxlength="200" value="${escape(draft.title)}" ${disabled ? "disabled" : ""}></label>
    <label class="dialog-field">执行内容<textarea name="prompt" required rows="5" maxlength="12000" placeholder="例如：检查项目中的待办，整理一份进展摘要。" ${disabled ? "disabled" : ""}>${escape(draft.prompt)}</textarea></label>
    <div class="settings-form-grid"><label class="dialog-field">执行频率<select name="frequency" ${disabled ? "disabled" : ""}>${[["daily", "每天"], ["weekdays", "工作日"], ["once", "仅一次"], ["manual", "手动运行"], ...(unsupported ? [[draft.frequency, "已有高级规则（只读）"]] : [])].map(([value, label]) => `<option value="${value}" ${draft.frequency === value ? "selected" : ""}>${label}</option>`).join("")}</select></label>
    ${["daily", "weekdays"].includes(draft.frequency) ? `<label class="dialog-field">执行时间<input type="time" name="time" required value="${escape(draft.time)}" ${disabled ? "disabled" : ""}></label>` : draft.frequency === "once" ? `<label class="dialog-field">执行时间<input type="datetime-local" name="at" required value="${escape(draft.at)}" ${disabled ? "disabled" : ""}></label>` : ""}</div>
    <div class="settings-form-grid"><label class="dialog-field">Agent<select name="configId" ${disabled ? "disabled" : ""}>${agents.filter((row) => row.supported).map((row) => `<option value="${escape(row.id)}" ${draft.configId === row.id ? "selected" : ""}>${escape(row.name)}</option>`).join("")}</select></label><label class="dialog-field">模型<select name="model" ${disabled || !options.length ? "disabled" : ""}>${draft.model && !options.some((row) => row.id === draft.model) ? `<option value="${escape(draft.model)}" selected disabled>原模型已不可用，请重新选择</option>` : ""}${options.length ? options.map((row) => `<option value="${escape(row.id)}" ${draft.model === row.id ? "selected" : ""}>${escape(row.name || row.id)}</option>`).join("") : '<option value="">正在读取模型…</option>'}</select></label></div>
    <label class="dialog-field">项目<select name="projectId" ${disabled ? "disabled" : ""}><option value="">无项目</option>${projects.map((row) => `<option value="${escape(row.id)}" ${draft.projectId === row.id ? "selected" : ""}>${escape(row.name)}</option>`).join("")}</select></label>
    <label class="dialog-field">软件未运行时错过的任务<select name="missed" ${disabled ? "disabled" : ""}><option value="skip" ${draft.missed === "skip" ? "selected" : ""}>跳过</option><option value="run_once" ${draft.missed === "run_once" ? "selected" : ""}>重新打开后补跑一次</option></select></label>
    <p class="schedule-zone">时间按 ${escape(draft.timeZone || timeZone)}，${detail?.schedule.definition.agent.modeId || detail?.schedule.definition.agent.configOptionValues ? "保留已有任务的权限设置" : "权限沿用 Agent 默认设置"}。</p><button class="primary-button" type="submit" ${disabled || !options.some((row) => row.id === draft.model) || unsupported ? "disabled" : ""}>${busy ? "保存中…" : selectedId ? "保存修改" : "创建任务"}</button></form>`;
}
function render() {
  page.innerHTML = `<header class="schedule-heading"><div><button class="settings-back" data-schedule-close>← 返回对话</button><h1>定时任务</h1><p>软件开启时运行，结果保存在独立对话。</p></div><button class="primary-button" data-schedule-new ${busy || !supported || loading ? "disabled" : ""}>新建任务</button></header><p id="schedule-error" class="settings-error" role="alert" ${error ? "" : "hidden"}>${escape(error)}</p><p id="schedule-message" class="settings-result" role="status" ${message ? "" : "hidden"}>${escape(message)}</p>${supported ? '<div class="schedule-layout"><aside><div id="schedule-list"></div><button class="secondary-button" id="schedule-more">加载更多</button></aside><div id="schedule-editor"></div></div>' : '<p class="settings-warning">当前引擎不支持定时任务，请更新引擎。</p>'}`;
  renderList(); renderEditor();
}
async function refresh(append = false) {
  if (loading) return;
  loading = true;
  const current = generation;
  try {
    let result, fetched = [], offset = append ? nextOffset : undefined;
    do {
      result = await request({ action: "list", ...(offset === undefined ? {} : { offset }) });
      if (current !== generation) return;
      fetched.push(...result.schedules); offset = result.nextOffset;
    } while (!append && offset !== undefined && fetched.length < rows.length);
    supported = result.supported; rows = append ? [...rows, ...fetched] : fetched;
    nextOffset = result.nextOffset; renderList();
    if (selectedId && detail) {
      const latest = await request({ action: "show", scheduleId: selectedId });
      if (current === generation && latest.schedule.definition.scheduleId === selectedId) {
        detail = latest;
        // Keep the edited form intact while showing the latest result link.
        const sessionId = rows.find((row) => row.scheduleId === selectedId)?.lastSessionId || detail.runtimes[0]?.lastDispatch?.sessionId;
        const state = page.querySelector('#schedule-run-state');
        if (state) state.textContent = runState(detail.runtimes.find((row) => row.machineId === detail.schedule.definition.machineId));
        const bar = page.querySelector('.schedule-run-bar');
        if (bar && detail.schedule.definition.historyBackend === 'roost' && sessionId && !bar.querySelector('[data-schedule-session]')) bar.insertAdjacentHTML('beforeend', `<button class="secondary-button" data-schedule-session="${escape(sessionId)}">查看执行对话</button>`);
      }
    }
  } catch (failure) { if (current === generation) { error = String(failure); const node = page.querySelector('#schedule-error'); if (node) { node.textContent = error; node.hidden = false; } } }
  finally { if (current === generation) { loading = false; renderList(); } }
}
function poll() {
  clearTimeout(timer);
  if (page.hidden || document.hidden) return;
  timer = setTimeout(async () => { if (!busy) await refresh(); poll(); }, 2500);
}
async function loadModels() {
  const target = provider(), current = ++modelGeneration;
  if (!target || (target.models?.length && !target.viaMagpie)) return;
  try {
    const result = await bridge("chatRefresh", { configId: target.id, ...(target.viaMagpie ? { force: true } : {}) });
    if (current !== modelGeneration || draft?.configId !== target.id) return;
    if (result.error || result.authRequired) throw new Error(result.error || "请先在对应软件完成登录");
    target.models = result.models || []; renderEditor();
  } catch (failure) { if (current === modelGeneration) { error = String(failure); render(); } }
}
async function open() {
  window.AgentStudioCollaboration?.close();
  window.AgentStudioRuntime?.close();
  window.AgentStudioNotices?.close();
  page.hidden = false; document.documentElement.classList.add("schedules-open");
  document.querySelector('[data-action="schedules"]').classList.add('active');
  const current = ++generation;
  error = ""; loading = true; render();
  try {
    await window.AgentStudioRuntime.ensureReady();
    if (current !== generation) return;
    const catalogs = await Promise.all([bridge('chatCatalog'), bridge('projects')]);
    if (current !== generation) return;
    [agents, projects] = catalogs; loading = false;
    await refresh(); render(); poll();
  } catch (failure) { if (current === generation) { loading = false; error = String(failure); render(); } }
}
function close() { ++generation; ++modelGeneration; loading = false; clearTimeout(timer); page.hidden = true; document.documentElement.classList.remove('schedules-open'); document.querySelector('[data-action="schedules"]').classList.remove('active'); }
async function select(id) {
  const current = ++modelGeneration;
  try {
    const result = await request({ action: 'show', scheduleId: id });
    if (current !== modelGeneration || page.hidden) return;
    detail = result; selectedId = id; deleting = ""; error = ""; message = "";
    const def = result.schedule.definition, rule = result.recurrence;
    const date = def.trigger.kind === 'once' ? new Date(def.trigger.at) : null;
    const pad = (value) => String(value).padStart(2, '0');
    draft = { scheduleId: id, requestId: crypto.randomUUID(), title: def.title, prompt: result.schedule.prompt, configId: def.agent.agentConfigId, model: result.selectionModel || def.agent.modelId || '', projectId: def.project?.localProjectId || '', frequency: rule.kind, timeZone: rule.timeZone || timeZone, time: `${pad(rule.hour ?? 9)}:${pad(rule.minute ?? 0)}`, at: date ? `${date.getFullYear()}-${pad(date.getMonth()+1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}` : '', missed: def.misfirePolicy.kind };
    render(); void loadModels();
  } catch (failure) { error = String(failure); render(); }
}
async function mutate(action) {
  if (busy || !selectedId) return;
  if (action === 'delete' && deleting !== selectedId) { deleting = selectedId; renderEditor(); return; }
  busy = true; error = ''; message = ''; render();
  const key = `${selectedId}:${action}`;
  if (!mutationIds.has(key)) mutationIds.set(key, crypto.randomUUID());
  try {
    await request({ action, scheduleId: selectedId, ...(action === 'delete' ? {} : { requestId: mutationIds.get(key) }) });
    mutationIds.delete(key);
    if (action === 'delete') { selectedId = ''; draft = undefined; detail = undefined; }
    else detail = await request({ action: 'show', scheduleId: selectedId });
    message = action === 'run' ? '已提交运行请求，可在执行对话中查看结果或处理权限。' : action === 'delete' ? '任务已删除，已有对话保留。' : action === 'pause' ? '已暂停后续自动执行，当前回合可在对话中停止。' : '任务已恢复。';
    await refresh();
  } catch (failure) { error = `${String(failure)}；未确认的操作请先刷新核对，勿重复提交。`; }
  finally { busy = false; render(); }
}
page.addEventListener('click', (event) => {
  if (event.target.closest('[data-schedule-close]')) { close(); return; }
  if (busy) return;
  const session = event.target.closest('[data-schedule-session]')?.dataset.scheduleSession;
  if (session) { close(); window.dispatchEvent(new CustomEvent('agent-studio:open-session', { detail: session })); return; }
  if (event.target.closest('[data-schedule-new]')) { ++modelGeneration; selectedId = ''; detail = undefined; draft = initialDraft(); deleting = ''; error = ''; message = ''; render(); void loadModels(); return; }
  const id = event.target.closest('[data-schedule-id]')?.dataset.scheduleId;
  if (id) { void select(id); return; }
  const action = event.target.closest('[data-schedule-action]')?.dataset.scheduleAction;
  if (action) { void mutate(action); return; }
  if (event.target.closest('#schedule-more')) void refresh(true);
});
page.addEventListener('input', (event) => { const field = event.target; if (draft && field.form?.id === 'schedule-form' && Object.hasOwn(draft, field.name)) draft[field.name] = field.value; });
page.addEventListener('change', (event) => {
  const field = event.target;
  if (!draft || field.form?.id !== 'schedule-form') return;
  if (Object.hasOwn(draft, field.name)) draft[field.name] = field.value;
  if (field.name === 'frequency') renderEditor();
  if (field.name === 'configId') { draft.model = ''; renderEditor(); void loadModels(); }
});
page.addEventListener('submit', async (event) => {
  if (event.target.id !== 'schedule-form') return;
  event.preventDefault(); if (busy || !draft) return;
  for (const [key, value] of new FormData(event.target)) draft[key] = String(value);
  busy = true; error = ''; message = ''; render();
  try {
    let rule = { kind: draft.frequency };
    if (draft.frequency === 'once') rule = { ...rule, at: new Date(draft.at).toISOString() };
    if (['daily', 'weekdays'].includes(draft.frequency)) { const [hour, minute] = draft.time.split(':').map(Number); rule = { ...rule, hour, minute, timeZone: draft.timeZone || timeZone }; }
    if (new TextEncoder().encode(draft.prompt).length > 32768) throw new Error('执行内容最多 32 KiB，请缩短后保存');
    await request({ action: selectedId ? 'edit' : 'create', scheduleId: draft.scheduleId, requestId: draft.requestId, title: draft.title, prompt: draft.prompt, configId: draft.configId, model: draft.model, ...(draft.projectId ? { projectId: draft.projectId } : {}), rule, missed: draft.missed });
    selectedId = draft.scheduleId;
    detail = await request({ action: 'show', scheduleId: selectedId });
    draft.requestId = crypto.randomUUID();
    message = '任务已保存。'; await refresh();
  } catch (failure) { error = String(failure); }
  finally { busy = false; render(); }
});
document.addEventListener('click', (event) => { if (event.target.closest('[data-action="schedules"]')) void open(); });
document.addEventListener('visibilitychange', poll);
window.AgentStudioSchedules = { open, close };
