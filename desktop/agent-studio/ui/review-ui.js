import { copyText } from './message-renderer.js';
import { runtimeRequest } from './runtime-messages.js';

const dialog = document.createElement('dialog');
dialog.id = 'project-review';
dialog.className = 'workspace-dialog';
dialog.setAttribute('aria-labelledby', 'review-title');
dialog.innerHTML = `
  <header class="review-heading">
    <div><h2 id="review-title">文件与差异</h2><p id="review-scope" hidden></p></div>
    <button type="button" class="secondary-button" data-review-close>关闭</button>
  </header>
  <p class="review-error" role="alert"></p>
  <div class="file-review-layout">
    <section class="review-browser">
      <div class="review-switch" role="group" aria-label="浏览范围">
        <button type="button" data-review-list aria-pressed="false">项目文件</button>
        <button type="button" data-review-changes aria-pressed="false">当前修改</button>
      </div>
      <p id="review-location" role="status"></p>
      <nav id="review-files" aria-label="项目文件"></nav>
    </section>
    <section class="review-reader">
      <div class="review-reader-heading">
        <h3 id="review-filename">选择文件</h3>
        <div class="review-switch" role="group" aria-label="预览方式" hidden>
          <button type="button" data-review-diff aria-pressed="false">差异</button>
          <button type="button" data-review-read aria-pressed="false">内容</button>
        </div>
        <button type="button" class="text-button" data-review-copy hidden>复制路径</button>
      </div>
      <div id="review-preview" role="status">选择文件后可查看内容或改动。</div>
      <pre id="review-content" tabindex="0" aria-label="文件预览" hidden></pre>
    </section>
  </div>`;
document.body.append(dialog);

const find = (selector) => dialog.querySelector(selector);
const scope = find('#review-scope');
const error = find('[role="alert"]');
const location = find('#review-location');
const files = find('#review-files');
const filename = find('#review-filename');
const content = find('#review-content');
const preview = find('#review-preview');
const previewControls = find('.review-reader-heading .review-switch');
const copyButton = find('[data-review-copy]');
let projectId, directory = '', selected = '', revision = 0, showingChanges = false;
let rows = [];
const request = (action, file = '') => runtimeRequest('projectReview', { action, projectId, file });
const current = (version) => dialog.open && version === revision;

function resetPreview() {
  selected = '';
  filename.textContent = '选择文件';
  filename.removeAttribute('title');
  previewControls.hidden = copyButton.hidden = content.hidden = true;
  content.textContent = '';
  preview.textContent = '选择文件后可查看内容或改动。';
}

function changeLabel(state) {
  if (state === '??') return '未跟踪';
  if (state.includes('U') || state === 'AA' || state === 'DD') return '冲突';
  if (state.includes('D')) return '删除';
  if (state.includes('A')) return '新增';
  if (/[RC]/.test(state)) return '改名';
  return '修改';
}

function showRows() {
  files.replaceChildren();
  if (!showingChanges && directory) {
    const up = document.createElement('button');
    up.type = 'button';
    up.dataset.reviewUp = '';
    up.textContent = '↑ 上一级';
    files.append(up);
  }
  for (const row of rows) {
    const button = document.createElement('button');
    const label = document.createElement('span');
    const name = document.createElement('span');
    button.type = 'button';
    button.dataset.reviewFile = row.file;
    button.dataset.directory = String(Boolean(row.directory || row.state === '??' && row.file.endsWith('/')));
    button.disabled = Boolean(row.link);
    label.className = 'review-file-kind';
    label.textContent = row.link ? '链接' : showingChanges ? changeLabel(row.state) : row.directory ? '目录' : '';
    name.textContent = row.name || row.file;
    button.append(name, label);
    files.append(button);
  }
  if (!rows.length) {
    const empty = document.createElement('p');
    empty.textContent = showingChanges ? '暂无改动' : '此目录为空';
    files.append(empty);
  }
}

async function list(changes = false, folder = directory, target = '', focusRows = false) {
  const version = ++revision;
  showingChanges = changes;
  if (!changes) directory = folder;
  find('[data-review-list]').setAttribute('aria-pressed', String(!changes));
  find('[data-review-changes]').setAttribute('aria-pressed', String(changes));
  files.setAttribute('aria-label', changes ? '修改文件' : '项目文件');
  files.replaceChildren();
  rows = [];
  resetPreview();
  error.textContent = '';
  location.textContent = '正在读取文件…';
  try {
    const result = await request(changes ? 'changes' : 'list', changes ? '' : folder);
    if (!current(version)) return;
    rows = result.files;
    const base = result.base && result.base !== 'HEAD' ? `基准 ${result.base.slice(0, 12)}` : '相对 HEAD';
    if (result.error) {
      error.textContent = result.error;
      location.textContent = '';
    } else {
      location.textContent = changes ? `${rows.length} 项改动 · ${base}` : folder || '项目根目录';
      if (result.truncated) location.textContent += ' · 仅显示部分条目';
      showRows();
    }
  } catch (failure) {
    if (!current(version)) return;
    error.textContent = String(failure);
    location.textContent = '';
  }
  if (!current(version)) return;
  if (target) await read(target, rows.find((row) => row.file === target)?.state !== '??');
  if (focusRows && current(version)) (files.querySelector('button:not(:disabled)') || find(changes ? '[data-review-changes]' : '[data-review-list]')).focus();
}

function renderDiff(text) {
  const lines = text.split('\n');
  if (lines.length > 2400) { content.textContent = text; return; }
  const fragment = document.createDocumentFragment();
  let inHunk = false;
  for (const [index, line] of lines.entries()) {
    const hunk = line.startsWith('@@');
    if (hunk || line.startsWith('diff --git ')) inHunk = hunk;
    const kind = !inHunk || hunk ? 'meta' : line.startsWith('+') ? 'add' : line.startsWith('-') ? 'remove' : '';
    const value = line + (index + 1 < lines.length ? '\n' : '');
    if (kind) {
      const span = document.createElement('span');
      span.className = `review-diff-${kind}`;
      span.textContent = value;
      fragment.append(span);
    } else fragment.append(value);
  }
  content.replaceChildren(fragment);
}

async function read(file, diff = false) {
  if (!file) return;
  const version = ++revision;
  selected = file;
  for (const row of files.querySelectorAll('[data-review-file]')) {
    if (row.dataset.reviewFile === file) row.setAttribute('aria-current', 'true');
    else row.removeAttribute('aria-current');
  }
  filename.textContent = file;
  filename.title = file;
  previewControls.hidden = copyButton.hidden = false;
  copyButton.textContent = '复制路径';
  find('[data-review-read]').setAttribute('aria-pressed', String(!diff));
  find('[data-review-diff]').setAttribute('aria-pressed', String(diff));
  content.hidden = true;
  content.textContent = '';
  error.textContent = '';
  preview.textContent = diff ? '正在读取差异…' : '正在读取内容…';
  try {
    const result = await request(diff ? 'diff' : 'read', file);
    if (!current(version)) return;
    if (result.text) {
      if (diff) renderDiff(result.text);
      else content.textContent = result.text;
      content.hidden = false;
      content.scrollTop = content.scrollLeft = 0;
    }
    preview.textContent = result.truncated ? '预览已截断' : result.text ? '' : result.reason || (diff ? '没有已跟踪差异。新增文件可切换到内容。' : '空文件');
  } catch (failure) {
    if (!current(version)) return;
    error.textContent = String(failure);
    preview.textContent = '';
  }
}

function open({ projectId: id, label = '', file = '', changes = Boolean(file) }) {
  projectId = id;
  directory = '';
  scope.textContent = label;
  scope.hidden = !label;
  if (!dialog.open) dialog.showModal();
  return list(changes, '', file);
}

dialog.addEventListener('click', (event) => {
  const button = event.target.closest('button');
  if (!button) return;
  if (button.matches('[data-review-close]')) dialog.close();
  else if (button.matches('[data-review-list]')) void list();
  else if (button.matches('[data-review-changes]')) void list(true);
  else if (button.matches('[data-review-up]')) void list(false, directory.split('/').slice(0, -1).join('/'), '', true);
  else if (button.matches('[data-review-file]')) {
    const file = button.dataset.reviewFile;
    if (button.dataset.directory === 'true') void list(false, file.replace(/\/$/, ''), '', true);
    else void read(file, showingChanges && rows.find((row) => row.file === file)?.state !== '??');
  } else if (button.matches('[data-review-read],[data-review-diff]')) void read(selected, button.matches('[data-review-diff]'));
  else if (button.matches('[data-review-copy]') && selected) {
    const version = revision;
    void copyText(selected).then(() => { if (current(version)) button.textContent = '已复制'; }).catch((failure) => {
      if (current(version)) error.textContent = String(failure);
    });
  }
});
document.addEventListener('click', (event) => {
  const button = event.target.closest('[data-project-review]');
  if (button) void open({ projectId: button.dataset.projectReview, label: button.dataset.reviewLabel, file: button.dataset.reviewFileTarget });
});
window.AgentStudioReview = { open };
