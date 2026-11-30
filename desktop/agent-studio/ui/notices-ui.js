const invoke = window.__TAURI__.core.invoke;
const request = (payload) => invoke("runtime_request", { action: "taskNotices", payload });
const escape = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]));
const labels = { completed: "任务已完成", failed: "任务执行失败", permission: "需要确认权限" };
const page = document.createElement('section');
page.id = 'notices-page'; page.hidden = true; page.setAttribute('aria-label', '任务提醒');
document.querySelector('.main-pane').append(page);
let rows = [], error = '', loading = false;
let generation = 0, engineReady = false;
function badge(count) { const node = document.querySelector('#notice-count'); node.textContent = String(count); node.hidden = !count; }
function render() {
  page.innerHTML = `<header class="schedule-heading"><div><button class="settings-back" data-notices-close>← 返回对话</button><h1>任务提醒</h1></div><button class="secondary-button" data-notices-read-all ${rows.some((row) => !row.read) ? '' : 'disabled'}>全部标为已读</button></header>${error ? `<p class="settings-error" role="alert">${escape(error)}</p>` : ''}<div class="notices-list">${rows.length ? rows.map((row) => `<button class="notice-row ${row.read ? '' : 'unread'}" data-notice="${escape(row.id)}"><span class="notice-kind ${row.kind}">${escape(labels[row.kind])}</span><strong>${escape(row.title)}</strong><span class="notice-date">${escape(new Date(row.at).toLocaleString('zh-CN',{hour12:false}))}</span><span class="notice-link">查看对话 →</span></button>`).join('') : `<div class="schedule-editor-empty"><h2>${loading ? '正在读取提醒…' : '暂时没有任务提醒'}</h2><p>任务完成、失败或需要授权时，会在这里留下记录。</p></div>`}</div>`;
}
async function refresh() {
  if (loading) return;
  const current = generation;
  loading = true;
  if (!page.hidden) render();
  try { const result = await request({ action: 'list' }); if (current !== generation) return; rows = result.notices; badge(result.unread); error = result.error || '';  }
  catch (failure) { if (current === generation) error = String(failure); }
  finally { if (current === generation) { loading = false; if (!page.hidden) render(); } }
}
async function open() {
  window.AgentStudioCollaboration?.close();
  window.AgentStudioRuntime?.close(); window.AgentStudioSchedules?.close();
  ++generation; loading = false; error = '';
  page.hidden = false; document.documentElement.classList.add('notices-open'); document.querySelector('[data-action="notices"]').classList.add('active');
  render(); await refresh();
}
function close() { ++generation; loading = false; page.hidden = true; document.documentElement.classList.remove('notices-open'); document.querySelector('[data-action="notices"]').classList.remove('active'); }
async function view(notice) {
  const current = ++generation; loading = false;
  try { const result = await request({ action: 'read', id: notice.id }); if (current !== generation) return; badge(result.unread); rows = result.notices; }
  catch { /* Viewing a result must remain available when acknowledgement fails. */ }
  if (current !== generation) return;
  close(); window.dispatchEvent(new CustomEvent('agent-studio:open-session', { detail: notice.sessionId }));
}
document.addEventListener('click', (event) => { if (event.target.closest('[data-action="notices"]')) void open(); });
page.addEventListener('click', (event) => {
  if (event.target.closest('[data-notices-close]')) close();
  const id = event.target.closest('[data-notice]')?.dataset.notice;
  if (id) { const row = rows.find((entry) => entry.id === id); if (row) void view(row); }
  if (event.target.closest('[data-notices-read-all]')) {
    const current = ++generation; loading = false;
    void request({ action: 'read' }).then((result) => { if (current !== generation) return; rows = result.notices; badge(result.unread); render(); }).catch((failure) => { if (current !== generation) return; error = String(failure); render(); });
  }
});
window.__TAURI__.event.listen('desktop:notices', ({ payload }) => { badge(payload.unread || 0); if (payload.error) error = payload.error; if (!page.hidden) void refresh(); });
window.__TAURI__.event.listen('desktop:open-notice', ({ payload }) => { void view(payload); });
window.addEventListener('agent-studio:runtime', ({ detail }) => {
  const becameReady = detail.state === 'ready' && !engineReady;
  engineReady = detail.state === 'ready';
  if (becameReady) void refresh();
});
window.AgentStudioNotices = { open, close };
