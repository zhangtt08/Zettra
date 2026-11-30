import { runtimeRequest } from "./runtime-messages.js";
const labels = { goal: '项目目标', constraints: '约束', decisions: '已确认决策', progress: '当前进度', issues: '待解决问题', files: '文件与来源' };
const escape = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const dialog = document.createElement('dialog'); dialog.className = 'workspace-dialog'; dialog.id = 'project-context-dialog'; dialog.setAttribute('aria-labelledby', 'project-context-title'); document.body.append(dialog);
let draft, busy = false, error = '', generation = 0;
let preview = null;
const request = (payload) => runtimeRequest('parallel', payload);
function render() {
  if (preview) { dialog.innerHTML = `<header class="schedule-editor-header"><h2 id="project-context-title">本条消息使用的项目资料 · v${preview.revision}</h2><button class="secondary-button" data-project-context-close>关闭</button></header><p class="schedule-zone">这是历史发送内容中的冻结资料；不会被之后编辑覆盖，也不改变当前项目设置。</p>${Object.entries(labels).map(([name,label]) => `<h3>${label}</h3><pre class="context-preview">${escape(preview.fields[name] || '（空）')}</pre>`).join('')}`; return; }
  dialog.innerHTML = `<header class="schedule-editor-header"><h2 id="project-context-title">项目共享上下文</h2><button class="secondary-button" data-project-context-close>关闭</button></header><p class="settings-error" role="alert">${escape(error)}</p><p class="schedule-zone">${draft ? `版本 v${draft.revision}` : ''} · 保存不调用模型。普通聊天的新消息与并行任务后续未提交输入采用新版本；顺序接力固定启动时的版本。已发送输入和重试不变。资料是参考，不扩展工具权限。</p>${draft ? `<form id="project-context-form" class="settings-form">${Object.entries(labels).map(([name, label]) => `<label class="dialog-field">${label}<textarea name="${name}" maxlength="2000" rows="2" ${busy ? 'disabled' : ''}>${escape(draft.fields[name])}</textarea></label>`).join('')}<p class="schedule-zone">每项最多2000字符，合计8000字符。这里只保存明确填写的资料，不会自动整理聊天或同步原生客户端。</p><div class="schedule-actions"><button class="primary-button" ${busy ? 'disabled' : ''}>保存项目上下文</button><button type="button" class="secondary-button" data-project-context-reload ${busy ? 'disabled' : ''}>重新读取（替换当前草稿）</button></div></form>` : '<p class="schedule-empty">正在读取项目资料…</p>'}`;
}
async function read(projectId) {
  const current = generation; busy = true; error = ''; render();
  try { await window.AgentStudioRuntime.ensureReady(); const value = await request({ action: 'projectContext', projectId }); if (current === generation) draft = value; }
  catch (failure) { if (current === generation) error = String(failure); }
  finally { if (current === generation) { busy = false; render(); } }
}
async function open(projectId) {
  if (!projectId) return;
  ++generation; preview = null; draft = null; if (!dialog.open) dialog.showModal(); await read(projectId);
}
dialog.addEventListener('input', (event) => { if (draft && Object.hasOwn(labels, event.target.name)) draft.fields[event.target.name] = event.target.value; });
dialog.addEventListener('close', () => { ++generation; busy = false; });
dialog.addEventListener('click', (event) => { if (event.target.closest('[data-project-context-close]')) dialog.close(); if (!busy && event.target.closest('[data-project-context-reload]') && draft) void read(draft.projectId); });
dialog.addEventListener('submit', async (event) => {
  event.preventDefault(); if (busy || !draft) return;
  const current = generation, payload = { action: 'saveProjectContext', projectId: draft.projectId, expectedRevision: draft.revision, context: structuredClone(draft.fields) }; busy = true; error = ''; render();
  try { const value = await request(payload); if (current === generation) draft = value; }
  catch (failure) { if (current === generation) error = String(failure); }
  finally { if (current === generation) { busy = false; render(); } }
});
document.addEventListener('click', (event) => { const button = event.target.closest('[data-project-context]'); if (button) void open(button.dataset.projectContext || button.closest('dialog')?.querySelector('[name="projectId"]')?.value); });
function previewTurn(turn) {
  try { const prompt = turn?.inputConfig?.prompt || '', value = JSON.parse(prompt.split('\n')[1]); if (!prompt.startsWith('<agent-studio-project-reference-v1>\n') || value.projectId !== turn.desktopProjectContext?.projectId || value.revision !== turn.desktopProjectContext?.revision || !Object.keys(labels).every((name) => typeof value.fields?.[name] === 'string' && value.fields[name].length <= 2000)) return; ++generation; preview = value; busy = false; if (!dialog.open) dialog.showModal(); render(); } catch { /* An unreadable historical block is never replaced with current notes. */ }
}
window.AgentStudioProjectContext = { open, previewTurn };
