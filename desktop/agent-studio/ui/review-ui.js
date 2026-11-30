import { copyText } from './message-renderer.js';
import { runtimeRequest } from "./runtime-messages.js";
const dialog = document.createElement('dialog'); dialog.id = 'project-review'; dialog.className = 'workspace-dialog'; dialog.setAttribute('aria-labelledby', 'review-title'); document.body.append(dialog);
const escape = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
let projectId, directory = '', file = '', generation = 0, operation = 0;
async function request(action, value = '') { return runtimeRequest('projectReview', { action, projectId, file: value }); }
async function list(changes = false, target = directory) {
  const current = ++operation, opened = generation;
  const error = dialog.querySelector('[role="alert"]'); error.textContent = '';
  try {
    const result = await request(changes ? 'changes' : 'list', target);
    if (opened !== generation || current !== operation) return;
    if (!changes) directory = target;
    const host = dialog.querySelector('#review-files');
    host.innerHTML = `${!changes && directory ? '<button data-review-up>← 上一级</button>' : ''}${result.files.map((row) => `<button data-review-file="${escape(row.file)}" data-directory="${!!row.directory}" ${row.link ? 'disabled' : ''}><span>${escape(changes ? row.state : row.directory ? '目录' : '文件')}</span>${escape(row.name || row.file)}</button>`).join('') || '<p class="schedule-zone">暂无文件或修改</p>'}`;
    dialog.querySelector('#review-location').textContent = changes ? `相对${result.base && result.base !== 'HEAD' ? `任务基准 ${result.base.slice(0, 12)}` : '当前 HEAD'}的修改 · 未跟踪文件可预览内容` : directory || '项目根目录';
    if (result.error) error.textContent = result.error;
    if (result.truncated) error.textContent += ' 列表较长，已截断。';
  } catch (failure) { if (opened === generation && current === operation) error.textContent = String(failure); }
}
async function read(diff = false) {
  if (!file) return;
  const current = ++operation, opened = generation;
  dialog.querySelector('[role="alert"]').textContent = '';
  try {
    const result = await request(diff ? 'diff' : 'read', file);
    if (opened !== generation || current !== operation) return;
    dialog.querySelector('#review-content').textContent = result.text || result.reason || (diff ? '没有已跟踪差异；新增文件请查看内容。' : '空文件');
    dialog.querySelector('#review-filename').textContent = file + (result.truncated ? '（已截断）' : '');
  } catch (failure) { if (opened === generation && current === operation) dialog.querySelector('[role="alert"]').textContent = String(failure); }
}
async function open({ projectId: id, label = '', file: target = '' }) {
  projectId = id; directory = ''; file = ''; ++generation;
  dialog.innerHTML = `<header class="schedule-editor-header"><div><h2 id="review-title">项目文件与差异</h2><p class="schedule-zone">${escape(label || '只读预览项目文件；二进制与大文件只显示信息。')}</p></div><button class="secondary-button" data-review-close>关闭</button></header><p role="alert" class="settings-error"></p><div class="schedule-actions"><button class="secondary-button" data-review-list>项目文件</button><button class="secondary-button" data-review-changes>当前修改</button></div><p id="review-location" class="schedule-zone" role="status">正在读取…</p><div class="file-review-layout"><nav id="review-files" aria-label="项目文件"></nav><section><div class="schedule-actions"><strong id="review-filename">选择文件查看</strong><button class="text-button" data-review-read>内容</button><button class="text-button" data-review-diff>差异</button><button class="text-button" data-review-copy>复制相对路径</button></div><pre id="review-content" tabindex="0" aria-label="文件预览"></pre></section></div>`;
  if (!dialog.open) dialog.showModal();
  if (target) { const opened = generation; file = target; await list(true); if (opened === generation) await read(true); } else await list();
}
dialog.addEventListener('close', () => { ++generation; ++operation; });
dialog.addEventListener('click', (event) => {
  if (event.target.closest('[data-review-close]')) dialog.close();
  if (event.target.closest('[data-review-list]')) void list(false, '');
  if (event.target.closest('[data-review-changes]')) void list(true);
  if (event.target.closest('[data-review-up]')) void list(false, directory.split('/').slice(0, -1).join('/'));
  const target = event.target.closest('[data-review-file]');
  if (target) { if (target.dataset.directory === 'true') void list(false, target.dataset.reviewFile); else { file = target.dataset.reviewFile; void read(); } }
  if (event.target.closest('[data-review-read]')) void read();
  if (event.target.closest('[data-review-diff]')) void read(true);
  if (event.target.closest('[data-review-copy]') && file) void copyText(file).then(() => { dialog.querySelector('[role="alert"]').textContent = '路径已复制'; }).catch((error) => { dialog.querySelector('[role="alert"]').textContent = String(error); });
});
document.addEventListener('click', (event) => { const button = event.target.closest('[data-project-review]'); if (button) void open({ projectId: button.dataset.projectReview, label: button.dataset.reviewLabel, file: button.dataset.reviewFileTarget }); });
window.AgentStudioReview = { open };
