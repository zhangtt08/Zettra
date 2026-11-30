import { agentConnectionLabels, canSelectAgent } from './agent-display.js';
import { renderMarkdown, copyText, installMessageActions } from './message-renderer.js';
import { runtimeRequest as bridge, collaborationStatus } from './runtime-messages.js';
const request = (payload) => bridge('collaboration', payload);
const escape = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const labels = { planning: '筹划中', running: '接力中', paused: '已暂停', completed: '已完成', ended: '已结束', queued: '待执行', dispatching: '正在提交', failed: '需重试' };
const badges = { queued: '待命', dispatching: '提交中', running: '执行中', completed: '已完成', failed: '需重试' };
const clock = (value) => {
  const date = new Date(value);
  return value && !isNaN(date) ? date.toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit' }) : '';
};
function stepList(run, openDetails) {
  return `<ol class="collab-agents" aria-label="执行步骤">${run.steps.map((step, index) => {
    const current = index === run.index && ['dispatching', 'running'].includes(step.phase);
    const editable = run.state === 'paused' && index >= run.index && step.phase === 'queued';
    const key = `step-${index}`;
    return `<li class="collab-card" ${current ? 'data-current="true" aria-current="step"' : ''}>
      <details data-relay-disclosure="${key}" ${openDetails.has(key) ? 'open' : ''}>
        <summary class="collab-card-row"><span class="collab-step-number">第 ${index + 1} 步</span><strong>${escape(name(step.configId))}</strong><span class="collab-badge" data-state="${escape(step.phase)}">${badges[step.phase] || '执行中'}</span></summary>
        <div class="collab-step-body"><p>${escape(step.instruction)}</p>${editable ? `<button class="text-button" data-relay-edit="${index}" ${busy ? 'disabled' : ''}>编辑分工</button>` : ''}</div>
      </details></li>`;
  }).join('')}</ol>`;
}
function timeline(run, open) {
  const events = [];
  if (run.plannedAt) events.push(['分工已生成', run.plannedAt]);
  for (const [index, step] of run.steps.entries()) {
    const agent = name(step.configId);
    if (step.sentAt) events.push([`${agent} 开始执行`, step.sentAt]);
    if (step.doneAt) {
      const next = run.steps[index + 1];
      const label = step.phase === 'failed' ? `${agent} 执行失败` : next ? `${agent} → ${name(next.configId)}` : `${agent} 完成`;
      events.push([label, step.doneAt]);
    }
  }
  if (run.state === 'completed' && run.steps.length) events.push(['成果已就绪', run.steps.at(-1).doneAt]);
  if (!events.length) return '';
  return `<details class="collab-timeline" data-relay-disclosure="timeline" ${open ? 'open' : ''}><summary>交接记录</summary><ol>${events.map(([label, time]) => `<li><span>${escape(label)}</span><time>${escape(clock(time))}</time></li>`).join('')}</ol></details>`;
}
const page = document.createElement('section');
page.id = 'collaboration-page'; page.hidden = true; page.setAttribute('aria-label', '多 Agent 协作');
document.querySelector('.main-pane').append(page);
const editDialog = document.createElement('dialog'); editDialog.className = 'relay-edit-dialog'; editDialog.setAttribute('aria-labelledby', 'relay-edit-title'); document.body.append(editDialog);
let agents = [], projects = [], runs = [], run = null, draft = null, selected = '', error = '', busy = false, loading = false, generation = 0, readGeneration = 0;
let result = null, resultBusy = false, resultError = '', resultGeneration = 0, editDraft = null;
const supported = () => agents.filter(canSelectAgent);
const name = (id) => agents.find((agent) => agent.id === id)?.name || id;
const assignment = ({ configId, model, instruction }) => ({ configId, instruction, ...(model ? { model } : {}) });
const fingerprint = (value) => JSON.stringify(value.steps.map(({ turnId, phase, ...step }) => [turnId, phase, assignment(step)]));
function feedback(value) { const node = page.querySelector('#relay-feedback'); if (node) { node.textContent = value; node.hidden = false; } }
installMessageActions({ container: page, turns: () => (result?.steps || []).map((step) => ({ id: step.turnId, items: [{ type: 'text', text: step.text + (step.truncated ? '\n\n（已截断，完整内容见执行对话。）' : '') }] })), toast: feedback });
function clearResults() { ++resultGeneration; result = null; resultBusy = false; resultError = ''; }
function resultReport() {
  return `# 协作成果\n\n共同目标：${result.run.goal}\n\n共同项目：${projects.find((row) => row.id === result.run.projectId)?.name || result.run.projectId || '无项目'}\n\n${result.steps.map((step, index) => `## 步骤 ${index + 1} · ${step.agentName === step.configId ? name(step.configId) : step.agentName}\n\n分工：${step.instruction}\n\n状态：${labels[step.phase] || '执行中'}\n\n${step.text || '暂无可见文本成果。'}${step.truncated ? '\n\n（本步内容已截断，完整内容见执行对话。）' : ''}`).join('\n\n')}`;
}
function newDraft() {
  const choices = supported();
  // Auto mode is the default: the lead Agent plans and assigns the steps.
  return { id: crypto.randomUUID(), goal: '', projectId: '', mode: 'auto', leadId: choices[0]?.id || '', participants: [], models: {}, steps: [
    { configId: choices[0]?.id || '', model: '', instruction: '分析目标和现有资料，明确方案、约束以及交给下一位 Agent 的具体事项。' },
    { configId: choices[1]?.id || '', model: '', instruction: '结合前一步的结果完成任务，验证产出并说明仍未解决的问题。' },
  ] };
}
// Synchronous by contract: the relay tests assert the page right after click(),
// so burst coalescing is deliberately NOT applied here.
function render() {
  const focused = page.contains(document.activeElement) ? document.activeElement.name : null;
  const sameRun = page.querySelector('#relay-detail')?.dataset.runId === run?.id;
  const openDetails = new Set(sameRun ? [...page.querySelectorAll('details[data-relay-disclosure][open]')].map((node) => node.dataset.relayDisclosure) : []);
  const activeSummary = sameRun && document.activeElement?.matches('summary') && document.activeElement.parentElement.dataset.relayDisclosure;
  const isEmpty = !draft && !run && !loading && !selected;
  page.classList.toggle('empty', isEmpty);
  page.innerHTML = `<header class="schedule-heading"><div class="schedule-titlerow"><button class="settings-back" data-relay-close>← 对话</button><h1>协作任务</h1></div><div class="schedule-heading-actions"><button class="secondary-button" data-parallel-open>并行任务</button>${isEmpty || draft ? '' : `<button class="secondary-button" data-relay-new ${busy || loading ? 'disabled' : ''}>新建接力</button>`}</div></header>
    <p class="settings-error" role="alert" ${error ? '' : 'hidden'}>${escape(error)}</p><p id="relay-feedback" role="status" hidden></p>
    <div class="relay-layout">${runs.length ? `<label class="relay-history">最近协作<select id="relay-history" ${busy || loading ? 'disabled' : ''}><option value="">选择任务</option>${runs.map((row) => `<option value="${escape(row.id)}" ${row.id === selected && !draft ? 'selected' : ''}>${escape(row.goal)} · ${labels[row.state]}</option>`).join('')}</select></label>` : ''}<div id="relay-detail"></div></div>`;
  const host = page.querySelector('#relay-detail');
  if (loading || !draft && selected && run?.id !== selected) host.innerHTML = '<p class="schedule-empty" role="status">正在读取协作任务…</p>';
  else if (draft) {
    const choices = supported();
    const agentNames = agentConnectionLabels(choices);
    const auto = draft.mode === 'auto';
    host.innerHTML = `<form id="relay-form" class="settings-form"><h2 class="relay-form-title">新建接力</h2><label class="dialog-field">目标<textarea name="goal" required maxlength="8000" rows="2" placeholder="说明任务目标和期望结果">${escape(draft.goal)}</textarea></label>
      <div class="relay-setup"><label class="dialog-field">工作区<select name="projectId"><option value="">无项目</option>${projects.map((row) => `<option value="${escape(row.id)}" ${draft.projectId === row.id ? 'selected' : ''}>${escape(row.name)}</option>`).join('')}</select></label>
      ${auto ? `<label class="dialog-field">指挥 Agent<select name="leadId" required><option value="">选择指挥</option>${choices.map((agent) => `<option value="${escape(agent.id)}" ${draft.leadId === agent.id ? 'selected' : ''}>${escape(agentNames.get(agent.id))}</option>`).join('')}</select></label>
</div>
      <div class="dialog-field"><span>参与者 <small>可选</small></span><div class="collab-chips" role="group" aria-label="参与 Agent">${choices.map((agent) => { const on = draft.participants.includes(agent.id); return `<button type="button" class="collab-chip" data-participant="${escape(agent.id)}" aria-pressed="${on}" ${on ? 'data-on="true"' : ''}>${escape(agentNames.get(agent.id))}</button>`; }).join('')}</div>
      ${draft.participants.length ? `<div class="collab-model-picks">${draft.participants.map((id) => { const agent = agents.find((row) => row.id === id); const models = agent?.models || []; if (!models.length) return ''; return `<label class="dialog-field">${escape(agentNames.get(id) || id)} 模型<select name="participant-model-${escape(id)}"><option value="">Agent 默认模型</option>${models.map((model) => `<option value="${escape(model.id)}" ${draft.models[id] === model.id ? 'selected' : ''}>${escape(model.name || model.id)}</option>`).join('')}</select></label>`; }).join('')}</div>` : ''}</div>
      ${draft.participants.length === 1 ? '<p class="settings-warning">再选一位，或清空选择。</p>' : ''}`
      : `</div><ol class="relay-steps">${draft.steps.map((step, index) => {
        const models = agents.find((agent) => agent.id === step.configId)?.models || [];
        return `<li><fieldset><legend>步骤 ${index + 1}</legend><div class="settings-form-grid"><label class="dialog-field">Agent<select name="agent-${index}" required><option value="">选择 Agent</option>${choices.map((agent) => `<option value="${escape(agent.id)}" ${step.configId === agent.id ? 'selected' : ''}>${escape(agentNames.get(agent.id))}</option>`).join('')}</select></label><label class="dialog-field">模型<select name="model-${index}"><option value="">Agent 默认模型</option>${models.map((model) => `<option value="${escape(model.id)}" ${step.model === model.id ? 'selected' : ''}>${escape(model.name || model.id)}</option>`).join('')}</select></label></div><label class="dialog-field">本步分工<textarea name="instruction-${index}" required maxlength="2000" rows="3">${escape(step.instruction)}</textarea></label><button class="text-button" type="button" data-relay-remove="${index}" ${draft.steps.length <= 2 || busy ? 'disabled' : ''}>移除此步</button></fieldset></li>`;
      }).join('')}</ol><div class="schedule-actions"><button class="secondary-button" type="button" data-relay-add ${draft.steps.length >= 6 || busy ? 'disabled' : ''}>添加步骤</button></div>`}<div class="schedule-actions relay-submit-actions"><button class="secondary-button" type="button" data-relay-mode ${busy ? 'disabled' : ''}>${auto ? '手动分工' : '自动分工'}</button><button class="primary-button" type="submit" ${(auto ? choices.length < 1 : choices.length < 2) || busy ? 'disabled' : ''}>${busy ? '正在提交…' : '开始接力'}</button><button class="text-button" type="button" data-relay-cancel>取消</button></div>${choices.length < 2 ? '<p class="settings-warning">请在设置中连接至少两个 Agent。</p>' : ''}</form>`;
    if (busy) for (const control of host.querySelectorAll('input, select, textarea, button')) control.disabled = true;
  } else if (run) {
    const planning = run.state === 'planning';
    const active = ['running', 'paused', 'planning'].includes(run.state);
    const needsPermission = active && run.waiting;
    const failedStep = run.state === 'paused' && run.steps[run.index]?.phase === 'failed';
    const done = run.steps.filter((step) => step.phase === 'completed').length;
    const project = projects.find((row) => row.id === run.projectId)?.name || run.projectId;
    const meta = [project, run.leadId && `指挥 ${name(run.leadId)}`].filter(Boolean);
    host.dataset.runId = run.id;
    host.innerHTML = `<header class="relay-run-header"><h2>${escape(run.goal)}</h2><p class="relay-run-status" role="status"><strong>${needsPermission ? '等待权限确认' : run.handedOff ? '已转入并行执行' : labels[run.state]}</strong>${run.steps.length ? `<span>已完成 ${done}/${run.steps.length} 步</span>` : ''}${meta.length ? `<span>${escape(meta.join(' · '))}</span>` : ''}</p></header>
      ${run.error ? failedStep
        ? `<details class="relay-issue" data-relay-disclosure="issue" ${openDetails.has('issue') ? 'open' : ''}><summary><span>第 ${run.index + 1} 步未完成</span><span class="relay-issue-label">查看原因</span></summary><p>${escape(run.error)}</p></details>`
        : `<p class="relay-issue" role="status">${escape(run.error)}</p>` : ''}
      <div class="schedule-actions relay-run-actions">
        <button class="${needsPermission || run.state === 'running' ? 'primary' : 'secondary'}-button" data-relay-view ${busy ? 'disabled' : ''}>${needsPermission ? '打开对话确认权限' : '执行对话'}</button>
        ${run.state === 'running' ? `<button class="secondary-button" data-relay-action="pause" ${busy ? 'disabled' : ''}>暂停接力</button>` : ''}
        ${run.state === 'paused' || planning ? `<button class="${needsPermission ? 'secondary' : 'primary'}-button" data-relay-action="resume" ${busy ? 'disabled' : ''}>${planning ? (run.error ? '继续分工' : '刷新进度') : (failedStep ? '重试当前步骤' : '继续接力')}</button>` : ''}
        ${run.handedOff ? '<button type="button" class="primary-button" data-relay-parallel>查看并行任务</button>' : `<button class="${active ? 'secondary' : 'primary'}-button" data-relay-results ${busy || resultBusy ? 'disabled' : ''}>${resultBusy ? '读取中…' : result ? '刷新成果' : '查看成果'}</button>`}
        ${active ? `<button class="text-button" data-relay-action="end" ${busy ? 'disabled' : ''}>结束接力</button>` : ''}
      </div>
      ${run.state === 'running' || (planning && !run.error) || run.steps[run.index]?.phase === 'running' ? '<p class="settings-hint relay-action-hint">停止当前回合请打开执行对话。</p>' : ''}
      ${run.steps.length ? stepList(run, openDetails) : ''}
      ${timeline(run, openDetails.has('timeline'))}
      <div class="schedule-actions relay-secondary-actions">${run.projectId ? `<button class="text-button" data-project-review="${escape(run.projectId)}" data-review-label="共享工作区的全部修改">项目文件与差异</button>` : ''}<button class="text-button" data-relay-reuse ${busy ? 'disabled' : ''}>复用分工</button></div>
      <p class="settings-error" role="alert" ${resultError ? '' : 'hidden'}>${escape(resultError)}</p>`;
    if (result?.run.id === run.id) {
      const outdated = fingerprint(result.run) !== fingerprint(run);
      host.insertAdjacentHTML('beforeend', `<section class="relay-results" aria-label="协作成果"><div class="relay-step-heading"><h2>协作成果</h2><button class="secondary-button" data-relay-copy-report ${outdated || resultBusy ? 'disabled' : ''}>复制汇总</button></div>${outdated ? '<p class="schedule-zone">请刷新成果后复制。</p>' : ''}${result.steps.map((step, index) => `<article><h3>步骤 ${index + 1} · ${escape(step.agentName === step.configId ? name(step.configId) : step.agentName)} <span class="schedule-tag">${labels[step.phase] || '执行中'}</span></h3>${step.text ? `<div class="markdown">${renderMarkdown(step.text, `relay:${result.run.id}:${step.turnId}`)}</div><button class="copy-reply" data-copy-turn="${step.turnId}">复制回复</button>` : '<p class="schedule-zone">暂无可见文本成果。</p>'}${step.truncated ? '<p class="settings-warning">本步内容较长，已截断显示；完整内容请打开执行对话。</p>' : ''}</article>`).join('')}</section>`);
    }
  } else host.innerHTML = `<div class="schedule-editor-empty"><h2>接力协作</h2><p>写下目标，Agent 分工后依次执行。</p><button class="primary-button" data-relay-new>创建第一个协作</button></div>`;
  if (activeSummary) page.querySelector(`[data-relay-disclosure="${CSS.escape(activeSummary)}"] > summary`)?.focus({ preventScroll: true });
  if (focused) [...page.querySelectorAll('[name]')].find((node) => node.name === focused)?.focus({ preventScroll: true });
}
function adopt(value) { runs = value.runs; run = value.run; selected = run?.id || ''; error = value.error || ''; if (result && result.run.id !== selected) { result = null; resultError = ''; } }
async function readResults() {
  if (!run || busy || resultBusy) return;
  const id = run.id, current = generation, read = ++resultGeneration; resultBusy = true; resultError = ''; render();
  try {
    const value = await request({ action: 'results', id });
    if (current !== generation || read !== resultGeneration || run?.id !== id || draft) return;
    if (fingerprint(value.run) !== fingerprint(run)) throw new Error('进度已变化，请刷新成果');
    result = value;
  } catch (failure) { if (current === generation && read === resultGeneration && run?.id === id) resultError = String(failure); }
  finally { if (read === resultGeneration) { resultBusy = false; if (!page.hidden) render(); } }
}
function openEdit(index) {
  if (busy || !run || run.state !== 'paused' || index < run.index || run.steps[index]?.phase !== 'queued') return;
  editDraft = { id: run.id, index, steps: run.steps.map(assignment), expectedTurnIds: run.steps.map((step) => step.turnId) };
  const step = run.steps[index];
  editDialog.innerHTML = `<form id="relay-edit-form"><h2 id="relay-edit-title">调整步骤 ${index + 1}</h2><p class="schedule-zone">只修改这一步尚未提交的分工，保存后继续保持暂停。</p><p id="relay-edit-error" class="settings-error" role="alert" hidden></p><label class="dialog-field">Agent<select name="relayAgent" required><option value="">选择 Agent</option>${supported().map((agent) => `<option value="${escape(agent.id)}" ${agent.id === step.configId ? 'selected' : ''}>${escape(agent.name)}</option>`).join('')}</select></label><label class="dialog-field">模型<select name="relayModel"></select></label><label class="dialog-field">本步分工<textarea name="relayInstruction" required maxlength="2000" rows="5">${escape(step.instruction)}</textarea></label><div class="schedule-actions"><button class="primary-button" type="submit">保存此步</button><button class="secondary-button" type="button" data-relay-edit-cancel>取消</button></div></form>`;
  editModels(step.model || ''); editDialog.showModal();
}
function editModels(selected = '') {
  const agent = editDialog.querySelector('[name="relayAgent"]').value, models = agents.find((row) => row.id === agent)?.models || [];
  editDialog.querySelector('[name="relayModel"]').innerHTML = `<option value="">Agent 默认模型</option>${selected && !models.some((model) => model.id === selected) ? `<option value="${escape(selected)}" selected>${escape(selected)}（原选择）</option>` : ''}${models.map((model) => `<option value="${escape(model.id)}" ${model.id === selected ? 'selected' : ''}>${escape(model.name || model.id)}</option>`).join('')}`;
}
async function refresh() {
  if (page.hidden || draft || loading || busy) return;
  const current = generation, read = ++readGeneration;
  try { const result = await request({ action: 'list', ...(selected ? { id: selected } : {}) }); if (current !== generation || read !== readGeneration || draft) return; if (JSON.stringify({ runs, run, error }) !== JSON.stringify({ runs: result.runs, run: result.run, error: result.error || '' })) { adopt(result); render(); } }
  catch (failure) { if (current === generation && read === readGeneration) { error = String(failure); render(); } }
}
async function open(id) {
  if (id) { selected = id; draft = null; clearResults(); }
  window.AgentStudioRuntime?.close(); window.AgentStudioSchedules?.close(); window.AgentStudioNotices?.close();
  page.hidden = false; document.documentElement.classList.add('collaboration-open');
  page.classList.add('entering'); setTimeout(() => page.classList.remove('entering'), 240);
  document.querySelector('[data-action="collaboration"]').classList.add('active');
  const current = ++generation; loading = true; error = ''; render();
  try {
    await window.AgentStudioRuntime.ensureReady();
    if (current !== generation) return;
    const [catalog, directories, result] = await Promise.all([bridge('chatCatalog'), bridge('projects'), request({ action: 'list', ...(selected ? { id: selected } : {}) })]);
    if (current !== generation) return;
    agents = catalog; projects = directories; adopt(result); loading = false; render(); void refresh();
  } catch (failure) { if (current === generation) { loading = false; error = String(failure); render(); } }
}
function close() {
  if (editDialog.open) editDialog.close();
  ++resultGeneration; resultBusy = false;
  ++generation; loading = false; page.hidden = true; document.documentElement.classList.remove('collaboration-open');
  document.querySelector('[data-action="collaboration"]').classList.remove('active');
}
async function mutate(payload) {
  if (busy) return;
  const current = generation; busy = true; error = ''; render(); let applied = false, failureText = '';
  try {
    const result = await request(payload);
    applied = true;
    if (payload.action === 'start' && draft?.id === payload.id) draft = null;
    if (current === generation) adopt(result);
  }
  catch (failure) { failureText = String(failure); if (current === generation) error = failureText; }
  finally { busy = false; if (!page.hidden) { render(); void refresh(); } }
  return { applied, error: failureText };
}
page.addEventListener('input', (event) => {
  if (!draft) return;
  const field = event.target.name;
  if (['goal', 'projectId', 'leadId'].includes(field)) draft[field] = event.target.value;
  else { const match = /^(agent|model|instruction)-(\d+)$/.exec(field || ''); if (match) { const step = draft.steps[Number(match[2])]; step[match[1] === 'agent' ? 'configId' : match[1]] = event.target.value; } }
});
page.addEventListener('click', (event) => {
  const chip = event.target.closest('[data-participant]');
  if (chip && draft && draft.mode === 'auto' && !busy) {
    const id = chip.dataset.participant;
    const index = draft.participants.indexOf(id);
    if (index >= 0) { draft.participants.splice(index, 1); delete draft.models[id]; } else draft.participants.push(id);
    render();
  }
});
page.addEventListener('change', (event) => {
  if (draft && event.target.name?.startsWith('agent-')) { draft.steps[Number(event.target.name.slice(6))].model = ''; render(); }
  if (draft && draft.mode === 'auto' && event.target.name?.startsWith('participant-model-')) { const id = event.target.name.slice('participant-model-'.length); if (event.target.value) draft.models[id] = event.target.value; else delete draft.models[id]; window.__dbgChange = id + '=' + event.target.value + ' models=' + JSON.stringify(draft.models); }
  if (event.target.id === 'relay-history' && event.target.value) { selected = event.target.value; draft = null; clearResults(); render(); void refresh(); }
});
page.addEventListener('submit', (event) => {
  if (event.target.id !== 'relay-form' || !draft) return;
  event.preventDefault();
  if (draft.mode === 'auto') { if (!draft.leadId) return;
    window.__dbgSubmit = 'participants=' + JSON.stringify(draft.participants) + ' models=' + JSON.stringify(draft.models);
    const models = {}; for (const id of draft.participants) if (draft.models[id]) models[id] = draft.models[id];
    void mutate({ action: 'start', id: draft.id, goal: draft.goal, ...(draft.projectId ? { projectId: draft.projectId } : {}), leadId: draft.leadId,
      ...(draft.participants.length >= 2 ? { participants: [...draft.participants], ...(Object.keys(models).length ? { models } : {}) } : {}) }); return; }
  const steps = draft.steps.map((step) => ({ configId: step.configId, instruction: step.instruction, ...(step.model ? { model: step.model } : {}) }));
  void mutate({ action: 'start', id: draft.id, goal: draft.goal, projectId: draft.projectId || undefined, steps });
});
page.addEventListener('click', (event) => {
  if (event.target.closest('[data-relay-close]')) close();
  if (event.target.closest('[data-relay-cancel]') && !busy) {
    draft = null; error = ''; render(); page.querySelector('[data-relay-new]')?.focus();
  }
  if (event.target.closest('[data-relay-new]') && !busy && !loading) { draft = newDraft(); clearResults(); error = ''; render(); page.querySelector('[name="goal"]').focus(); }
  if (event.target.closest('[data-relay-mode]') && draft && !busy) { draft.mode = draft.mode === 'auto' ? 'manual' : 'auto'; render(); return; }
  if (event.target.closest('[data-relay-reuse]') && run && !busy) { draft = { id: crypto.randomUUID(), goal: run.goal, projectId: run.projectId || '', mode: run.leadId ? 'auto' : 'manual', leadId: run.leadId || '', steps: run.steps.map((step) => ({ ...assignment(step), model: step.model || '' })) }; clearResults(); error = ''; render(); page.querySelector('[name="goal"]').focus(); }
  const editing = event.target.closest('[data-relay-edit]'); if (editing) openEdit(Number(editing.dataset.relayEdit));
  if (event.target.closest('[data-relay-results]')) void readResults();
  if (event.target.closest('[data-relay-parallel]') && run?.handedOff) void window.AgentStudioParallel.open({ id: run.id });
  if (event.target.closest('[data-relay-copy-report]') && result && run && fingerprint(result.run) === fingerprint(run)) {
    const current = generation;
    void copyText(resultReport()).then(() => { if (current === generation) feedback('成果汇总已复制'); }).catch((failure) => { if (current === generation) feedback(String(failure)); });
  }
  if (event.target.closest('[data-relay-add]') && draft && draft.steps.length < 6 && !busy) { draft.steps.push({ configId: supported()[draft.steps.length % supported().length]?.id || '', model: '', instruction: '' }); render(); }
  const remove = event.target.closest('[data-relay-remove]'); if (remove && draft && draft.steps.length > 2 && !busy) { draft.steps.splice(Number(remove.dataset.relayRemove), 1); render(); }
  const action = event.target.closest('[data-relay-action]'); if (action && run) void mutate({ action: action.dataset.relayAction, id: run.id });
  if (event.target.closest('[data-relay-view]') && run) { const id = run.sessionId; close(); window.dispatchEvent(new CustomEvent('agent-studio:open-session', { detail: id })); }
});
editDialog.addEventListener('change', (event) => { if (event.target.name === 'relayAgent') editModels(); });
editDialog.addEventListener('click', (event) => { if (event.target.closest('[data-relay-edit-cancel]')) editDialog.close(); });
editDialog.addEventListener('close', () => { editDraft = null; });
editDialog.addEventListener('submit', async (event) => {
  if (event.target.id !== 'relay-edit-form' || !editDraft || busy) return;
  event.preventDefault(); const editing = editDraft, current = generation, values = new FormData(event.target);
  const steps = structuredClone(editing.steps); steps[editing.index] = assignment({ configId: values.get('relayAgent'), model: values.get('relayModel'), instruction: values.get('relayInstruction') });
  const controls = [...editDialog.querySelectorAll('select, textarea, button')]; controls.forEach((node) => { node.disabled = true; });
  const outcome = await mutate({ action: 'edit', id: editing.id, expectedTurnIds: editing.expectedTurnIds, steps });
  controls.forEach((node) => { node.disabled = false; });
  if (editDraft !== editing || current !== generation) return;
  if (outcome.applied) { editDialog.close(); feedback('后续分工已保存，未自动继续接力'); }
  else { const node = editDialog.querySelector('#relay-edit-error'); node.textContent = outcome.error; node.hidden = false; }
});
document.addEventListener('click', (event) => { if (event.target.closest('[data-action="collaboration"]')) void open(); });
window.__TAURI__.event.listen('desktop:collaboration', ({ payload: raw }) => {
  const payload = collaborationStatus(raw);
  window.dispatchEvent(new CustomEvent('agent-studio:collaboration', { detail: payload }));
  if (page.hidden || draft || loading || busy) return;
  if (selected && payload?.run?.id === selected && Array.isArray(payload.runs)) {
    ++readGeneration;
    if (JSON.stringify({ runs, run, error }) !== JSON.stringify({ runs: payload.runs, run: payload.run, error: payload.error || '' })) {
      adopt(payload);
      render();
    }
  } else void refresh();
});
window.AgentStudioCollaboration = { open, close };
