import { Marked } from './vendor/marked.js';
import DOMPurify from './vendor/dompurify.js';
const escape = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
export function renderPermissionDetails(item) {
  const request = item?.permissionRequest, scope = request?._meta?.lodyPermissionScope;
  if (!scope || scope.version !== 1 || typeof request.requestId !== 'string' || scope.requestId !== request.requestId) return '<p>此请求未提供本次操作详情。</p>';
  const kinds = { read: '读取', edit: '修改文件', execute: '执行命令', delete: '删除', move: '移动', search: '搜索', fetch: '访问网络', think: '思考', switch_mode: '切换模式', other: '工具操作' };
  const rows = [], add = (label, value) => rows.push(`<dt>${escape(label)}</dt><dd><bdi>${escape(value)}</bdi></dd>`);
  const history = scope.historyRead, validHistory = typeof history?.sessionId === 'string' && history.sessionId.length <= 200 && (history.limit === undefined || Number.isInteger(history.limit) && history.limit >= 1 && history.limit <= 20);
  add('操作', validHistory ? '读取会话历史' : typeof scope.kind === 'string' && Object.hasOwn(kinds, scope.kind) ? kinds[scope.kind] : '工具操作');
  if (typeof scope.toolName === 'string' && scope.toolName.length <= 200) add('工具', scope.toolName);
  if (typeof scope.title === 'string' && scope.title) add(scope.titleTruncated || scope.title.length > 512 ? '说明（已截断）' : '说明', scope.title.slice(0, 512));
  if (Array.isArray(scope.locations) && scope.locations.length <= 32) for (const location of scope.locations) {
    if (typeof location?.path === 'string' && location.path.length <= 32768) add('目标文件', location.path);
  }
  if (validHistory) {
    add('目标会话', history.sessionId);
    add('读取条数', history.limit ?? '默认 10 条');
  }
  return `<dl class="permission-details">${rows.join('')}</dl>`;
}
const parser = new Marked({ gfm: true, breaks: true, renderer: {
  html: ({ text }) => escape(text),
  checkbox: ({ checked }) => checked ? '☑ ' : '☐ ',
  image: ({ text }) => `<span>图像：${escape(text)}</span>`,
} });
const cache = new Map();
let cacheChars = 0;
export function renderMarkdown(text, key = text) {
  const saved = cache.get(key);
  if (saved?.text === text) return saved.html;
  let html;
  try {
    html = DOMPurify.sanitize(parser.parse(text, { async: false }), {
      ALLOWED_TAGS: ['p','br','hr','h1','h2','h3','h4','h5','h6','pre','code','em','strong','del','blockquote','table','thead','tbody','tr','th','td','ul','ol','li','a','span'],
      ALLOWED_ATTR: ['href','title','class','start','align'], ALLOW_DATA_ATTR: false,
    });
    const fragment = document.createElement('template'); fragment.innerHTML = html;
    for (const link of fragment.content.querySelectorAll('a')) {
      try {
        const url = new URL(link.getAttribute('href'));
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('Unsupported link');
        link.href = url.href; link.title = `点击复制链接：${url.href}`;
      } catch { link.replaceWith(document.createTextNode(link.textContent)); }
    }
    for (const pre of fragment.content.querySelectorAll('pre')) {
      const code = pre.querySelector('code'); if (!code) continue;
      const language = /^language-([\w+-]{1,30})$/i.exec(code.className)?.[1] || '代码';
      const bar = document.createElement('div'); bar.className = 'code-toolbar';
      const label = document.createElement('span'); label.textContent = language;
      const copy = document.createElement('button'); copy.type = 'button'; copy.dataset.copyCode = ''; copy.textContent = '复制代码';
      bar.append(label, copy); pre.prepend(bar);
    }
    html = fragment.innerHTML;
  } catch { html = `<p>${escape(text)}</p>`; }
  if (saved) { cacheChars -= saved.text.length + saved.html.length; cache.delete(key); }
  // Replace a streaming turn's previous version; cap both count and UTF-16 memory (~4 MiB).
  if (text.length + html.length <= 2 * 1024 * 1024) {
    cache.set(key, { text, html }); cacheChars += text.length + html.length;
    while (cache.size > 128 || cacheChars > 2 * 1024 * 1024) {
      const oldest = cache.keys().next().value, entry = cache.get(oldest);
      cacheChars -= entry.text.length + entry.html.length; cache.delete(oldest);
    }
  }
  return html;
}

// Adapted from NextChat app/utils.ts (MIT); notice is included in the release.
export async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return; } catch { /* WebView clipboard may need the legacy user-gesture path. */ }
  const active = document.activeElement;
  const start = active?.selectionStart, end = active?.selectionEnd;
  const selection = window.getSelection();
  const ranges = selection ? Array.from({ length: selection.rangeCount }, (_, index) => selection.getRangeAt(index).cloneRange()) : [];
  const area = document.createElement('textarea'); area.value = text; area.className = 'clipboard-fallback';
  document.body.append(area); area.focus(); area.select();
  try { if (!document.execCommand('copy')) throw new Error('复制失败，请手动选择内容复制'); }
  finally {
    area.remove(); active?.focus({ preventScroll: true });
    if (typeof start === 'number') active.setSelectionRange(start, end);
    else if (selection) { selection.removeAllRanges(); for (const range of ranges) selection.addRange(range); }
  }
}
export function installMessageActions({ turns, toast, container = document.querySelector('#messages') }) {
  container.addEventListener('click', async (event) => {
    const button = event.target.closest('[data-copy-code],[data-copy-turn]');
    const link = event.target.closest('.markdown a');
    if (link) {
      event.preventDefault();
      try { await copyText(link.href); toast('链接已复制'); }
      catch (error) { toast(String(error)); }
      return;
    }
    if (!button) return;
    const content = button.hasAttribute('data-copy-code') ? button.closest('pre')?.querySelector('code')?.textContent
      : turns().find((turn) => turn.id === button.dataset.copyTurn)?.items?.filter((item) => item.type === 'text').map((item) => item.text).join('\n');
    if (content === undefined) return;
    try {
      await copyText(content);
      const target = button.querySelector('[data-copy-label]') || button;
      const label = button.title || (button.hasAttribute('data-copy-code') ? '复制代码' : '复制回复');
      target.textContent = '已复制';
      button.setAttribute('data-copied', '');
      setTimeout(() => {
        if (button.isConnected) {
          target.textContent = label;
          button.removeAttribute('data-copied');
        }
      }, 1800);
    }
    catch (error) { toast(String(error)); }
  });
}
