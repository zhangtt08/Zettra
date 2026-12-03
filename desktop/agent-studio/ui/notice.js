const invoke=window.__TAURI__.core.invoke;
const labels={completed:'任务已完成',failed:'任务执行失败',permission:'需要你确认权限',update:'软件更新'};
const systemTheme=matchMedia('(prefers-color-scheme: dark)');
function applyTheme(){
  let preference;
  try { preference=localStorage.getItem('agent-studio-theme'); } catch { /* Storage can be unavailable. */ }
  document.documentElement.dataset.theme=preference==='dark'||preference==='system'&&systemTheme.matches?'dark':'light';
}
applyTheme();
systemTheme.addEventListener('change',applyTheme);
window.addEventListener('storage',event=>{if(!event.key||event.key==='agent-studio-theme')applyTheme();});
function render(notice){if(!notice)return;document.querySelector('#title').textContent=notice.title;document.querySelector('#status').textContent=labels[notice.kind]||'任务状态更新';document.querySelector('#open').textContent=notice.kind==='update'?'查看更新 →':'查看对话 →';}
await window.__TAURI__.event.listen('desktop:notice',event=>render(event.payload));
render(await invoke('desktop_action',{action:'notice'}));
document.querySelector('#dismiss').onclick=()=>invoke('desktop_action',{action:'dismissNotice'});
document.querySelector('#open').onclick=()=>invoke('desktop_action',{action:'openNotice'});
