import "./runtime-ui.js";
import "./archives-ui.js";
import "./collaboration-ui.js";
import "./review-ui.js";
import "./parallel-ui.js";
import "./project-context-ui.js";
function reportFailure(error) {
  console.error("Native window action failed", error);
  const toast = document.querySelector("#toast");
  toast.textContent = "窗口操作未完成，请重试。";
  toast.hidden = false;
  setTimeout(() => {
    toast.hidden = true;
  }, 4000);
}

const nativeWindow = window.__TAURI__.window.getCurrentWindow();
const maximize = document.querySelector('#window-maximize');
let checkingMaximized = false;
async function updateMaximized() {
  if (checkingMaximized) return;
  checkingMaximized = true;
  try {
    const maximized = await nativeWindow.isMaximized();
    maximize.title = maximize.ariaLabel = maximized ? '还原窗口' : '最大化';
    maximize.innerHTML = maximized
      ? '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5.5 3.5v-1h8v8h-1"/><rect x="2.5" y="5.5" width="8" height="8"/></svg>'
      : '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="3.5" y="3.5" width="9" height="9"/></svg>';
  } finally { checkingMaximized = false; }
}
for (const [id, action] of [['window-minimize', 'minimize'], ['window-maximize', 'toggleMaximize'], ['window-close', 'close']]) {
  document.getElementById(id).addEventListener('click', () => {
    void nativeWindow[action]().then(() => {
      if (action === 'toggleMaximize') return updateMaximized();
      if (action === 'minimize') void window.AgentStudioRuntime.checkIdle();
    }).catch(reportFailure);
  });
}
let resizeTimer;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => { void updateMaximized().catch(reportFailure); }, 100);
});
void updateMaximized().catch(reportFailure);
document.documentElement.dataset.desktopReady = 'true';

const preferences = { background: true, reminders: true, outputRoot: '' };
window.AgentStudioDesktop = { ready: false, preferences, async set(values) {
  const saved = await window.__TAURI__.core.invoke('desktop_action', { action: 'setPreferences', payload: values });
  Object.assign(preferences, saved); window.dispatchEvent(new Event('agent-studio:desktop-preferences'));
}, reveal(path) { return window.__TAURI__.core.invoke('desktop_action', { action: 'revealPath', payload: { path } }); }, publishDeliverable(source, taskName) { return window.__TAURI__.core.invoke('desktop_action', { action: 'publishDeliverable', payload: { source, taskName } }); }, exit() { return window.__TAURI__.core.invoke('desktop_action', { action: 'exit' }); } };
window.__TAURI__.core.invoke('desktop_action', { action: 'preferences' }).then((saved) => {
  Object.assign(preferences, saved); window.AgentStudioDesktop.ready = true; window.dispatchEvent(new Event('agent-studio:desktop-preferences'));
}).catch(reportFailure);
