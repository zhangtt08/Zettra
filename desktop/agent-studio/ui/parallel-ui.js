import { agentConnectionLabels, canSelectAgent } from './agent-display.js';
import { renderMarkdown, installMessageActions, copyText } from './message-renderer.js';
import { runtimeRequest as bridge, runtimeMessage } from './runtime-messages.js';
const request = (payload) => bridge('parallel', payload);
const escape = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const labels = { planning: '主 Agent 正在阅读目标并拆分并行分支…', preparing: '准备独立工作区', running: '并行执行', merging: '汇入修改', reviewing: '汇总与审阅', paused: '已暂停', completed: '已完成，待验收', ended: '已结束', queued: '待执行', dispatching: '提交中', sealing: '冻结节点成果', failed: '需核对' };
const dialog = document.createElement('dialog'); dialog.id = 'parallel-dialog'; dialog.className = 'workspace-dialog'; dialog.setAttribute('aria-labelledby', 'parallel-title'); document.body.append(dialog);
let agents = [], projects = [], runs = [], run = null, draft = null, results = null, busy = false, error = '', generation = 0, reading = false;
let audit = null, revisionDraft = null;
let retryDraft = null;
let recoveryPreview = null;
let mergePreview = null;
let contextOpen = false, contextDraft = null, inputPreview = null;
let delivery = null;
let deliveryHistory = null;
let deliveryReviewer = null;
const name = (id) => agents.find((agent) => agent.id === id)?.name || id;
function deliveryHistoryPanel() {
  return `<div class="schedule-actions"><button class="text-button" data-delivery-history>${deliveryHistory ? '刷新交付记录' : '读取交付记录'}</button>${deliveryHistory ? '<button class="text-button" data-delivery-history-close>收起记录</button>' : ''}</div>${deliveryHistory ? `<p class="schedule-zone">仅主动读取清单；选择记录后才校验说明与补丁。历史交付不代表当前文件已验收；新增导出后可刷新。</p><ul class="review-file-list" aria-label="交付记录">${deliveryHistory.entries.map((entry) => `<li><button class="text-button" data-delivery-id="${entry.deliveryId}" ${entry.error ? 'disabled' : ''}>${escape(entry.deliveryId.slice(0, 8))} · ${entry.tree ? escape(entry.tree.slice(0, 12)) : '不可读取'}</button><span>${entry.error ? escape(runtimeMessage(entry.error, "parallel")) : `${entry.turnId === run.reviewer.turnId ? '当前审阅' : '历史审阅'} · ${delivery?.deliveryId === entry.deliveryId ? '本次读取已校验' : '待校验'}`}</span></li>`).join('') || '<li>此任务尚无交付记录</li>'}</ul>${deliveryHistory.truncated ? '<p class="settings-warning">仅列出最近50份；其余导出在任务目录中保留。</p>' : ''}` : ''}`;
}
async function publishDelivery() {
  if (!delivery || !run || delivery.id !== run.id || delivery.turnId !== run.reviewer.turnId) return;
  if (!window.AgentStudioDesktop?.preferences?.outputRoot) return;
  try { delivery.published = await window.AgentStudioDesktop.publishDeliverable(delivery.folder, run.goal); }
  catch (failure) { error = `产出目录发布失败：${failure}`; }
  render();
}
function deliveryPanel() {
  const accepted = run.state === 'completed' && audit?.review.tree === run.acceptance?.tree && run.acceptance?.turnId === run.reviewer.turnId;
  const published = delivery?.published?.path;
  const snapshot = delivery?.tree ? escape(delivery.tree.slice(0, 12)) : '—';
  const rows = !delivery
    ? ''
    : published
      ? `<p role="status">已发布到产出目录 · 快照 ${snapshot}</p><pre class="context-preview" tabindex="0" aria-label="产出目录">${escape(published)}</pre><div class="schedule-actions"><button class="text-button" data-delivery-reveal>在文件夹显示</button><button class="text-button" data-delivery-copy>复制目录</button></div><details><summary>预览成果说明与应用数据备份位置</summary><pre class="context-preview" tabindex="0" aria-label="成果说明">${escape(delivery.report)}</pre><button class="text-button" data-delivery-report-copy>复制说明</button><pre class="context-preview" tabindex="0" aria-label="备份目录">${escape(delivery.folder)}</pre></details>`
      : `<p role="status">已导出快照 ${snapshot}</p><pre class="context-preview" tabindex="0" aria-label="交付目录">${escape(delivery.folder)}</pre><button class="text-button" data-delivery-copy>复制目录</button><details><summary>预览成果说明</summary><pre class="context-preview" tabindex="0" aria-label="成果说明">${escape(delivery.report)}</pre><button class="text-button" data-delivery-report-copy>复制说明</button></details>${window.AgentStudioDesktop?.preferences?.outputRoot ? '' : '<p class="schedule-zone">在 设置→通用→产出目录 保存根目录后，新导出会自动发布到 deliverables\\日期-任务名\\。</p>'}`;
  return `<div class="parallel-delivery"><details class="collab-disclosure" data-disclosure="delivery" aria-label="本地交付" ${accepted || delivery || deliveryHistory ? 'open' : ''}>
    <summary>本地交付</summary>
    <p class="schedule-zone">导出说明、补丁和 SHA-256 清单。设置产出目录后，导出的文件会自动放入该目录，并在应用数据中保留备份。</p>
    <div class="schedule-actions"><button class="secondary-button" data-parallel-deliver ${accepted ? '' : 'disabled'}>导出已验收成果</button></div>
    ${delivery ? rows : accepted ? '' : '<p class="schedule-zone">标记当前快照已验收后即可导出。</p>'}
  </details></div>`;
}
function contextPanel() {
  const notes = run.context || { revision: 0, text: '' }, editable = ['paused', 'completed'].includes(run.state);
  const entries = [...run.steps.map((step, index) => ({ ...step, label: `分支 ${index + 1}` })), { ...run.reviewer, label: '当前汇总' }, ...(run.reviewHistory || []).map((step, index) => ({ ...step, label: `汇总历史 ${index + 1}` })), ...run.steps.flatMap((step, index) => (step.attempts || []).map((entry, attempt) => ({ ...entry, label: `分支 ${index + 1} 前次 ${attempt + 1}` })))];
  return `<section class="review-checklist" id="parallel-context" aria-label="共享上下文"><div class="schedule-editor-header"><h3>共享上下文 · 笔记 v${notes.revision}</h3><button class="text-button" data-context-reload>重新读取笔记</button></div><p class="schedule-zone">笔记仅供后续尚未提交的回合参考。保存不调用模型；已发送输入与未知回执重试保持原快照。</p><form id="parallel-notes-form" class="settings-form"><label class="dialog-field">共享笔记<textarea name="contextNotes" maxlength="4000" rows="4" ${editable ? '' : 'readonly'}>${escape(contextDraft?.id === run.id ? contextDraft.text : notes.text)}</textarea></label>${contextDraft?.id === run.id && contextDraft.expectedRevision !== notes.revision ? '<p class="settings-warning">笔记版本已变化，草稿保留；请重新读取后编辑，旧版本不能覆盖新笔记。</p>' : ''}<button class="secondary-button" type="submit" ${!editable ? 'disabled' : ''}>保存笔记</button>${!editable ? '<p class="schedule-zone">暂停任务后可编辑笔记；不会改写当前执行输入。</p>' : ''}</form><h4>输入与交接来源</h4><ul class="review-file-list">${entries.map((step) => `<li><button class="text-button" data-context-input="${step.turnId}" ${!step.inputDigest ? 'disabled' : ''}>${escape(step.label)} · ${escape(name(step.configId))}</button><span>${step.inputDigest ? `笔记 v${step.notesRevision}` : '尚未冻结 / 旧版回合'}</span></li>`).join('')}</ul>${inputPreview?.id === run.id ? `<p class="schedule-zone">冻结输入 ${escape(inputPreview.turnId)} · 笔记 v${inputPreview.notes.revision}。此处是桌面发送内容；完整执行结果仍在原对话。</p><pre class="context-preview" tabindex="0" aria-label="冻结的桌面输入">${escape(inputPreview.input.text)}</pre><details><summary>此输入使用的完整笔记</summary><pre class="context-preview">${escape(inputPreview.notes.text || '（空）')}</pre></details><button class="text-button" data-context-copy>复制冻结输入</button>` : '<p class="schedule-zone">选择已有快照的输入，核对该回合实际采用的笔记和交接文本；旧版输入请查看完整执行对话。</p>'}</section>`;
}
function reviewPanel() {
  const current = audit?.run.id === run.id && audit.run.reviewer.turnId === run.reviewer.turnId ? audit.review : null;
  const round = (run.reviewHistory?.length || 0) + 1;
  const canRevise = run.state === 'completed' || run.state === 'paused' && run.resumeState === 'reviewing';
  const accepted = run.acceptance?.tree === current?.tree && run.acceptance?.turnId === run.reviewer.turnId;
  const fileButton = (file) => `<button class="text-button" data-project-review="${escape(run.review.projectId)}" data-review-file-target="${escape(file)}" data-review-label="审阅工作区 · 相对任务基准">${escape(file)}</button>`;
  return `<section class="review-checklist" aria-label="成果验收">
    <div class="schedule-editor-header"><h3>成果验收</h3><span class="schedule-tag">第 ${round} 轮审阅</span></div>
    ${current ? `
      <p role="status">候选快照 ${escape(current.tree.slice(0, 12))} · ${accepted ? '此快照已标记验收' : run.acceptance ? '文件已变化，当前快照尚未验收' : '待验收'}</p>
      ${current.unmerged.length ? `<p class="settings-warning">Git 索引仍有未解决冲突：${current.unmerged.map(fileButton).join('、')}</p>` : ''}
      <ul class="review-file-list">${current.files.map((row) => `<li>${fileButton(row.file)}<span>${row.binary ? '二进制' : `+${row.add} −${row.del}`}</span></li>`).join('') || '<li>相对任务基准没有文件修改</li>'}</ul>
      ${current.truncated ? '<p class="settings-warning">清单已截断，不能在此标记完整验收。</p>' : ''}
      <p class="schedule-zone">验收记录当前快照。应用改动需手动合入。</p>
    ` : '<p class="schedule-zone">核对文件差异、冲突状态和验证报告。</p>'}
    <div class="schedule-actions">
      ${current ? `<button class="secondary-button" data-parallel-accept ${run.state !== 'completed' || current.unmerged.length || current.truncated || accepted ? 'disabled' : ''}>${accepted ? '已记录此快照' : '标记此快照已验收'}</button>` : ''}
      <button class="${current ? 'text' : 'primary'}-button" data-parallel-audit>${current ? '刷新清单' : '查看候选改动'}</button>
      ${canRevise ? '<button class="text-button" data-parallel-revise>追加修订要求</button>' : ''}
    </div>
    ${revisionDraft?.id === run.id ? `<form id="parallel-revision-form" class="settings-form"><label class="dialog-field">交给汇总 Agent 的修订要求<textarea name="revisionInstruction" rows="4" maxlength="2000" required>${escape(revisionDraft.instruction)}</textarea></label><p class="schedule-zone">继续同一审阅工作区与私有对话，保留前轮结果，提交新的修订回合。</p><div class="schedule-actions"><button class="primary-button" type="submit">提交修订</button><button class="secondary-button" type="button" data-parallel-revision-close>收起</button></div></form>` : ''}${run.reviewHistory?.length ? `<details data-disclosure="reviews"><summary>前 ${run.reviewHistory.length} 轮审阅记录</summary><ol>${run.reviewHistory.map((step, index) => `<li>第 ${index + 1} 轮 · ${escape(step.instruction)} <button class="text-button" data-parallel-session="${step.sessionId}">完整对话</button></li>`).join('')}</ol></details>` : ''}
  </section>`;
}
installMessageActions({ container: dialog, turns: () => (results?.steps || []).map((step) => ({ id: step.turnId, items: [{ type: 'text', text: step.text + (step.truncated ? '\n（已截断，完整内容见执行对话。）' : '') }] })), toast: (message) => { const node = dialog.querySelector('[role="alert"]'); if (node) node.textContent = message; } });
function render() {
  if (delivery && (delivery.id !== run?.id || deliveryReviewer !== run?.reviewer.turnId)) delivery = null;
  deliveryReviewer = run?.reviewer.turnId;
  if (deliveryHistory && deliveryHistory.id !== run?.id) deliveryHistory = null;
  const focused = dialog.contains(document.activeElement) ? document.activeElement : null;
  const scroll = dialog.querySelector('.parallel-dialog-body')?.scrollTop || 0;
  const viewId = draft?.id || run?.id || '';
  const sameView = dialog.dataset.viewId === viewId;
  const openDetails = new Set(sameView ? [...dialog.querySelectorAll('details[data-disclosure][open]')].map((node) => node.dataset.disclosure) : []);
  const focusedSummary = sameView && focused?.matches('summary') ? focused.parentElement.dataset.disclosure : '';
  const selection = typeof focused?.selectionStart === 'number' ? [focused.selectionStart, focused.selectionEnd] : null;
  dialog.dataset.viewId = viewId;
  const history = runs.length ? `<select id="parallel-history" name="parallelHistory" aria-label="最近并行任务"><option value="">最近任务</option>${runs.map((row) => `<option value="${escape(row.id)}" ${run?.id === row.id && !draft ? 'selected' : ''}>${escape(row.goal.slice(0, 60))} · ${labels[row.state]}</option>`).join('')}</select>` : '';
  dialog.innerHTML = `<header class="schedule-editor-header">
    <h2 id="parallel-title">${draft ? '新建并行任务' : '并行协作'}</h2>
    <div class="parallel-header-actions">${history}${!draft && run ? '<button class="text-button" data-parallel-new>新建</button>' : ''}<button class="secondary-button" data-parallel-close>关闭</button></div>
  </header><div class="parallel-dialog-body"><p class="settings-error" role="alert" ${error ? '' : 'hidden'}>${escape(error)}</p><div id="parallel-detail" class="parallel-main"></div></div>
  ${draft ? '<footer class="parallel-dialog-footer"><p>从最近一次 Git 提交创建工作区，审阅后手动合入。</p><button class="primary-button" type="submit" form="parallel-form">开始并行</button></footer>' : ''}`;
  const host = dialog.querySelector('#parallel-detail');
  if (draft) {
    const choices = agents.filter(canSelectAgent);
    const agentNames = agentConnectionLabels(choices);
    const fields = (step, index, review = false) => `<fieldset><legend>${review ? '汇总与验证' : `并行分支 ${index + 1}`}</legend><label class="dialog-field">Agent<select name="agent-${index}" required>${agentNames.has(step.configId) ? '' : '<option value="">选择 Agent</option>'}${choices.map((agent) => `<option value="${escape(agent.id)}" ${agent.id === step.configId ? 'selected' : ''}>${escape(agentNames.get(agent.id))}</option>`).join('')}</select></label><label class="dialog-field">分工<textarea name="instruction-${index}" required maxlength="2000" rows="2" placeholder="写清负责范围和验证方式">${escape(step.instruction)}</textarea></label></fieldset>`;
    const projectOptions = projects.filter((project) => !runs.some((row) => [...(row.lanes || []), row.review].some((lane) => lane?.projectId === project.id)));
    host.innerHTML = `<form id="parallel-form" class="settings-form parallel-form">
      <div class="parallel-setup">
        <label class="dialog-field">目标<textarea name="goal" required maxlength="8000" rows="2">${escape(draft.goal)}</textarea></label>
        <label class="dialog-field">Git 项目<select name="projectId" required><option value="">选择项目</option>${projectOptions.map((project) => `<option value="${escape(project.id)}" ${draft.projectId === project.id ? 'selected' : ''}>${escape(project.name)}</option>`).join('')}</select></label>
      </div>
      <label class="desktop-preference parallel-auto-switch"><input type="checkbox" name="auto" ${draft.auto ? 'checked' : ''}><span>让 Agent 自动分工</span></label>
      <details class="parallel-notes" data-disclosure="notes" ${!sameView && draft.notes ? 'open' : ''}><summary>共享笔记</summary><label class="dialog-field"><span class="sr-only">共享笔记</span><textarea name="notes" maxlength="4000" rows="2">${escape(draft.notes || '')}</textarea></label></details>
      ${draft.auto ? `<fieldset class="parallel-auto"><legend>参与 Agent（至少两位）</legend><div class="parallel-participants">${choices.map((agent) => `<label class="desktop-preference parallel-participant"><input type="checkbox" name="participant" value="${escape(agent.id)}" ${draft.participants.includes(agent.id) ? 'checked' : ''}><span>${escape(agentNames.get(agent.id))}</span></label>`).join('')}</div></fieldset>` : `<div class="parallel-branch-toolbar"><h3 class="collab-section-title">分支任务</h3><div class="schedule-actions"><button class="text-button" type="button" data-parallel-count>添加分支</button></div></div>
      <div class="parallel-assignments">${draft.steps.map((step, index) => fields(step, index)).join('')}${fields(draft.reviewer, 'reviewer', true)}</div>`}
    </form>`;
  } else if (run) {
    const steps = [...run.steps, run.reviewer];
    const done = run.steps.filter((step) => step.phase === 'completed').length;
    const active = ['running', 'reviewing'].includes(run.state);
    const status = run.state === 'completed' && run.acceptance ? '已完成' : labels[run.state];
    const hasReplies = results?.steps.some((step) => step.text);
    host.innerHTML = `<header class="relay-run-header"><h3>${escape(run.goal)}</h3>
      <p class="relay-run-status" role="status"><strong>${status}</strong><span>${done}/${run.steps.length} 个分支完成</span></p>
    </header>
    ${run.error ? `<p class="settings-warning">${escape(run.error)}</p>` : ''}
    <div class="schedule-actions">
      ${active ? '<button class="secondary-button" data-parallel-action="pause">暂停后续派发</button>' : run.state === 'paused' && run.resumeState ? '<button class="primary-button" data-parallel-action="resume">核对后继续</button>' : ''}
      <button class="text-button" data-parallel-results>${results ? '刷新执行回复' : '查看执行回复'}</button>
    </div>
    ${results && !hasReplies ? '<p class="schedule-zone" role="status">暂时没有可见的执行回复。</p>' : ''}
    <details class="collab-disclosure" data-disclosure="task"><summary>任务详情</summary>
      ${run.base ? `<p class="schedule-zone">Git 基准 ${escape(run.base.slice(0, 12))}${run.dirty ? ' · 原目录的未提交内容仍留在原处' : ''}</p>` : ''}
      ${active ? '<p class="schedule-zone">打开分支对话可停止或授权当前回合。</p>' : ''}
      <div class="schedule-actions"><button class="text-button" data-context-toggle aria-expanded="${contextOpen}" aria-controls="parallel-context">${contextOpen ? '收起共享上下文' : '共享上下文'}</button>
        <button class="text-button" data-project-context="${escape(run.projectId)}">项目资料</button>
        ${run.review && !['preparing', 'running', 'merging'].includes(run.state) ? '<button class="text-button" data-parallel-reuse>复用分工</button>' : ''}
        ${!['preparing', 'merging', 'ended', 'completed'].includes(run.state) ? '<button class="text-button" data-parallel-action="end">结束调度</button>' : ''}
      </div>
    </details>
    <ol class="relay-steps">${steps.map((step, index) => {
      const lane = index === run.steps.length ? run.review : run.lanes?.[index];
      const label = `${index === run.steps.length ? '汇总审阅' : `分支 ${index + 1}`} · ${name(step.configId)}`;
      const output = results?.run.id === run.id ? results.steps[index] : null;
      const phase = step.phase === 'completed' ? '已完成' : step.phase === 'running' ? '执行中' : labels[step.phase] || '执行中';
      return `<li>
        <div class="relay-step-heading"><strong>${escape(label)}</strong><span class="schedule-tag">${step.releaseChecks ? '确认调用收尾' : step.waiting ? '等待权限' : phase}</span></div>
        <div class="schedule-actions">${step.phase !== 'queued' ? `<button class="text-button" data-parallel-session="${escape(step.sessionId)}">${step.waiting ? '打开对话确认权限' : '执行对话'}</button>` : ''}${lane ? `<button class="text-button" data-project-review="${escape(lane.projectId)}" data-review-label="${escape(label)}">文件与差异</button>` : ''}</div>
        <details class="collab-disclosure" data-disclosure="branch-${index}"><summary>分工详情</summary>
          <p>${escape(step.instruction)}</p>
          ${step.dependsOn?.length ? `<p class="schedule-zone">依赖分支 ${step.dependsOn.map((dep) => dep + 1).join('、')} · ${step.phase === 'queued' ? '等待上游成果确认' : '依赖成果已冻结汇入'}</p>` : ''}
          ${lane ? `<p class="schedule-zone">${escape(lane.path)}</p>` : ''}
        </details>
        ${output?.text ? `<div class="markdown" tabindex="-1" aria-label="${escape(label)}的回复">${renderMarkdown(output.text, `parallel:${run.id}:${step.turnId}`)}</div><button class="copy-reply" data-copy-turn="${escape(step.turnId)}">复制回复</button>${output.truncated ? '<p class="settings-warning">回复已截断，完整内容见执行对话。</p>' : ''}` : ''}
      </li>`;
    }).join('')}</ol>${run.conflicts?.length ? '<p class="settings-warning">历史汇入曾有冲突或未应用分支；当前冲突状态请刷新验收清单，结合补丁与汇总对话核对。</p>' : ''}`;
  } else host.innerHTML = `<div class="schedule-editor-empty"><h2>分支并行</h2><p>各 Agent 在自己的分支工作，成果集中审阅。</p><button class="primary-button" data-parallel-new>创建第一个并行任务</button></div>`;
  if (run && !draft && run.review && !['preparing', 'running', 'merging'].includes(run.state)) host.querySelector('.relay-steps')?.insertAdjacentHTML(run.state === 'completed' ? 'beforebegin' : 'afterend', reviewPanel());
  if (run && !draft) host.querySelector('[aria-label="成果验收"]')?.insertAdjacentHTML('beforeend', deliveryPanel());
  if (run && !draft) {
    const panel = host.querySelector('[aria-label="本地交付"]');
    panel?.insertAdjacentHTML('beforeend', deliveryHistoryPanel());
    if (delivery && delivery.turnId !== run.reviewer.turnId) panel?.querySelector('summary').insertAdjacentHTML('afterend', '<p class="schedule-zone" role="status">正在查看历史交付；不改变当前候选或验收。</p>');
  }
  if (run && !draft && run.state === 'paused' && [undefined, 'merging'].includes(run.resumeState) && run.lanes && run.steps.every((step) => step.phase === 'completed') && run.reviewer.phase === 'queued') {
    host.querySelector('.relay-steps')?.insertAdjacentHTML('beforebegin', `<section class="review-checklist" aria-label="最终汇入恢复"><h3>最终汇入曾中断</h3><p>先校验冻结成果、当前文件和暂存区；不会重新派发已完成分支。</p><button class="secondary-button" data-merge-plan>读取最终汇入恢复预览</button>${mergePreview?.id === run.id && mergePreview.turnId === run.reviewer.turnId ? `<p>${mergePreview.plan.canContinue ? `已确认汇入 ${mergePreview.plan.prefix}/${mergePreview.plan.total} 个补丁，可只补齐剩余修改。` : '存在冲突或无法匹配的编辑，当前文件和暂存区将保留，不能自动补齐。'}</p><p class="schedule-zone">${mergePreview.plan.proofs.some((proof) => proof.source === 'current') ? '部分分支没有中断前固定快照；执行恢复会冻结预览中的当前分支成果。' : '使用已固定的分支成果，后来的分支编辑不计入恢复。'}</p><pre class="context-preview">${escape(JSON.stringify({ currentTree: mergePreview.plan.currentTree, indexTree: mergePreview.plan.indexTree, unmerged: mergePreview.plan.unmerged, sources: mergePreview.plan.proofs }, null, 2))}</pre><p>执行后仍暂停，核对后再继续汇总审阅。“保留当前文件”不会自动补齐剩余补丁，汇总 Agent 需核对全部冻结成果。</p><div class="schedule-actions"><button class="primary-button" data-merge-recover="continue" ${mergePreview.plan.canContinue ? '' : 'disabled'}>补齐已校验的汇入</button><button class="secondary-button" data-merge-recover="review">保留当前文件，转入审阅</button></div>` : ''}</section>`);
  }
  if (run && !draft) run.steps.forEach((step, index) => {
    const item = host.querySelector('.relay-steps')?.children[index]; if (!item) return;
    if (run.graph && run.state === 'paused' && run.resumeState === 'running' && (step.phase === 'sealing' || run.lanes?.[index].seedStatus === 'preparing')) {
      item.insertAdjacentHTML('beforeend', `<button class="secondary-button" data-recovery-plan="${index}">读取校验恢复预览</button>`);
      if (recoveryPreview?.id === run.id && recoveryPreview.index === index && recoveryPreview.turnId === step.turnId) {
        const plan = recoveryPreview.plan;
        item.insertAdjacentHTML('beforeend', `<section aria-label="节点恢复预览"><p>${plan.kind === 'seed' ? `已确认汇入 ${plan.prefix}/${plan.proofs.length} 个依赖，只补齐剩余改动。` : plan.source === 'pinned' ? '使用中断前已固定的成果快照；其后的文件修改保留且不计入此次成果。' : '没有中断前的固定快照；执行恢复将冻结当前工作区，请先核对文件。'}</p><p class="schedule-zone">当前 ${escape(plan.currentTree)}<br>恢复目标 ${escape(plan.targetTree)}</p><p>恢复后仍保持暂停，不重新派发已接受的输入。</p><button class="primary-button" data-recovery-apply>执行此校验恢复</button></section>`);
      }
    }
    if (run.state === 'paused' && run.resumeState === 'running' && step.phase === 'failed') item.insertAdjacentHTML('beforeend', `<button class="secondary-button" data-parallel-retry="${index}">续跑此分支</button>`);
    if (retryDraft?.id === run.id && retryDraft.index === index) item.insertAdjacentHTML('beforeend', `<form id="parallel-retry-form" class="settings-form"><label class="dialog-field">分支续跑要求<textarea name="retryInstruction" maxlength="2000" rows="4" required>${escape(retryDraft.instruction)}</textarea></label><p class="schedule-zone">保留原工作区、对话和前次输入，创建新回合；已完成分支不会重跑。未知发送回执不能通过此入口丢弃。</p><div class="schedule-actions"><button class="primary-button" type="submit">提交续跑</button><button class="secondary-button" type="button" data-parallel-retry-close>收起</button></div></form>`);
    if (step.attempts?.length) item.insertAdjacentHTML('beforeend', `<details class="collab-disclosure" data-disclosure="attempt-${index}"><summary>前 ${step.attempts.length} 次分支尝试</summary><ol>${step.attempts.map((entry) => `<li>${escape(entry.instruction)} <button class="text-button" data-parallel-session="${entry.sessionId}">完整对话</button></li>`).join('')}</ol></details>`);
  });
  if (run && !draft) {
    if (contextOpen) host.querySelector('[data-disclosure="task"]').insertAdjacentHTML('afterend', contextPanel());
    if (contextOpen && inputPreview?.projectContext) host.querySelector('[aria-label="共享上下文"]')?.insertAdjacentHTML('beforeend', `<details><summary>此输入使用的项目资料 v${inputPreview.projectContext.revision}</summary><pre class="context-preview">${escape(JSON.stringify(inputPreview.projectContext.fields, null, 2))}</pre></details>`);
  }
  if (draft) {
    const actions = host.querySelector('.parallel-branch-toolbar .schedule-actions');
    host.querySelectorAll('.parallel-assignments > fieldset').forEach((node, index) => {
      if (index >= draft.steps.length) return;
      node.insertAdjacentHTML('beforeend', `<div class="dialog-field"><span>依赖任务</span><div class="dependency-options">${draft.steps.map((_, dependency) => dependency === index ? '' : `<label><input type="checkbox" data-node-dependency="${index}" value="${dependency}" ${(draft.steps[index].dependsOn || []).includes(dependency) ? 'checked' : ''}>节点 ${dependency + 1}</label>`).join('')}</div></div>`);
    });
    actions?.insertAdjacentHTML('afterbegin', `<button type="button" class="text-button" data-parallel-remove ${draft.steps.length <= 2 ? 'disabled' : ''}>移除末项</button>`);
    const add = actions?.querySelector('[data-parallel-count]'); if (add) add.disabled = draft.steps.length >= 6;
    actions?.insertAdjacentHTML('afterbegin', `<button type="button" class="secondary-button" data-project-context="" ${draft.projectId ? '' : 'disabled'}>项目资料</button><button type="button" class="secondary-button" data-parallel-template>分工模板</button>`);
    if (!draft.auto) host.querySelector('#parallel-form').insertAdjacentHTML('beforeend', `<details class="parallel-notes" data-disclosure="review-options"><summary>审阅设置</summary><label class="dialog-field">审阅后自动修复上限<select name="reviewBudget"><option value="0" ${!draft.reviewBudget ? 'selected' : ''}>关闭，手动修订</option><option value="1" ${draft.reviewBudget === 1 ? 'selected' : ''}>最多1轮</option><option value="2" ${draft.reviewBudget === 2 ? 'selected' : ''}>最多2轮</option></select></label><p class="schedule-zone">开启后，仅当汇总 Agent 明确报告需要修改且回合成功结束时，在独立审阅区继续修复与复验，会增加模型调用。权限待处理、失败、未知或截断结论不触发；不会自动验收或写回原项目。</p></details>`);
  }
  if (run?.reviewBudget && !draft) host.querySelector('[aria-label="成果验收"]')?.insertAdjacentHTML('afterbegin', `<p class="schedule-zone" role="status">自动修复 ${run.autoReviewsUsed}/${run.reviewBudget} 轮 · ${run.reviewOutcome?.status === 'ready' ? 'Agent 报告可验收，仍需核对' : run.reviewOutcome?.status === 'needs_changes' ? '仍需修改；自动轮次用尽后请人工核对' : run.reviewOutcome?.status === 'unknown' ? '审阅结论未确认，请人工核对' : '等待审阅结论'}</p>`);
  for (const disclosure of dialog.querySelectorAll('details[data-disclosure]')) {
    if (openDetails.has(disclosure.dataset.disclosure)) disclosure.open = true;
  }
  if (focusedSummary) dialog.querySelector(`[data-disclosure="${CSS.escape(focusedSummary)}"] > summary`)?.focus({ preventScroll: true });
  if (busy) dialog.querySelectorAll('button:not([data-parallel-close]), select, textarea, input').forEach((node) => { node.disabled = true; });
  const replacement = focused?.name ? [...dialog.querySelectorAll('[name]')].find((node) => node.name === focused.name) : null;
  if (replacement && !replacement.disabled) { replacement.focus({ preventScroll: true }); if (selection) replacement.setSelectionRange(...selection); }
  dialog.querySelector('.parallel-dialog-body').scrollTop = sameView ? scroll : 0;
}
function adopt(value) { recoveryPreview = null; mergePreview = null; runs = value.runs; run = value.run; if (inputPreview && inputPreview.id !== run?.id) inputPreview = null; if (contextDraft && contextDraft.id !== run?.id) contextDraft = null; if (retryDraft && retryDraft.id !== run?.id) retryDraft = null; if (revisionDraft && revisionDraft.id !== run?.id) revisionDraft = null; if (results && (results.run.id !== run?.id || results.steps.some((step, index) => step.turnId !== [...run.steps, run.reviewer][index]?.turnId))) results = null; if (audit && (audit.run.id !== run?.id || audit.run.reviewer.turnId !== run.reviewer.turnId)) audit = null; }
async function refresh() {
  if (!dialog.open || document.hidden || busy || draft || reading) return;
  reading = true; const current = generation;
  try { const value = await request({ action: 'list', ...(run ? { id: run.id } : {}) }); if (current === generation && !draft && JSON.stringify(value) !== JSON.stringify({ runs, run })) { adopt(value); render(); } }
  catch (failure) { if (current === generation) { error = String(failure); render(); } }
  finally { reading = false; }
}
function newDraft(starter) {
  const choices = agents.filter(canSelectAgent);
  const first = choices.find((agent) => agent.id === starter?.agentId) || choices[0];
  const second = choices.find((agent) => agent.id !== first?.id);
  revisionDraft = null;
  audit = null;
  error = '';
  results = null;
  draft = {
    id: crypto.randomUUID(),
    goal: starter?.goal || '',
    leadId: first?.id || '',
    auto: false,
    participants: [first?.id, second?.id].filter(Boolean),
    projectId: projects.some((project) => project.id === starter?.projectId) ? starter.projectId : '',
    steps: [
      { configId: first?.id || '', instruction: starter ? '' : '分析目标并完成分工范围内的实现，报告文件与验证。' },
      { configId: second?.id || '', instruction: starter ? '' : '独立检查并完成另一部分实现或验证，报告结果与问题。' },
    ],
    reviewer: { configId: first?.id || '', instruction: '核对各分支成果和冲突，完成必要整合与验证，给出验收说明。' },
  };
}
async function open(starter) {
  if (dialog.open) return;
  const current = ++generation;
  dialog.showModal();
  busy = true;
  error = '';
  render();
  try {
    await window.AgentStudioRuntime.ensureReady();
    const values = await Promise.all([bridge('chatCatalog'), bridge('projects'), request({ action: 'list', ...(starter?.id ? { id: starter.id } : {}) })]);
    if (current !== generation) return;
    [agents, projects] = values;
    adopt(values[2]);
    if (starter?.id) draft = null;
    else if (starter && !draft) newDraft(starter);
  }
  catch (failure) { if (current === generation) error = String(failure); }
  finally { if (current === generation) { busy = false; render(); } }
}
async function mutate(payload) {
  if (busy) return; busy = true; error = ''; if (payload.action === 'delivery') delivery = null; const current = generation; render();
  try { const value = await request(payload); if (current === generation) { if (payload.action === 'mergeRecoveryPlan') { if (run?.id !== value.id || run.reviewer.turnId !== value.turnId) throw new Error('汇入任务已变化，请刷新'); mergePreview = value; } else if (payload.action === 'recoveryPlan') { if (run?.id !== value.id || run.steps[value.index]?.turnId !== value.turnId) throw new Error('节点已变化，请刷新'); recoveryPreview = value; } else if (payload.action === 'deliveries') { if (run?.id !== value.id) throw new Error('交付任务已变化'); deliveryHistory = value; } else if (payload.action === 'delivery') { if (run?.id !== value.id) throw new Error('交付任务已变化'); delivery = value; } else if (payload.action === 'deliver') { if (run?.id !== value.id || run.reviewer.turnId !== value.turnId) throw new Error('交付来源已变化，请刷新'); delivery = value; } else if (payload.action === 'input') { if (run?.id !== value.id || ![...run.steps,run.reviewer,...(run.reviewHistory||[]),...run.steps.flatMap((step)=>step.attempts||[])].some((step)=>step.turnId===value.turnId)) throw new Error('输入来源已变化'); inputPreview=value; } else if (['results', 'review'].includes(payload.action)) { if (run?.id !== value.run.id || run.reviewer.turnId !== value.run.reviewer.turnId) throw new Error('审阅回合已变化，请刷新后重试'); if (payload.action === 'results') results = value; else audit = value; } else { adopt(value); if (payload.action === 'notes') contextDraft = { id: run.id, expectedRevision: run.context?.revision || 0, text: run.context?.text || '' }; if (payload.action === 'start') draft = null; if (['revise', 'retry'].includes(payload.action)) { revisionDraft = null; retryDraft = null; results = null; audit = null; } } } }
  catch (failure) { if (current === generation) error = String(failure); }
  finally {
    if (current === generation) {
      busy = false;
      render();
      if (payload.action === 'results' && !error) {
        const reply = dialog.querySelector('.relay-steps .markdown');
        reply?.focus({ preventScroll: true });
        reply?.scrollIntoView({ block: 'nearest' });
      }
    }
  }
}
dialog.addEventListener('close', () => { ++generation; busy = false; });
dialog.addEventListener('input', (event) => {
  if (draft && event.target.matches('[data-node-dependency]')) { const index = Number(event.target.dataset.nodeDependency); draft.steps[index].dependsOn = [...dialog.querySelectorAll(`[data-node-dependency="${index}"]:checked`)].map((node) => Number(node.value)); return; }
  if (draft && event.target.name === 'reviewBudget') { draft.reviewBudget = Number(event.target.value); return; }
  if (event.target.name === 'contextNotes' && contextDraft) { contextDraft.text = event.target.value; return; }
  if (event.target.name === 'retryInstruction' && retryDraft) { retryDraft.instruction = event.target.value; return; }
  if (event.target.name === 'revisionInstruction' && revisionDraft) { revisionDraft.instruction = event.target.value; return; }
  if (!draft) return; const field = event.target.name;
  if (field === 'goal' || field === 'projectId' || field === 'notes') draft[field] = event.target.value;
  else { const match = /^(agent|instruction)-(\d|reviewer)$/.exec(field || ''); if (match) { const step = match[2] === 'reviewer' ? draft.reviewer : draft.steps[Number(match[2])]; step[match[1] === 'agent' ? 'configId' : 'instruction'] = event.target.value; } }
  if (field === 'projectId') { const button = dialog.querySelector('[data-project-context=""]'); if (button) button.disabled = !draft.projectId; }
});

dialog.addEventListener('change', (event) => {
  if (event.target.name === 'auto') { draft.auto = event.target.checked; render(); return; }
  if (event.target.name === 'participant') { const checked = [...dialog.querySelectorAll('[name="participant"]:checked')].map((node) => node.value); draft.participants = checked; return; }
  if (event.target.id === 'parallel-history') { run = runs.find((row) => row.id === event.target.value) || null; mergePreview = null; contextDraft = null; inputPreview = null; contextOpen = false; retryDraft = null; draft = null; results = null; audit = null; revisionDraft = null; render(); }
});
dialog.addEventListener('click', (event) => {
  if (event.target.closest('[data-parallel-close]')) dialog.close();
  if (busy) return;
  if (event.target.closest('[data-merge-plan]') && run) void mutate({ action: 'mergeRecoveryPlan', id: run.id, expectedTurnId: run.reviewer.turnId });
  const integration = event.target.closest('[data-merge-recover]');
  if (integration && mergePreview) void mutate({ action: 'recoverMerge', id: mergePreview.id, expectedTurnId: mergePreview.turnId, expectedDigest: mergePreview.expectedDigest, mode: integration.dataset.mergeRecover });
  if (event.target.closest('[data-parallel-remove]') && draft && draft.steps.length > 2) { const last = draft.steps.length - 1; if (draft.steps.some((step) => step.dependsOn?.includes(last))) error = '先移除其他节点对此节点的依赖，再减少节点'; else draft.steps.pop(); render(); }
  if (event.target.closest('[data-parallel-template]') && draft) { draft.steps[0].instruction = '实现目标范围内的功能，保留原接口约定，报告修改文件、自测和问题；不提交或推送。'; draft.steps[1].instruction = '独立核对目标与边界情况，编写测试或验证脚本，尽量不与实现分支修改同一文件；明确接口假设，报告验证和问题。'; draft.reviewer.instruction = '核对分支成果和接口，解决整合遗漏，实际运行验证；报告结果和仍未解决的问题，只在当前审阅工作区修复，不提交、推送或写回原项目。'; draft.reviewBudget = 1; render(); }
  if (event.target.closest('[data-context-toggle]') && run) { contextOpen = !contextOpen; if (contextOpen && contextDraft?.id !== run.id) contextDraft = { id: run.id, text: run.context?.text || '', expectedRevision: run.context?.revision || 0 }; render(); }
  if (event.target.closest('[data-context-reload]') && run) { contextDraft = { id: run.id, text: run.context?.text || '', expectedRevision: run.context?.revision || 0 }; render(); }
  const input = event.target.closest('[data-context-input]'); if (input && run) void mutate({ action: 'input', id: run.id, turnId: input.dataset.contextInput });
  if (event.target.closest('[data-context-copy]') && inputPreview) void copyText(inputPreview.input.text).catch((failure) => { error = String(failure); render(); });
  const recovery = event.target.closest('[data-recovery-plan]'); if (recovery && run) { const index = Number(recovery.dataset.recoveryPlan); void mutate({ action: 'recoveryPlan', id: run.id, index, expectedTurnId: run.steps[index].turnId }); }
  if (event.target.closest('[data-recovery-apply]') && recoveryPreview) void mutate({ action: 'recover', id: recoveryPreview.id, index: recoveryPreview.index, expectedTurnId: recoveryPreview.turnId, expectedDigest: recoveryPreview.expectedDigest });
  const retry = event.target.closest('[data-parallel-retry]'); if (retry && run) { const index = Number(retry.dataset.parallelRetry); retryDraft = { id: run.id, index, expectedTurnId: run.steps[index].turnId, turnId: crypto.randomUUID(), instruction: run.steps[index].instruction }; render(); }
  if (event.target.closest('[data-parallel-retry-close]')) { retryDraft = null; render(); }
  if (event.target.closest('[data-parallel-audit]') && run) void mutate({ action: 'review', id: run.id });
  if (event.target.closest('[data-parallel-deliver]') && run && audit) void mutate({ action: 'deliver', id: run.id, expectedTurnId: run.reviewer.turnId, tree: audit.review.tree, deliveryId: crypto.randomUUID() }).then(publishDelivery);
  if (event.target.closest('[data-delivery-history]') && run) void mutate({ action: 'deliveries', id: run.id });
  if (event.target.closest('[data-delivery-history-close]')) { deliveryHistory = null; render(); }
  const savedDelivery = event.target.closest('[data-delivery-id]'); if (savedDelivery && run) void mutate({ action: 'delivery', id: run.id, deliveryId: savedDelivery.dataset.deliveryId });
  if (event.target.closest('[data-delivery-copy]') && delivery) void copyText(delivery.published?.path || delivery.folder).catch((failure) => { error = String(failure); render(); });
  if (event.target.closest('[data-delivery-reveal]') && delivery?.published) void window.AgentStudioDesktop.reveal(delivery.published.path).catch((failure) => { error = String(failure); render(); });
  if (event.target.closest('[data-delivery-report-copy]') && delivery) void copyText(delivery.report).catch((failure) => { error = String(failure); render(); });
  if (event.target.closest('[data-parallel-accept]') && run && audit) void mutate({ action: 'accept', id: run.id, expectedTurnId: run.reviewer.turnId, tree: audit.review.tree });
  if (event.target.closest('[data-parallel-revise]') && run) { revisionDraft ||= { id: run.id, expectedTurnId: run.reviewer.turnId, turnId: crypto.randomUUID(), instruction: '结合验收清单解决冲突、补齐遗漏并完成验证，报告结果；不要提交、推送或写回原项目。' }; render(); }
  if (event.target.closest('[data-parallel-revision-close]')) { revisionDraft = null; render(); }
  if (event.target.closest('[data-parallel-reuse]') && run) { const assignment = ({ configId, instruction, model, dependsOn }) => ({ configId, instruction, ...(model ? { model } : {}), ...(dependsOn ? { dependsOn: [...dependsOn] } : {}) }); draft = { id: crypto.randomUUID(), goal: run.goal, projectId: run.projectId, notes: run.context?.text || '', reviewBudget: run.reviewBudget || 0, auto: false, participants: agents.filter(canSelectAgent).slice(0, 2).map((agent) => agent.id), steps: run.steps.map(assignment), reviewer: assignment(run.reviewer) }; revisionDraft = null; audit = null; results = null; error = ''; render(); }
  if (event.target.closest('[data-parallel-new]')) { newDraft(); render(); }
  if (event.target.closest('[data-parallel-count]') && draft) { if (draft.steps.length < 6) draft.steps.push({ configId: agents.find(canSelectAgent)?.id || '', instruction: '' }); render(); }
  const action = event.target.closest('[data-parallel-action]'); if (action && run) void mutate({ action: action.dataset.parallelAction, id: run.id });
  if (event.target.closest('[data-parallel-results]') && run) void mutate({ action: 'results', id: run.id });
  const session = event.target.closest('[data-parallel-session]'); if (session) { dialog.close(); window.AgentStudioCollaboration.close(); window.AgentStudioRuntime.close(); window.dispatchEvent(new CustomEvent('agent-studio:open-session', { detail: session.dataset.parallelSession })); }
});
async function startPlanned(form, participants) {
  if (busy) return;
  const current = generation;
  const leadId = draft.leadId || draft.reviewer.configId;
  const payload = { action: 'start', id: draft.id, execution: 'parallel', leadId, participants,
    goal: String(form.get('goal') || ''), projectId: form.get('projectId'), notes: String(form.get('notes') || '') };
  busy = true;
  error = '';
  render();
  try {
    await bridge('collaboration', payload);
    if (current !== generation) return;
    draft = null;
    dialog.close();
    void window.AgentStudioCollaboration.open(payload.id);
  } catch (failure) {
    if (current === generation) error = String(failure);
  } finally {
    if (current === generation) { busy = false; render(); }
  }
}
dialog.addEventListener('submit', (event) => { if (event.target.id === 'parallel-notes-form' && contextDraft) { event.preventDefault(); void mutate({ action: 'notes', id: contextDraft.id, expectedRevision: contextDraft.expectedRevision, notes: contextDraft.text }); } else if (event.target.id === 'parallel-retry-form' && retryDraft) { event.preventDefault(); void mutate({ action: 'retry', ...retryDraft }); } else if (event.target.id === 'parallel-form') {
      event.preventDefault();
      const form = new FormData(event.target);
      if (form.get('auto') === 'on') {
        const participants = form.getAll('participant').filter(Boolean);
        if (participants.length < 2) { error = '自动分工至少勾选两位参与 Agent'; render(); return; }
        void startPlanned(form, participants);
        return;
      }
      const { id, goal, projectId, steps, reviewer, notes, reviewBudget } = draft;
      void mutate({ action: 'start', id, goal, projectId, steps, reviewer, notes, reviewBudget });
    } else if (event.target.id === 'parallel-revision-form' && revisionDraft) { event.preventDefault(); void mutate({ action: 'revise', ...revisionDraft }); } });
document.addEventListener('click', (event) => { if (event.target.closest('[data-parallel-open]')) void open(); });
setInterval(() => {
  if (run && !['completed', 'ended'].includes(run.state)) void refresh();
}, 3000);
window.AgentStudioParallel = { open };
