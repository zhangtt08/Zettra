import { runtimeRequest as request, profileRequest, runtimeDiagnostic } from "./runtime-messages.js";

const invoke = window.__TAURI__.core.invoke;
const escape = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]));
let status = { state: "stopped", chatReady: false };
let connecting = false, engineGeneration = 0;
let starting;
let automaticPaused = false;
let recycling, hiddenSince, lastIdleAttempt, checkingVisibility = false, nativeVisible = true;
let idleMessage = '';
let backupAction, backupWork, backupResult = readRestoreReference(), backupMessage = '';
let activation, activationAction, activationWork, activationMessage = '';
let restoreDecisionDraft = {choice:'',budgetMode:'',budget:'',acknowledge:false}, restoreDecisionRequest;
const backupDraft = { file: '' };
let migrationPlan;
let restoreSessions, restoreRecord, restoreSelection = {}, restoreReviewOpen = false, backupDetailsOpen = false;
let error = "", working = false, tab = "general", projects = [], providers = [], preview = [], loadingSources = false;
let agentMessage = "", magpieMessage = "";
let magpieOpening = false, magpieManagementMessage = "";
let directory = [], directoryLoaded = false, loadingDirectory = false, directoryQuery = "", directoryError = "";
let sourcesGeneration = 0;
const connectionStates = new Map();
const agentDraft = { preset: "zcode", executable: "" };
const extensionDraft = { name: "", command: "", args: '["--acp"]', env: "{}" };
const magpieDraft = { gateway: "http://127.0.0.1:3425" };
let updateState, updateAction, updateError = '';
const openSettingsDetails = new Set();
// 一体化设置：相似能力归入同一板块（Agent 接入/管理 → Agent；项目与归档 → 工作区）。
const labels = { general: "通用", agents: "Agent", projects: "工作区", backup: "备份与恢复" };
// 旧板块名作为别名路由，测试与外部调用无需同步改动。
const tabAlias = { extensions: "agents", archives: "projects" };
const presets = [["zcode", "ZCode"], ["deepseek", "DeepSeek Harness"], ["codex", "Codex"], ["qoder", "Qoder CN"]];
const page = document.createElement("dialog");
page.id = "runtime-dialog";
page.className = "settings-page";
page.hidden = true;
page.setAttribute("aria-labelledby", "settings-title");
document.querySelector(".main-pane").append(page);
const button = document.querySelector("#runtime-open");
const updateLink = document.querySelector("#update-open");
const disabled = () => working || connecting || backupWork ? "disabled" : "";
function connectionStatus(key, rows) {
  const message = connectionStates.get(key);
  if (message && !message.startsWith('可用')) return message;
  const count = rows.reduce((sum, row) => sum + (row.models?.length || 0), 0);
  return count ? `${count} 个模型` : message || (rows.some((row) => row.fetchedAt) ? '可用 · 默认模型' : rows.length ? '待检测' : '未连接');
}
function updatePage() {
  const busy = updateAction || updateState?.busy || updateState?.phase === 'installing';
  const controlsDisabled = busy || !updateState ? 'disabled' : '';
  const canCheck = updateState && !busy;
  const available = updateState?.available;
  return `<div class="settings-section" id="update-settings"><h2 tabindex="-1">软件更新</h2>
    <form id="update-settings-form" class="settings-form">
      <div class="settings-row">
        <span class="settings-hint">${updateState?.currentVersion ? '版本 ' + escape(updateState.currentVersion) : '正在读取版本…'}</span>
        <div class="settings-row-actions">
          <label class="desktop-preference"><span>自动检查更新</span><input type="checkbox" name="automatic" ${updateState?.automatic !== false ? 'checked' : ''} ${controlsDisabled}></label>
          <button class="secondary-button" type="button" data-update-action="check" ${canCheck ? '' : 'disabled'}>检查更新</button>
          ${available?.releasePage ? `<button class="secondary-button" type="button" data-update-action="openRelease" ${canCheck ? '' : 'disabled'}>查看 GitHub 发布</button>` : ''}
          ${available?.installable ? `<button class="primary-button" type="button" data-update-action="install" ${canCheck ? '' : 'disabled'}>下载并安装</button>` : ''}
        </div>
      </div>
    </form>
    <p class="settings-status" role="status">${escape(updateError || updateState?.message || '')}</p>
    ${available ? `<p class="settings-status">v${escape(available.version)} 可用${available.installable ? '。安装后重启 Zettra。' : '。'}</p>${available.notes ? `<pre class="settings-hint" style="white-space:pre-wrap;overflow-wrap:anywhere">${escape(available.notes)}</pre>` : ''}` : ''}
  </div>`;
}
function showUpdateSettings() {
  open("general");
  page.querySelector('#update-settings h2')?.focus();
}

function renderUpdates(force = false) {
  const version = updateState?.available?.version;
  updateLink.hidden = !version;
  if (version) {
    const label = "新版本 v" + version;
    updateLink.querySelector('span').textContent = label;
    updateLink.title = label;
    updateLink.setAttribute('aria-label', label);
  }
  const section = page.querySelector('#update-settings');
  if (page.hidden || !section || (!force && section.contains(document.activeElement) && document.activeElement.matches('input'))) return;
  section.outerHTML = updatePage();
}
async function runUpdate(action, payload = null) {
  if (updateAction || (action !== 'status' && updateState?.busy)) return;
  updateAction = action;
  updateError = '';
  renderUpdates(action !== 'status');
  try {
    updateState = await invoke('update_action', { action, payload });
  } catch (failure) {
    updateError = String(failure);
  } finally {
    updateAction = undefined;
    renderUpdates(action !== 'status');
  }
}
function settingsDetails(id, label, content) {
  return `<details id="${id}" class="settings-disclosure" ${openSettingsDetails.has(id) ? "open" : ""}><summary id="${id}-label">${label}</summary><div class="settings-disclosure-body">${content}</div></details>`;
}
function generalPage() {
  const diagnostic = runtimeDiagnostic();
  return `<section class="settings-section"><div class="settings-row settings-appearance"><h2 id="appearance-heading">外观</h2><div id="pref-theme" class="theme-options" role="radiogroup" aria-labelledby="appearance-heading">${[["light", "浅色"], ["dark", "深色"], ["system", "跟随系统"]].map(([value, label]) => `<label class="theme-option"><input type="radio" name="pref-theme" value="${value}" ${(document.documentElement.dataset.themePreference || "light") === value ? "checked" : ""}><span>${label}</span></label>`).join("")}</div></div></section>
    <section class="settings-section"><div class="settings-row"><h2>后台运行</h2><label class="desktop-preference"><span>关闭窗口后继续运行</span><input type="checkbox" id="pref-background" ${window.AgentStudioDesktop?.preferences.background !== false ? 'checked' : ''} ${window.AgentStudioDesktop?.ready ? '' : 'disabled'}></label></div></section>
    ${updatePage()}
    ${settingsDetails("settings-support", "诊断与开源许可", `<p class="settings-hint" role="status">${diagnostic ? escape(diagnostic.id + " · " + diagnostic.code + " · " + diagnostic.action + " · " + diagnostic.component) : "暂无连接诊断。"} </p><div class="settings-row-actions"><button type="button" class="secondary-button" data-license-folder="notices">桌面许可</button><button type="button" class="secondary-button" data-license-folder="runtime">运行时许可</button></div>`)}
    ${status.warning ? '<p class="settings-warning" role="status">上次退出未确认完成，请核对最近修改。</p>' : ""}
    ${idleMessage ? `<p class="settings-hint" role="status">${escape(idleMessage)}</p>` : ""}`;
}
function projectsPage() {
  return `<section class="settings-section"><h2>本地项目</h2><form id="engine-project-form" class="settings-form settings-project-form"><label class="sr-only" for="engine-project-path">本地 Git 项目目录</label><div class="settings-inline-form"><input id="engine-project-path" name="path" required maxlength="2048" placeholder="输入本地 Git 项目路径" ${disabled()}><button type="submit" class="primary-button" ${disabled()}>添加项目</button></div></form>
    <div class="engine-projects">${projects.length ? projects.map((project) => `<div class="settings-project"><strong>${escape(project.name)}</strong><span>${escape(project.path)}</span><div class="settings-row-actions"><button type="button" class="secondary-button" data-project-review="${escape(project.id)}">文件与差异</button><button type="button" class="secondary-button" data-project-context="${escape(project.id)}" aria-label="编辑${escape(project.name)}的共享资料">共享资料</button></div></div>`).join("") : '<p class="settings-empty">暂无项目</p>'}</div></section>
    ${archivedPage()}`;
}
function archivedPage() {
  const archives = window.AgentStudioArchives;
  const rows = archives?.list() || [];
  const { loading, error: failure } = archives?.status() || {};
  const status = loading ? "正在读取…" : rows.length ? rows.length + " 条" : "暂无";
  const list = rows.length ? rows.map((row) => `<div class="settings-archive-row"><strong>${escape(row.title)}</strong><span>${row.pending ? "旧归档待同步" : escape(new Date(row.createdAt).toLocaleString("zh-CN", { hour12: false }))}</span><button type="button" class="secondary-button" data-archive-restore="${escape(row.id)}" ${row.changing ? "disabled" : ""}>${row.changing ? "正在恢复…" : "恢复到工作区"}</button></div>`).join("") : loading || failure ? "" : '<p class="settings-empty">暂无归档</p>';
  const body = '<div class="settings-row-actions"><button type="button" class="secondary-button" data-archive-refresh ' + (loading ? "disabled" : "") + '>刷新</button></div>'
    + (loading ? '<p class="settings-status" role="status">正在读取归档…</p>' : "")
    + (failure ? '<p class="settings-error" role="alert">' + escape(failure) + '</p>' : "")
    + '<div class="settings-archive-list">' + list + '</div>';
  return settingsDetails("settings-archives", "归档会话 · " + status, body);
}

function backupMigrationFields() {
  const plan = migrationPlan?.file === backupDraft.file ? migrationPlan : undefined;
  return `<div class="settings-row-actions"><button class="secondary-button" form="profile-backup-form" type="submit" value="inspect-migration" ${disabled()}>检查换机备份</button></div>
    ${plan ? `<div class="settings-form"><h3>映射外部工作区</h3><p class="settings-status">填写新机器上的目录。激活后请重新连接 Agent。</p>
      ${plan.projects.length ? plan.projects.map((source, index) => `<label class="dialog-field"><span style="overflow-wrap:anywhere">${escape(source)}</span><input form="profile-backup-form" name="migration-${index}" value="${escape(plan.paths[index])}" maxlength="2048" placeholder="新机器上的完整目录路径" ${disabled()}></label>`).join('') : '<p class="settings-status">此备份没有需要改址的外部工作区。</p>'}</div>` : ''}`;
}
function backupPage() {
  const result = backupResult;
  const compatibility = result?.restoreCompatible === false ? '资料格式暂不支持恢复'
    : Array.isArray(result?.externalProjects) ? '可换机恢复，请确认外部工作区映射'
    : result?.restoreCompatible || (result?.sameProfile && result?.sameRuntime) ? '资料格式兼容，可准备恢复副本'
    : '来源资料尚未确认兼容';
  return `<div class="settings-section backup-section"><h2>加密资料备份</h2><p>保存 Zettra 的项目登记、私有对话、协作进度和托管工作区。原项目目录中的其他文件需另外备份。原生客户端的账号和配置绑定不随包导出。</p>
    <p class="settings-status">创建备份时会自动暂停后台服务并在完成后恢复。请妥善保管口令，软件不保存口令。</p>
    <form id="profile-backup-form" class="settings-form"><label class="dialog-field">备份文件完整路径<input name="file" value="${escape(backupDraft.file)}" required maxlength="4096" placeholder="D:\\Backups\\studio.asbackup" ${disabled()}></label><label class="dialog-field">备份口令<input name="password" type="password" autocomplete="off" required maxlength="1024" aria-describedby="backup-password-help" ${disabled()}></label><p id="backup-password-help" class="settings-status">至少8字节；创建时使用新的文件名，已有文件不会被覆盖。</p><div class="settings-row-actions"><button class="primary-button" type="submit" value="create" ${disabled() || status.state !== 'stopped' ? 'disabled' : ''}>创建备份</button><button class="secondary-button" type="submit" value="inspect" ${disabled()}>检查备份</button><button class="secondary-button" type="submit" value="prepare" ${disabled()}>准备恢复副本</button></div></form>
    ${backupMigrationFields()}
    <p class="settings-result" id="backup-result" role="status" aria-live="polite">${escape(backupMessage)}</p>
    ${result && !result.referenceOnly ? `<details class="backup-details" id="backup-archive-details" ${backupDetailsOpen ? 'open' : ''}><summary>备份校验信息</summary><dl class="backup-summary"><dt>文件</dt><dd>${escape(result.file || backupDraft.file)}</dd><dt>校验摘要</dt><dd>${escape(result.sha256 || result.archiveSha256)}</dd><dt>内容</dt><dd>${escape(result.files)} 个文件 · ${escape(result.bytes)} 字节</dd>${Object.hasOwn(result, 'sameRuntime') ? `<dt>兼容检查</dt><dd>${escape(compatibility)}</dd>` : ''}${result.stagedProfile ? `<dt>暂存位置</dt><dd>${escape(result.stagedProfile)}</dd>` : ''}</dl></details>` : ''}</div>${result?.review ? `<div class="settings-section backup-section" id="backup-review"><h2>恢复副本清单</h2>${result.referenceOnly ? '<p class="settings-status">上次准备的副本，请重新读取以核对内容和已保存的安排。</p>' : `<dl class="backup-summary"><dt>保留对话</dt><dd>${escape(result.review.sessions)}</dd><dt>派发未确认的历史输入</dt><dd>${escape(result.review.pendingInputs)}</dd><dt>保留队列输入</dt><dd>${escape(result.review.queuedInputs)}</dd><dt>保留持续目标</dt><dd>${escape(result.review.goals)}</dd><dt>已暂停协作</dt><dd>${escape(result.review.pausedWorkflows)}</dd><dt>已暂停定时任务</dt><dd>${escape(result.review.pausedSchedules)}</dd></dl>`}<p class="settings-status">${result.review.unresolvedReferences ? `${escape(result.review.unresolvedReferences)} 处协作引用需要核对，旧工作不会自动续跑。` : ''}${result.review.goals ? '目标和原预算已保留，续接方式与预算仍待核对。' : ''}内容仅供核对；资料替换由下方“事务激活”整目录完成，旧输入的重发仍未开放。请保留备份与独立副本。</p>${restoredReviewPage()}</div>` : ''}${activationPage()}`;
}


function readRestoreReference() {
  try {
    const raw=localStorage.getItem('agent-studio-restore-copy-v1');if(!raw||raw.length>1024)return;
    const saved=JSON.parse(raw);
    if(saved.version===1&&/^agent-studio-archive-[A-Za-z0-9]{6}$/.test(saved.copyId)&&/^[a-f0-9-]{36}$/i.test(saved.restorationId)&&Number.isSafeInteger(saved.sessions)&&saved.sessions>=0)
      return {copyId:saved.copyId,restorationId:saved.restorationId,referenceOnly:true,review:{sessions:saved.sessions}};
  }catch{}
}
const restoreTargetKey = selection => selection?.sessionId ? selection.sessionId+(selection.field==='goal'?'-goal':'-input-'+(selection.inputIndex||0)) : '';
const decisionLabels={'keep-paused':'保持暂停','exclude':'恢复后不再执行','new-input':'恢复后另建输入','new-goal':'恢复后另建目标'};
const restoreHash = value => typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const restoreId = value => typeof value==='string'&&/^[a-f0-9-]{36}$/i.test(value);
function validRestoreDecision(result,record,target) {
  const d=result.decision;
  if(d===null)return result.decisionSha256===null;
  return d&&restoreHash(result.decisionSha256)&&d.version===1&&restoreId(d.requestId)&&restoreHash(d.requestSha256)&&(d.previousDecisionSha256===null||restoreHash(d.previousDecisionSha256))&&
    d.source?.restorationId===backupResult.restorationId&&d.source.sessionId===record.sessionId&&d.source.target===target&&d.source.inputIndex===(target==='goal'?null:record.inputIndex)&&d.source.indexSha256===record.indexSha256&&d.source.recordSha256===record.recordSha256&&
    Object.hasOwn(decisionLabels,d.choice)&&typeof d.acknowledgeUnknownDelivery==='boolean'&&d.executionAllowed===false&&d.activationAllowed===false&&
    (['new-input','new-goal'].includes(d.choice)?restoreId(d.newInputId):d.newInputId===null)&&
    (d.choice==='new-goal'?target==='goal'&&Object.hasOwn(d,'newTokenBudget')&&(d.newTokenBudget===null||Number.isSafeInteger(d.newTokenBudget)&&d.newTokenBudget>0):!Object.hasOwn(d,'newTokenBudget'))&&
    (d.choice!=='new-input'||target==='input')&&d.budgetProtocolRequired===(d.choice==='new-goal'&&d.newTokenBudget!==null)&&typeof d.attachmentReviewRequired==='boolean'&&(!d.attachmentReviewRequired||d.choice==='new-input');
}
function restoreDecisionForm(record) {
  const goal=record.field==='goal';if(goal?!record.goal:record.kind==='none')return '';
  const d=record.decision,canPlan=goal?record.goal?.continuation==='explicit-new-goal'&&record.available:record.ownerMatches;
  const newChoice=goal?'new-goal':'new-input',draft=restoreDecisionDraft;
  const saved=d?decisionLabels[d.choice]+(d.choice==='new-goal'?' · 新预算'+(d.newTokenBudget===null?'不限量':' '+d.newTokenBudget):''):'尚未保存';
  return '<form id="restore-decision-form" class="restore-decision settings-form"><h3>恢复安排</h3><p class="settings-status">上次核对的安排：'+escape(saved)+'。保存只更新独立副本，当前不会执行。</p><label class="dialog-field">如何处理<select name="choice" id="restore-choice" required '+disabled()+'><option value="">选择恢复后的处理方式</option>'+['keep-paused','exclude',newChoice].map(value=>'<option value="'+value+'" '+(value===draft.choice?'selected':'')+' '+(value===newChoice&&!canPlan?'disabled':'')+'>'+decisionLabels[value]+'</option>').join('')+'</select></label>'+
    (draft.choice==='new-input'&&record.delivery==='unknown'?'<label class="restore-ack"><input type="checkbox" name="acknowledge" id="restore-acknowledge" '+(draft.acknowledge?'checked':'')+' required '+disabled()+'>我已知晓原输入可能已执行，另建输入可能重复工作。</label>':'')+
    (draft.choice==='new-goal'?'<label class="dialog-field">新目标预算<select name="budgetMode" id="restore-budget-mode" required '+disabled()+'><option value="">明确选择新预算</option><option value="finite" '+(draft.budgetMode==='finite'?'selected':'')+'>设置新的 token 上限</option><option value="unlimited" '+(draft.budgetMode==='unlimited'?'selected':'')+'>明确不限量</option></select></label>'+(draft.budgetMode==='finite'?'<label class="dialog-field">新的 token 上限<input name="budget" id="restore-budget" type="number" min="1" max="9007199254740991" step="1" inputmode="numeric" required value="'+escape(draft.budget)+'" '+disabled()+'></label>':'')+'<p class="settings-status">这是新预算，旧用量不会转移。有限预算需要执行协议支持，保存后仍不会启动目标。</p>':'')+
    '<button type="submit" id="restore-save-decision" class="secondary-button" '+disabled()+'>保存恢复安排</button></form>';
}
async function saveRestoreDecision(form) {
  if(working||connecting||backupWork||!restoreRecord||!backupResult?.copyId)return;
  const record=restoreRecord,target=record.field==='goal'?'goal':'input',data=new FormData(form),choice=String(data.get('choice')||'');
  restoreDecisionDraft={choice,budgetMode:String(data.get('budgetMode')||''),budget:String(data.get('budget')||''),acknowledge:data.get('acknowledge')==='on'};
  const draft=restoreDecisionDraft;
  if(!Object.hasOwn(decisionLabels,choice)||(choice==='new-input'&&target!=='input')||(choice==='new-goal'&&target!=='goal'))return;
  if(choice==='new-input'&&record.delivery==='unknown'&&!draft.acknowledge){error='请确认旧输入可能已执行后再保存安排';render();return;}
  if(choice==='new-goal'&&(!['finite','unlimited'].includes(draft.budgetMode)||(draft.budgetMode==='finite'&&(!Number.isSafeInteger(Number(draft.budget))||Number(draft.budget)<=0)))){error='请明确选择有效的新目标预算';render();return;}
  const intent={action:'decide',copyId:backupResult.copyId,restorationId:backupResult.restorationId,sessionId:record.sessionId,inputIndex:record.inputIndex,target,
    expectedIndexSha256:record.indexSha256,expectedRecordSha256:record.recordSha256,expectedDecisionSha256:record.decisionSha256,choice,acknowledgeUnknownDelivery:draft.acknowledge,
    ...(choice==='new-goal'?{tokenBudget:draft.budgetMode==='unlimited'?null:Number(draft.budget)}:{})};
  const fingerprint=JSON.stringify(intent);
  if(restoreDecisionRequest?.fingerprint!==fingerprint)restoreDecisionRequest={fingerprint,request:{...intent,requestId:crypto.randomUUID()}};
  const request=restoreDecisionRequest.request;
  backupAction='decide';error='';backupMessage='正在保存恢复安排…';
  backupWork=(async()=>{try{
    const result=await profileRequest(request);
    if(result?.copyId!==request.copyId||result.restorationId!==request.restorationId||result.sessionId!==record.sessionId||result.target!==target||result.indexSha256!==record.indexSha256||result.recordSha256!==record.recordSha256||result.executionAllowed!==false||result.activationAllowed!==false||!validRestoreDecision(result,record,target)||result.decision?.requestId!==request.requestId||result.decision.choice!==request.choice||(choice==='new-goal'&&result.decision.newTokenBudget!==request.tokenBudget))throw Error('恢复安排回执无法确认，请用相同内容重试或重新读取');
    restoreRecord={...record,decision:result.decision,decisionSha256:result.decisionSha256};restoreDecisionDraft={choice:'',budgetMode:'',budget:'',acknowledge:false};restoreDecisionRequest=undefined;
    backupMessage='恢复安排已保存，旧工作仍未执行。正式恢复、配置与引用核对仍待完成。';
  }catch(failure){error=String(failure);backupMessage='保存结果未确认，可用相同内容重试或重新读取；请勿据此判断尚未保存。';}
  finally{backupAction=undefined;backupWork=undefined;render();if(!page.hidden&&tab==='backup')document.querySelector('#restore-save-decision')?.focus({preventScroll:true});}})();render();return backupWork;
}

function restoredReviewPage() {
  const list=restoreSessions, record=restoreRecord, selected=restoreSelection.sessionId;
  const budget=record?.goal?.budget;
  const viewingGoal=record?.field==='goal';
  const inputNavigation=!record?'':viewingGoal?'<p class="restore-goal-heading">原持续目标</p>':'<div class="settings-row-actions"><span>'+(record.totalInputs?'原输入 '+escape(record.inputIndex+1)+' / '+escape(record.totalInputs):'没有待核对输入')+'</span><button type="button" id="restore-prev-input" class="text-button" data-restore-input="'+(record.inputIndex-1)+'" '+(disabled()||record.inputIndex===0?'disabled':'')+'>上一条</button><button type="button" id="restore-next-input" class="text-button" data-restore-input="'+(record.inputIndex+1)+'" '+(disabled()||record.inputIndex+1>=record.totalInputs?'disabled':'')+'>下一条</button></div>';
  const budgetText=!budget?'':budget.kind==='finite'?('原预算 '+budget.limit+' · 已用 '+(budget.tokensUsed??'未记录')+' · 剩余 '+(budget.remaining??'无法确认')+'；当前不能自动转移。'):budget.kind==='unlimited'?'原预算不限量，续接仍需明确创建新目标。':budget.kind==='unspecified'?'原预算未指定，不能默认为不限量。':'原预算无法确认，需另行核对。';
  return '<details class="backup-details" id="restore-review-details" '+(restoreReviewOpen?'open':'')+'><summary>查看待核对内容</summary><p class="settings-status">只读核对独立副本，查看不会重新派发旧输入或继续目标。</p><div class="settings-row-actions"><button type="button" id="restore-load" class="secondary-button" data-restore-list="'+(list?.offset||0)+'" '+disabled()+'>'+(list?'重新核对本页':'读取对话记录')+'</button>'+(list?'<span class="settings-status">共 '+escape(list.total)+' 条对话</span>':'')+'</div>'+
    (list?'<label class="dialog-field">原对话<select id="restore-session" '+disabled()+'><option value="">选择要核对的对话</option>'+list.sessions.map(row=>'<option value="'+escape(row.sessionId)+'" '+(row.sessionId===selected?'selected':'')+'>'+escape(row.title)+' · '+escape(row.pendingInputs+row.queuedInputs)+' 条输入'+(row.goal?' · 有目标':'')+'</option>').join('')+'</select></label><div class="settings-row-actions">'+(list.offset?'<button type="button" class="text-button" data-restore-list="'+Math.max(0,list.offset-16)+'" '+disabled()+'>上一页对话</button>':'')+(list.nextOffset!==null?'<button type="button" class="text-button" data-restore-list="'+list.nextOffset+'" '+disabled()+'>下一页对话</button>':'')+'</div>':'')+
    (record?'<div class="restore-record">'+inputNavigation+'<label class="dialog-field">查看内容<select id="restore-field" '+disabled()+'>'+[['visible','用户内容'],['frozen','原冻结提示词'],['goal','持续目标']].map(([value,label])=>'<option value="'+value+'" '+(value===record.field?'selected':'')+' '+(value==='goal'&&!record.goal?'disabled':'')+'>'+label+'</option>').join('')+'</select></label>'+(!viewingGoal?'<p class="settings-status restore-input-context">'+(record.kind==='pending'?'原输入派发结果未确认，不能据此判断未执行。':record.kind==='queued'?'保留的旧队列输入尚未重新派发。':'')+(!record.ownerMatches&&record.kind!=='none'?'原作者与对话所有者不一致或未记录，后续续接需另行核对。':'')+'</p>':'')+(viewingGoal&&record.goal?'<p class="settings-status">'+escape(budgetText)+'</p>':'')+(record.available?'<pre class="restore-record-text" tabindex="0" aria-label="恢复记录正文">'+escape(record.text||'此内容为空。')+'</pre>':'<p class="settings-empty">此记录没有保存该内容，请切换查看类型。</p>')+'<div class="settings-row-actions"><button type="button" id="restore-prev-text" class="text-button" data-restore-text="'+Math.max(0,record.textOffset-4096)+'" '+(disabled()||record.textOffset===0?'disabled':'')+'>上一段</button><span class="settings-status">'+escape(record.totalCharacters)+' 字'+(record.totalCharacters?' · 从第 '+escape(record.textOffset+1)+' 字查看':'')+'</span><button type="button" id="restore-next-text" class="text-button" data-restore-text="'+(record.nextTextOffset??0)+'" '+(disabled()||record.nextTextOffset===null?'disabled':'')+'>下一段</button></div>'+(!viewingGoal&&record.otherItems?'<p class="settings-status restore-attachments">另有 '+escape(record.otherItems)+' 项非文本内容（'+record.itemTypes.map(escape).join('、')+'），引用保留在副本中；本页不回读原附件路径。</p>':'')+restoreDecisionForm(record)+'</div>':'')+'</details>';
}
async function reviewRestore(query) {
  if(working||connecting||backupWork||!backupResult?.copyId)return;
  const focusId=page.contains(document.activeElement)?document.activeElement.id:'';
  const selection={offset:0,inputIndex:0,textOffset:0,field:'visible',...query};
  if(restoreTargetKey(selection)!==restoreTargetKey(restoreSelection))restoreDecisionDraft={choice:'',budgetMode:'',budget:'',acknowledge:false};
  restoreDecisionRequest=undefined;
  restoreSelection=selection;restoreRecord=undefined;restoreReviewOpen=true;backupAction='review';error='';backupMessage='正在核对恢复记录…';
  const request={action:'review',copyId:backupResult.copyId,restorationId:backupResult.restorationId,...selection};
  backupWork=(async()=>{
    try {
      const result=await profileRequest(request),count=n=>Number.isSafeInteger(n)&&n>=0,hash=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
      const finite=n=>typeof n==='number'&&Number.isFinite(n)&&n>=0,budgetValid=b=>b&&(b.kind==='finite'?finite(b.limit)&&(b.tokensUsed===null||finite(b.tokensUsed))&&(b.remaining===null||finite(b.remaining))&&b.transfer==='unsupported':b.kind==='unlimited'?(b.tokensUsed===null||finite(b.tokensUsed))&&b.transfer==='explicit-new-goal':b.kind==='unspecified'?b.transfer==='requires-review':b.kind==='invalid'&&b.transfer==='unsupported');
      let valid=result?.copyId===request.copyId&&result?.restorationId===request.restorationId&&result.executionAllowed===false&&result.activationAllowed===false&&hash(result.indexSha256);
      if(selection.sessionId)valid=valid&&result.sessionId===selection.sessionId&&result.inputIndex===selection.inputIndex&&result.field===selection.field&&result.textOffset===selection.textOffset&&hash(result.recordSha256)&&hash(result.contentSha256)&&typeof result.title==='string'&&typeof result.text==='string'&&Array.from(result.text).length<=4096&&typeof result.available==='boolean'&&count(result.totalInputs)&&count(result.totalCharacters)&&count(result.otherItems)&&typeof result.ownerMatches==='boolean'&&['pending','queued','none'].includes(result.kind)&&['unknown','not-replayed','none'].includes(result.delivery)&&Array.isArray(result.itemTypes)&&result.itemTypes.length<=16&&result.itemTypes.every(s=>typeof s==='string')&&(result.nextTextOffset===null||count(result.nextTextOffset)&&result.nextTextOffset>result.textOffset&&result.nextTextOffset<=result.totalCharacters)&&(result.goal===null||typeof result.goal?.status==='string'&&budgetValid(result.goal.budget))&&(!restoreSessions||result.indexSha256===restoreSessions.indexSha256);
      else valid=valid&&result.offset===selection.offset&&count(result.total)&&result.total===backupResult.review.sessions&&Array.isArray(result.sessions)&&result.sessions.length<=16&&result.sessions.length<=result.total&&new Set(result.sessions.map(row=>row.sessionId)).size===result.sessions.length&&result.sessions.every(row=>/^[a-f0-9-]{36}$/i.test(row.sessionId)&&typeof row.title==='string'&&count(row.pendingInputs)&&count(row.queuedInputs)&&typeof row.goal==='boolean')&&(result.nextOffset===null||count(result.nextOffset)&&result.nextOffset>result.offset&&result.nextOffset<=result.total);
      if(selection.sessionId)valid=valid&&validRestoreDecision(result,result,selection.field==='goal'?'goal':'input');
      if(!valid)throw Error('恢复审阅结果无法确认，请保留副本并重新核对');
      if(selection.sessionId)restoreRecord=result;else restoreSessions=result;
      backupMessage='恢复记录已核对，旧工作仍未执行。';
    }catch(failure){error=String(failure);backupMessage='恢复记录未能确认，请保留副本并重试。';}
    finally{backupAction=undefined;backupWork=undefined;render();if(!page.hidden&&tab==='backup'){const focus=document.getElementById(focusId);if(focus&&!focus.disabled)focus.focus({preventScroll:true});}}
  })();render();return backupWork;
}

async function maintainBackup(action, file, password, migrate = false) {
  if (working || connecting || backupWork || !['create', 'inspect', 'prepare'].includes(action)) return;
  let resume = false;
  if (action === 'create' && status.state !== 'stopped') {
    await perform('stop');
    if (status.state !== 'stopped') { error = '后台服务未能自动暂停，请稍后重试创建备份'; render(); return; }
    resume = true;
  }
  const bytes = new TextEncoder().encode(password).length;
  if (bytes < 8 || bytes > 1024) { error = '备份口令需为8至1024字节'; render(); return; }
  const plan = migrationPlan?.file === file ? migrationPlan : undefined;
  if (action === 'prepare' && plan && plan.paths.some(target => !target.trim())) { error = '请填写每个外部工作区的目标目录'; render(); return; }
  if (action !== 'prepare') migrationPlan = undefined;
  backupDraft.file = file; backupResult = undefined; restoreSessions = undefined; restoreRecord = undefined; restoreSelection = {}; restoreReviewOpen = false; backupAction = action; error = '';
  backupMessage = ({ create: '正在创建加密备份…', inspect: '正在验证备份…', prepare: '正在验证备份并暂停恢复副本中的旧任务…' })[action];
  const request = { action, password, [action === 'create' ? 'destination' : 'source']: file };
  if (action === 'inspect' && migrate) request.migrate = true;
  if (action === 'prepare' && plan) Object.assign(request, {
    migrate: true, archiveSha256: plan.sha256,
    projectMappings: plan.projects.map((sourcePath, index) => ({ sourcePath, targetPath: plan.paths[index].trim() })),
  });
  backupWork = (async () => {
    try {
      const result = await profileRequest(request);
      if (action === 'inspect' && Array.isArray(result?.externalProjects)) {
        if (!/^[a-f0-9]{64}$/.test(result.archiveSha256) || result.externalProjects.some(source => typeof source !== 'string')) throw Error('归档工作区无法确认');
        migrationPlan = { file, sha256: result.archiveSha256, projects: result.externalProjects, paths: result.externalProjects.map(() => '') };
      }
      if (action === 'prepare' && (!/^agent-studio-archive-[A-Za-z0-9]{6}$/.test(result?.copyId || '') || !/^[a-f0-9-]{36}$/i.test(result?.restorationId || '') || result?.activationAllowed !== false || result?.executionPreparationComplete !== false || result?.review?.verified !== true || result.review.executionAllowed !== false || ['sessions','pendingInputs','queuedInputs','goals','pausedWorkflows','unresolvedReferences','pausedSchedules','retiredOperations'].some(key => !Number.isSafeInteger(result.review[key]) || result.review[key] < 0))) throw new Error('恢复准备结果无法确认，请保留备份和独立副本后重试');
      backupResult = { ...result, file }; backupDetailsOpen = action !== 'prepare';
      if(action==='prepare')try{localStorage.setItem('agent-studio-restore-copy-v1',JSON.stringify({version:1,copyId:result.copyId,restorationId:result.restorationId,sessions:result.review.sessions}));}catch{}
      backupMessage = ({
        create: '加密备份已完成。',
        inspect: result?.restoreCompatible === false ? '备份文件校验通过，当前版本暂不支持此资料格式。' : '归档验证通过，当前资料未替换。',
        prepare: '恢复副本准备完成，旧任务已暂停；当前资料未替换。',
      })[action];
    } catch (failure) { error = String(failure); backupMessage = '操作未完成，请保留原资料及现有备份文件。'; }
    finally { request.password = ''; backupAction = undefined; backupWork = undefined; render(); if (resume) void perform('start'); }
  })();
  render();
  return backupWork;
}
function activationPage() {
  const copyId = backupResult?.copyId;
  if (!copyId) return '';
  const row = activation, busy = Boolean(working || backupWork || activationWork);
  const state = !row ? '尚未核对激活日志。'
    : row.state === 'no-activation-journal' ? '当前资料尚未由本软件替换过。'
    : row.phase === 'verified-live' ? '当前资料已事务激活（副本 ' + row.copyId + '）；激活前的资料仍单独保留，可回退。'
    : row.phase === 'rolled-back' ? '已回退到激活前的资料（副本 ' + row.copyId + '）。'
    : row.needsResolution ? '上次资料切换未确认完成（阶段 ' + row.phase + '），请先完成上次激活或回退。'
    : '激活日志阶段：' + row.phase + '。';
  const canActivate = !busy && /^[a-f0-9-]{36}$/i.test(String(backupResult.restorationId || '')) && (!row || row.state === 'no-activation-journal' || row.phase === 'aborted-before-swap' || row.phase === 'reverted-after-swap' || row.phase === 'reverted-after-crash');
  return `<div class="settings-section backup-section" id="backup-activation"><h2>恢复副本的事务激活</h2><p class="settings-status">激活把已准备好的独立副本与当前资料整目录互换，并在同目录写下激活日志；任一步失败都会按日志退回激活前的资料。激活时会自动暂停后台服务，完成后自动恢复。</p>
    <p class="settings-status" id="activation-state" role="status" aria-live="polite">${escape(state)}${activationMessage ? ' ' + escape(activationMessage) : ''}</p>
    <div class="settings-row-actions"><button type="button" class="secondary-button" data-activation="status" ${busy ? 'disabled' : ''}>核对激活日志</button><button type="button" class="primary-button" data-activation="activate" ${canActivate ? '' : 'disabled'}>事务激活</button><button type="button" class="secondary-button" data-activation="rollback" ${!busy && row?.activationAllowed ? '' : 'disabled'}>回退到激活前</button></div></div>`;
}
async function runActivation(action) {
  const copyId = backupResult?.copyId;
  if (!['status', 'activate', 'rollback'].includes(action) || !copyId || working || backupWork || activationWork) return;
  let resume = false;
  if (action !== 'status' && status.state !== 'stopped') {
    await perform('stop');
    if (status.state !== 'stopped') { error = '后台服务未能自动暂停，请稍后重试'; render(); return; }
    resume = true;
  }
  if (action === 'activate' && !/^[a-f0-9-]{36}$/i.test(String(backupResult.restorationId || ''))) { if (resume) void perform('start'); error = '请先准备恢复副本，再执行事务激活'; render(); return; }
  const request = action === 'status' ? { action: 'activation-status', copyId } : { action, copyId, ...(action === 'activate' ? { restorationId: backupResult.restorationId } : {}) };
  activationAction = action; error = ''; activationMessage = action === 'status' ? '正在核对激活日志…' : action === 'activate' ? '正在事务激活…' : '正在回退…';
  activationWork = (async () => {
    try {
      const result = await profileRequest(request);
      if (result?.copyId && result.copyId !== copyId) throw new Error('激活回执的副本标识不一致，请按激活日志核对后再重试');
      if (action === 'activate' && (result.activationAllowed !== true || !['live-activated', 'already-live'].includes(result.state))) throw new Error('事务激活回执未确认完成，请按激活日志核对');
      if (action === 'rollback' && result.activationAllowed !== false) throw new Error('回退回执仍声明允许激活，请按激活日志核对');
      activation = { ...result, copyId, queriedAt: new Date().toISOString() };
      activationMessage = action === 'activate' ? '已切换资料。请重新连接后核对对话与项目。' : action === 'rollback' ? '已恢复之前的资料，请重新连接。' : '激活日志已核对。';
      if (action !== 'status') backupMessage = activationMessage;
    } catch (failure) { error = String(failure); activationMessage = '操作未完成，请保留原资料与激活日志，不要据此判断未生效。'; }
    finally { activationAction = undefined; activationWork = undefined; render(); if (resume) void perform('start'); }
  })();
  render();
  return activationWork;
}
function agentsPage() {
  const configured = preview.filter((row) => row.configured && row.models.length);
  return `<div class="settings-section"><h2>本地 Agent</h2><div class="settings-agent-list">${presets.map(([id, name]) => {
    const rows = providers.filter((provider) => !provider.viaMagpie && provider.agentType === (id === 'qoder' ? 'qoder-cn' : id));
    return `<div class="settings-agent-row"><strong>${name}</strong><span role="status">${escape(connectionStatus('preset:' + id, rows))}</span><button type="button" class="secondary-button" data-preset="${id}" ${disabled()}>${working && connectionStates.get('preset:' + id)?.startsWith('正在') ? '处理中…' : rows.length ? '检测连接' : '连接'}</button></div>`;
  }).join("")}</div>
    ${settingsDetails("settings-agent-path", "指定程序路径", `<form id="engine-agent-form" class="settings-form"><div class="settings-form-grid"><label class="dialog-field">Agent<select name="preset" ${disabled()}>${presets.map(([id, name]) => `<option value="${id}" ${agentDraft.preset === id ? "selected" : ""}>${name}</option>`).join("")}</select></label><label class="dialog-field">程序路径（可选）<input name="executable" value="${escape(agentDraft.executable)}" maxlength="4096" placeholder="自动查找已安装的程序" ${!['zcode','qoder','codex'].includes(agentDraft.preset) ? "disabled" : disabled()}></label></div><button class="primary-button" ${disabled()}>${working ? '正在处理…' : '连接并检测'}</button></form>`)}<p class="settings-result" role="status">${escape(agentMessage)}</p></div>
    <div class="settings-section"><div class="settings-row"><h2>Magpie 模型</h2><button class="text-button" data-settings-refresh ${loadingSources ? "disabled" : ""}>${loadingSources ? "读取中…" : "刷新配置"}</button></div><div class="settings-source-list">${preview.length ? preview.map((row) => `<div class="settings-agent-row"><strong>${row.agentType === 'codex' ? 'Codex' : 'DeepSeek Harness'}</strong><span>${row.error ? escape(row.error) : row.configured ? `${row.models.length} 个模型` : "未在 Magpie 中配置"}</span></div>`).join("") : '<p class="settings-empty">读取 Magpie 的客户端配置后同步模型</p>'}</div>
    <form id="engine-magpie-form" class="settings-form"><label class="dialog-field">网关地址<input name="gateway" value="${escape(magpieDraft.gateway)}" required maxlength="200" ${disabled()}></label><div class="settings-row-actions"><button class="primary-button" ${disabled() || loadingSources || !configured.length ? "disabled" : ""}>同步模型</button><button type="button" id="magpie-providers" class="secondary-button" data-magpie-providers ${magpieOpening ? 'disabled' : ''}>管理提供商</button></div><p class="settings-result" role="status">${escape(magpieManagementMessage)}</p><p id="magpie-result" class="settings-result" role="status">${escape(magpieMessage)}</p></form></div>
    ${extensionsPage()}`;
}
function directoryRows() {
  const query = directoryQuery.trim().toLowerCase();
  const rows = directory.filter((row) => `${row.name} ${row.id}`.toLowerCase().includes(query));
  return rows.map((row) => {
    const saved = providers.find((provider) => !provider.viaMagpie && provider.cliType === row.cliType && provider.agentType === row.id);
    const key = `${row.cliType}:${row.id}`;
    const detectedBadge = row.detected && !saved ? '<em class="agent-detected">已检测到本机安装</em>' : '';
    return `<div class="settings-agent-row"><strong title="${escape(row.id)}">${escape(row.name)}${detectedBadge}</strong><span role="status">${escape(row.unavailableReason || (saved || connectionStates.has(key) ? connectionStatus(key, saved ? [saved] : []) : row.version || '原生适配'))}</span><button type="button" class="secondary-button" data-directory-agent="${escape(key)}" ${!row.supported ? 'disabled' : disabled()}>${working && connectionStates.get(key)?.startsWith('正在') ? '处理中…' : saved ? '检测连接' : '接入并检测'}</button></div>`;
  }).join('') || `<p class="settings-empty">${loadingDirectory ? '正在读取目录…' : directoryLoaded ? '没有匹配的 Agent，可在下方手动连接' : '目录尚未读取'}</p>`;
}
function extensionsPage() {
  const count = directory.length;
  const summaryStatus = loadingDirectory ? '正在读取…' : directoryError ? '读取失败' : directoryLoaded ? `${count} 个可接入` : '尚未读取';
  return `${settingsDetails("settings-directory", `Agent 目录 <span class="settings-disclosure-status">${summaryStatus}</span>`, `<p class="settings-empty">接入 Agent 后可使用它的账号与模型。首次检测可能会下载运行时。</p><div class="settings-row"><input id="agent-directory-search" type="search" maxlength="120" placeholder="搜索 Agent，如 Gemini、OpenCode、Claude…" value="${escape(directoryQuery)}" aria-label="搜索 Agent"><button type="button" class="text-button" data-directory-refresh ${loadingDirectory ? 'disabled' : ''}>刷新</button></div><p role="status" class="settings-result">${escape(agentMessage)}</p>${directoryError ? `<p class="settings-error" role="alert">${escape(directoryError)}</p>` : ''}<div id="agent-directory-list">${directoryRows()}</div>`)}
    ${settingsDetails("settings-acp", "手动连接 ACP Agent", `<form id="engine-extension-form" class="settings-form"><div class="settings-form-grid"><label class="dialog-field">名称<input name="name" value="${escape(extensionDraft.name)}" required maxlength="100" ${disabled()}></label><label class="dialog-field">程序<input name="command" value="${escape(extensionDraft.command)}" required maxlength="4096" placeholder="本机命令或 C:\\Tools\\agent.exe" ${disabled()}></label></div><label class="dialog-field">参数（JSON）<input name="args" value="${escape(extensionDraft.args)}" ${disabled()}></label><label class="dialog-field">环境变量（JSON）<textarea name="env" rows="3" ${disabled()}>${escape(extensionDraft.env)}</textarea></label><p id="agent-extension-error" role="alert"></p><button class="primary-button" ${disabled()}>连接并检测</button></form>`)}`;
}
// Synchronous by contract: tests and open() read the panel right after calls,
// so burst coalescing is deliberately NOT applied here.
// Keep the panel shell mounted and update the tab body only when its markup changes.
let shellReady = false, lastTabContent = null;
let settingsOpener;
function ensureShell() {
  if (shellReady && page.querySelector(".settings-panel")) return;
  page.innerHTML = `<div class="settings-panel"><header class="settings-navigation"><div class="settings-topline"><h1 id="settings-title">设置</h1><button type="button" class="icon-button settings-close" data-engine="close" aria-label="关闭设置" title="关闭设置"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg></button></div><nav aria-label="设置分类">${Object.entries(labels).map(([id, name]) => `<button type="button" data-settings-tab="${id}">${name}</button>`).join("")}</nav></header><div class="settings-scroll" id="settings-scroll"></div></div>`;
  shellReady = true;
  lastTabContent = null;
}
function render() {
  ensureShell();
  const body = page.querySelector(".settings-scroll");
  const focus = body?.contains(document.activeElement) ? document.activeElement : null;
  for (const detail of page.querySelectorAll(".settings-disclosure")) {
    if (detail.open) openSettingsDetails.add(detail.id);
    else openSettingsDetails.delete(detail.id);
  }
  const scroll = page.dataset.tab === tab ? body?.scrollTop : 0;
  const label = { stopped: "尚未启动", starting: "正在启动", ready: "已连接", stopping: "正在停止", failed: "需要处理" }[status.state] || "状态未知";
  if (button.getAttribute("aria-label") !== `设置 ${label}`) button.setAttribute("aria-label", `设置 ${label}`);
  for (const item of page.querySelectorAll("[data-settings-tab]")) {
    if (item.dataset.settingsTab === tab) item.setAttribute("aria-current", "page");
    else item.removeAttribute("aria-current");
  }
  const content = `${error ? `<p class="settings-error" role="alert">${escape(error)}</p>` : ""}${({ general: generalPage, agents: agentsPage, projects: projectsPage, backup: backupPage })[tab]()}`;
  if (body && content !== lastTabContent) {
    body.innerHTML = content;
    lastTabContent = content;
    body.scrollTop = scroll || 0;
    const replacement = focus?.id ? document.getElementById(focus.id) : focus?.form?.id && document.getElementById(focus.form.id)?.elements.namedItem(focus.name);
    if (replacement && !replacement.disabled) { replacement.focus({ preventScroll: true }); if (typeof focus.selectionStart === "number") replacement.setSelectionRange(focus.selectionStart, focus.selectionEnd); }
  } else if (body) body.scrollTop = scroll || 0;
  page.dataset.tab = tab;
  document.documentElement.dataset.runtimeState = status.state;
  window.dispatchEvent(new CustomEvent("agent-studio:runtime", { detail: { ...status } }));
}
async function refreshProjects() { projects = await request("projects"); window.dispatchEvent(new CustomEvent("agent-studio:projects", { detail: projects })); }
async function loadSources() {
  if (loadingSources || status.state !== "ready") return;
  const gateway = magpieDraft.gateway;
  const generation = ++sourcesGeneration;
  loadingSources = true; render();
  try {
    const rows = await request("chatCatalog");
    if (generation !== sourcesGeneration) return;
    providers = rows; render();
    const result = await request("chatMagpiePreview", { gateway });
    if (generation !== sourcesGeneration) return;
    if (gateway === magpieDraft.gateway) preview = result;
    const current = await request("chatCatalog");
    if (generation !== sourcesGeneration) return;
    providers = current;
    window.dispatchEvent(new CustomEvent("agent-studio:providers"));
  } catch { if (generation === sourcesGeneration) magpieMessage = "无法读取模型配置，请检查 Magpie 是否运行"; }
  finally { if (generation === sourcesGeneration) { loadingSources = false; render(); } }
}
async function loadDirectory(force = false) {
  if (loadingDirectory || status.state !== 'ready' || (directoryLoaded && !force)) return;
  const generation = engineGeneration;
  loadingDirectory = true; directoryError = ''; render();
  try {
    const [entries, rows] = await Promise.all([request('chatAgentDirectory'), request('chatCatalog')]);
    if (generation !== engineGeneration) return;
    directory = entries; providers = rows; directoryLoaded = true;
  } catch (failure) { if (generation === engineGeneration) directoryError = `无法读取 Agent 目录：${String(failure)}`; }
  finally { if (generation === engineGeneration) { loadingDirectory = false; render(); } }
}
async function perform(action, payload, connectionKey) {
  if (!['start', 'stop', 'refresh', 'idleStop'].includes(action) && status.state !== 'ready') {
    try { await ensureReady(); } catch { return; }
  }
  if (working || (backupWork && action !== 'start') || (connecting && !['stop', 'refresh'].includes(action))) return;
  if (action === 'stop') automaticPaused = true;
  const restart = action === "start" && status.state === "failed";
  const isConnection = ['chatConnectAgent', 'chatAddAgent'].includes(action);
  if (action === 'start' || action === 'stop') {
      idleMessage = '';
      hiddenSince = lastIdleAttempt = undefined;
    ++engineGeneration; ++sourcesGeneration; loadingSources = false; connecting = false;
    loadingDirectory = false; directoryLoaded = false;
    for (const [id, value] of connectionStates) if (value.startsWith('正在')) connectionStates.set(id, '检测已中止，可重试');
  }
  const generation = engineGeneration;
  if (isConnection) connecting = true; else working = true;
  error = "";
  const key = connectionKey || (action === 'chatConnectAgent' ? 'preset:' + payload.preset : 'custom');
  let savedAgent;
  if (isConnection) { ++sourcesGeneration; loadingSources = false; connectionStates.set(key, '正在连接…'); agentMessage = '正在连接…'; }
  if (action === "start") status.state = "starting";
  if (action === "stop") status.state = "stopping";
  render();
  try {
    if (restart) await request("stop");
    if (action === "addProject") { projects = await request(action, payload); await refreshProjects(); }
    else if (["chatConnectAgent", "chatAddAgent"].includes(action)) {
      const result = await request(action, payload);
      if (generation !== engineGeneration) return;
      savedAgent = result;
      agentMessage = `已添加 ${result.name}，正在检测模型与连接…`;
      connectionStates.set(key, '正在检测模型…');
      const savedProviders = await request("chatCatalog");
      if (generation !== engineGeneration) return;
      providers = savedProviders;
      window.dispatchEvent(new CustomEvent("agent-studio:providers", { detail: result }));
      render();
      const probe = await request('chatRefresh', { configId: result.id, force: true });
      if (generation !== engineGeneration) return;
      window.dispatchEvent(new CustomEvent('agent-studio:agent-probe', { detail: { id: result.id, probe } }));
      if (probe.error && !probe.authRequired) throw new Error(probe.error);
      if (probe.authRequired) {
        connectionStates.set(key, '需要登录');
        agentMessage = `已添加 ${result.name}。请先在原软件完成登录，再点击检测连接。`;
      } else {
        connectionStates.set(key, probe.models?.length ? `能力已读取 · ${probe.models.length} 个模型` : '能力已读取 · 默认模型');
        agentMessage = `${result.name} 能力已读取${probe.models?.length ? `，${probe.models.length} 个模型可选` : '，使用 Agent 默认模型'}。实际请求仍取决于账号与网关连接。`;
      }
      const readyProviders = await request('chatCatalog');
      if (generation !== engineGeneration) return;
      providers = readyProviders;
      window.dispatchEvent(new CustomEvent('agent-studio:providers', { detail: result }));
    } else if (action === "chatMagpie") {
      const result = await request(action, payload); magpieMessage = `已同步 ${result.providers.map((row) => row.name).join('、')}`;
      providers = await request("chatCatalog");
      window.dispatchEvent(new CustomEvent("agent-studio:providers", { detail: result }));
    } else if (action === 'idleStop') {
      const result = await request('idleStop');
      if (generation !== engineGeneration) return;
      status = { ...status, ...result };
      idleMessage = result.recycled ? '空闲资源已释放，下一次使用时自动连接。' : result.idleBlocked || '当前工作尚未结束，暂缓释放。';
      if (result.state === 'stopped') { ++engineGeneration; ++sourcesGeneration; loadingSources = false; loadingDirectory = false; directoryLoaded = false; working = false; render(); }
    } else {
      status = await request(action === "refresh" ? "status" : action);
      if (status.state === "ready" && action === "refresh") await refreshProjects().catch(() => { error = "项目列表暂时无法读取，可重新刷新。"; });
    }
  } catch (failure) {
    if (generation !== engineGeneration) return;
    error = String(failure);
    if (isConnection) { connectionStates.set(key, '连接失败'); agentMessage = savedAgent ? `${savedAgent.name} 已添加，连接尚未就绪。${error}` : `连接未完成。${error}`; }
    if (action === "start" || action === "stop" || action === "refresh") {
      try { status = await request("status"); } catch { status = { state: "failed", chatReady: false }; }
      if (action === "start") status = { ...status, state: "failed", error };
    }
  } finally {
    if (generation === engineGeneration) {
      if (isConnection) connecting = false; else working = false;
      render();
    }
  }
  if (action === 'start' && status.state === 'ready' && !page.hidden) {
    if (tab === 'agents') { void loadSources(); void loadDirectory(); }
  }
  if (action === 'start' && status.state === 'ready') void checkIdle();
}
function open(section = "general") {
  tab = labels[section] ? section : tabAlias[section] || "general";
  const opening = page.hidden;
  if (opening) {
    settingsOpener = document.activeElement;
    window.AgentStudioCollaboration?.close();
    page.hidden = false;
    document.documentElement.classList.add("settings-open");
    button.classList.add("active");
  }
  render();
  if (opening) {
    page.showModal();
    page.querySelector('[aria-current="page"]').focus();
  }
  if (tab === "general") void runUpdate("status");

  if (status.state !== 'ready' && !['general', 'backup', 'archives'].includes(tab)) {
    void ensureReady().then(() => {
      if (page.hidden) return;
      if (tab === 'agents') { void loadSources(); void loadDirectory(); }
      if (tab === 'projects') { void refreshProjects().catch((failure) => { error = String(failure); render(); }); void window.AgentStudioArchives.refresh(); }
    }).catch(() => {});
    return;
  }
  if (tab === "agents") { void loadSources(); void loadDirectory(); }
}
function close() {
  if (page.hidden) return;
  page.close();
  page.hidden = true;
  document.documentElement.classList.remove("settings-open");
  button.classList.remove("active");
  const restore = settingsOpener?.getClientRects().length && settingsOpener !== document.body && !settingsOpener.disabled ? settingsOpener : button;
  settingsOpener = undefined;
  restore.focus({ preventScroll: true });
}
page.addEventListener("cancel", (event) => { event.preventDefault(); close(); });
async function openMagpieProviders() {
  if (magpieOpening) return;
  magpieOpening = true; magpieManagementMessage = '正在打开 Magpie 的提供商页…'; render();
  try {
    await invoke('desktop_action', { action: 'openMagpieProviders', payload: { gateway: magpieDraft.gateway.trim() } });
    magpieManagementMessage = '已请求打开 Magpie 的提供商页。保存后刷新并同步模型。';
  } catch (failure) {
    magpieManagementMessage = typeof failure === 'string' ? failure : '请从系统托盘打开 Magpie 的提供商页。';
  } finally { magpieOpening = false; render(); }
}
button.addEventListener("click", () => open());
page.addEventListener("click", (event) => {
  const license = event.target.closest("[data-license-folder]");
  if (license) {
    void invoke("desktop_action", { action: "openLicenses", payload: license.dataset.licenseFolder }).catch(() => {
      error = "未能打开许可文件夹。"; render();
    });
    return;
  }
  const update = event.target.closest('[data-update-action]');
  if (update) { void runUpdate(update.dataset.updateAction); return; }
  if (event.target.closest('[data-magpie-providers]')) { void openMagpieProviders(); return; }
  const archived = event.target.closest("[data-archive-restore]");
  if (archived) { void window.AgentStudioArchives.restore(archived.dataset.archiveRestore).catch(() => {}); return; }
  if (event.target.closest("[data-archive-refresh]")) { void window.AgentStudioArchives.refresh(); return; }
  if (event.target.closest("[data-desktop-exit]")) { void window.AgentStudioDesktop.exit().catch((failure) => { error = String(failure); render(); }); return; }
  if (event.target.closest("[data-output-reveal]")) { const root = window.AgentStudioDesktop?.preferences.outputRoot; if (root) void window.AgentStudioDesktop.reveal(root).catch((failure) => { error = String(failure); render(); }); return; }
  const summary=event.target.closest('#restore-review-details > summary');if(summary){restoreReviewOpen=!summary.parentElement.open;return;}
  const archiveSummary=event.target.closest('#backup-archive-details > summary');if(archiveSummary){backupDetailsOpen=!archiveSummary.parentElement.open;return;}
  const swap=event.target.closest('[data-activation]');if(swap){void runActivation(swap.dataset.activation);return;}
  const list=event.target.closest('[data-restore-list]'),input=event.target.closest('[data-restore-input]'),text=event.target.closest('[data-restore-text]');
  if(list){void reviewRestore({offset:Number(list.dataset.restoreList)});return;}
  if(input){void reviewRestore({...restoreSelection,inputIndex:Number(input.dataset.restoreInput),textOffset:0});return;}
  if(text){void reviewRestore({...restoreSelection,textOffset:Number(text.dataset.restoreText)});return;}
  const control = event.target.closest("[data-engine]");
  if (control) { if (control.dataset.engine === "close") close(); else if (control.dataset.engine === 'idleStop') void recycle(); else if (control.dataset.engine === 'start') void ensureReady().catch(() => {}); else void perform(control.dataset.engine); return; }
  const targetTab = event.target.closest("[data-settings-tab]")?.dataset.settingsTab;
  if (targetTab) { open(targetTab); return; }
  if (event.target.closest("[data-settings-refresh]")) { void loadSources(); return; }
  const preset = event.target.closest("[data-preset]")?.dataset.preset;
  if (preset) {
    if (working || connecting) return;
    if (agentDraft.preset !== preset) Object.assign(agentDraft, { preset, executable: '' });
    void perform('chatConnectAgent', { preset, ...(agentDraft.executable.trim() ? { executable: agentDraft.executable.trim() } : {}) }); return;
  }
  if (event.target.closest('[data-directory-refresh]')) { void loadDirectory(true); return; }
  const key = event.target.closest('[data-directory-agent]')?.dataset.directoryAgent;
  if (key) {
    const entry = directory.find((row) => `${row.cliType}:${row.id}` === key);
    if (entry?.supported && !working) void perform('chatAddAgent', { name: entry.name, cliType: entry.cliType, agentType: entry.id, env: {} }, key);
  }
});
page.addEventListener("submit", (event) => {
  event.preventDefault();
  if (event.target.id === 'update-settings-form') {
    if (updateState) void runUpdate('configure', {
      endpoint: updateState.endpoint,
      automatic: event.target.elements.automatic.checked,
    });
    return;
  }
  if (working || backupWork) return;
  if(event.target.id==='restore-decision-form'){void saveRestoreDecision(event.target);return;}
  const form = new FormData(event.target);
  if (event.target.id === 'profile-backup-form') {
    const password = String(form.get('password') || ''); event.target.elements.password.value = '';
    const action = event.submitter?.value || 'inspect';
    void maintainBackup(action === 'inspect-migration' ? 'inspect' : action, String(form.get('file') || '').trim(), password, action === 'inspect-migration'); return;
  }
  if (event.target.id === "engine-agent-form") {
    Object.assign(agentDraft, { preset: String(form.get("preset")), executable: String(form.get("executable") || "") });
    void perform("chatConnectAgent", { preset: agentDraft.preset, ...(agentDraft.executable.trim() ? { executable: agentDraft.executable.trim() } : {}) }); return;
  }
  if (event.target.id === "engine-magpie-form") { void perform("chatMagpie", { gateway: magpieDraft.gateway, agents: preview.filter((row) => row.configured && row.models.length).map((row) => row.agentType) }); return; }
  if (event.target.id === "output-root-form") {
    const value = String(form.get("outputRoot") || "").trim();
    if (!value) { error = "请填写产出根目录的完整路径"; render(); return; }
    void window.AgentStudioDesktop.set({ ...window.AgentStudioDesktop.preferences, outputRoot: value }).catch((failure) => { error = String(failure); render(); }); return;
  }
  if (event.target.id === "engine-extension-form") {
    for (const key of Object.keys(extensionDraft)) extensionDraft[key] = String(form.get(key) || "");
    try {
      const args = JSON.parse(extensionDraft.args || "[]"), env = JSON.parse(extensionDraft.env || "{}");
      if (!Array.isArray(args) || !args.every((arg) => typeof arg === "string") || !env || Array.isArray(env) || typeof env !== "object" || !Object.values(env).every((value) => typeof value === "string")) throw new Error("参数应为字符串数组，环境变量应为字符串对象");
      void perform("chatAddAgent", { cliType: "custom", agentType: "custom-acp", name: extensionDraft.name.trim(), customAcp: { command: extensionDraft.command.trim(), args }, env });
    } catch (failure) { page.querySelector("#agent-extension-error").textContent = String(failure); }
    return;
  }
  void perform("addProject", { path: String(form.get("path") || "").trim() });
});
page.addEventListener("input", (event) => {
  const field = event.target;
  if(field.form?.id==='restore-decision-form'&&field.name==='budget'){restoreDecisionDraft.budget=field.value;restoreDecisionRequest=undefined;}
  if (field.form?.id === 'profile-backup-form' && field.name === 'file') backupDraft.file = field.value;
  if (field.form?.id === 'profile-backup-form' && field.name.startsWith('migration-') && migrationPlan) migrationPlan.paths[Number(field.name.slice(10))] = field.value;
  if (field.id === 'agent-directory-search') { directoryQuery = field.value; page.querySelector('#agent-directory-list').innerHTML = directoryRows(); return; }
  if (field.form?.id === "engine-extension-form" && Object.hasOwn(extensionDraft, field.name)) extensionDraft[field.name] = field.value;
  if (field.form?.id === "engine-agent-form" && field.name === "executable") agentDraft.executable = field.value;
  if (field.form?.id === "engine-magpie-form" && field.name === "gateway") {
    magpieDraft.gateway = field.value; preview = []; field.form.querySelector('button').disabled = true;
  }
});
page.addEventListener('toggle',event=>{if(!event.target.isConnected)return;if(event.target.id==='restore-review-details')restoreReviewOpen=event.target.open;if(event.target.id==='backup-archive-details')backupDetailsOpen=event.target.open;},true);
page.addEventListener("change", (event) => {
  if (event.target.form?.id === 'update-settings-form' && event.target.name === 'automatic') {
    event.target.form.requestSubmit();
    return;
  }
  if(event.target.form?.id==='restore-decision-form'){const field=event.target;restoreDecisionRequest=undefined;if(field.name==='choice'){restoreDecisionDraft={choice:field.value,budgetMode:'',budget:'',acknowledge:false};render();}else if(field.name==='budgetMode'){restoreDecisionDraft.budgetMode=field.value;restoreDecisionDraft.budget='';render();}else if(field.name==='acknowledge')restoreDecisionDraft.acknowledge=field.checked;return;}
  if(event.target.id==='restore-session'){if(event.target.value)void reviewRestore({offset:restoreSessions?.offset||0,sessionId:event.target.value});else{restoreRecord=undefined;restoreSelection={};render();}return;}
  if(event.target.id==='restore-field'){void reviewRestore({...restoreSelection,field:event.target.value,textOffset:0});return;}
  if (event.target.id === "pref-background") { void window.AgentStudioDesktop.set({ ...window.AgentStudioDesktop.preferences, background: event.target.checked }).catch((failure) => { error = String(failure); render(); }); return; }
  if (event.target.form?.id === "engine-agent-form" && event.target.name === "preset") { agentDraft.preset = event.target.value; agentDraft.executable = ""; render(); }
});
async function ensureReady({ automatic = false } = {}) {
  if (!automatic) automaticPaused = false;
  if (backupAction === 'create' && status.state !== 'ready') await backupWork;
  if (recycling) await recycling;
  if (status.state === 'ready') return;
  if (!starting) starting = perform('start').then(() => {
    if (status.state !== 'ready') throw new Error(error || '暂时无法连接，请重试');
  }).finally(() => { starting = undefined; });
  return starting;
}
function recycle() {
  if (recycling) return recycling;
  if (working || connecting || backupWork || status.state !== 'ready') return Promise.resolve();
  recycling = perform('idleStop').finally(() => { recycling = undefined; render(); });
  return recycling;
}
async function checkIdle(force = false) {
  if (checkingVisibility || !force && status.state !== 'ready') return;
  checkingVisibility = true;
  try {
    const window = await invoke('desktop_action', { action: 'visibility', payload: { working: working || Boolean(backupWork), connecting, recycling: Boolean(recycling), hiddenForMs: hiddenSince === undefined ? null : Math.max(0, Math.floor(Date.now() - hiddenSince)) } });
    const visible = window.visible !== false;
    if (nativeVisible !== visible) {
      nativeVisible = visible;
      document.dispatchEvent(new Event('agent-studio:native-visibility'));
    }
    if (visible) { hiddenSince = lastIdleAttempt = undefined; return; }
    const now = Date.now();
    hiddenSince ??= now;
    if (now - hiddenSince >= 30000 && (lastIdleAttempt === undefined || now - lastIdleAttempt >= 10000) &&
        !working && !connecting && !backupWork && status.state === 'ready') {
      lastIdleAttempt = now;
      void recycle();
    }
  } catch { hiddenSince = lastIdleAttempt = undefined; }
  finally { checkingVisibility = false; }
}
document.addEventListener('visibilitychange', () => { void checkIdle(true); });
window.addEventListener('focus', () => { void checkIdle(true); });
window.AgentStudioRuntime = {
  get nativeVisible() { return nativeVisible; },
  get ready() { return status.state === "ready"; },
  get canDiscoverAgents() { return !automaticPaused && !working && !connecting && !backupWork && !activationWork && !recycling && status.state !== 'failed'; },
  ensureReady, start: ensureReady, stop: () => perform("stop"), recycle, checkIdle, open, close,
};
window.addEventListener('agent-studio:automatic-agents', ({ detail }) => {
  providers = detail.catalog;
  for (const { id, authRequired, error, models } of detail.checked) {
    const row = providers.find((agent) => agent.id === id);
    const preset = row?.agentType === 'qoder-cn' ? 'qoder' : row?.agentType;
    if (!row?.viaMagpie && preset && presets.some(([key]) => key === preset)) {
      connectionStates.set('preset:' + preset, authRequired ? '需要在原软件登录' : error ? '暂时无法同步' : models?.length ? '可用' : '可用 · 默认模型');
    }
  }
  if (!page.hidden && tab === 'agents') render();
});
render();

window.addEventListener("agent-studio:desktop-preferences", render);
updateLink.addEventListener('click', showUpdateSettings);
void window.__TAURI__.event?.listen?.('desktop:open-notice', ({ payload }) => {
  if (payload?.kind === 'update') showUpdateSettings();
}).catch(() => {});
void Promise.resolve(window.__TAURI__.event?.listen?.('zettra:update', ({ payload }) => {
  updateState = payload;
  updateError = '';
  renderUpdates();
})).catch(() => {}).then(() => runUpdate('status'));
window.addEventListener("zettra:archives", () => { if (!page.hidden && tab === "projects") render(); });
window.addEventListener("agent-studio:projects", ({ detail }) => { projects = detail; if (!page.hidden && tab === 'projects') render(); });
