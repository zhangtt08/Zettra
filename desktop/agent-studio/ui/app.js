import { installCommands } from "./commands-ui.js";
import { agentMentions, parseAssignedPrompt } from "./agent-mentions.js";
import { renderMarkdown, installMessageActions, renderPermissionDetails } from "./message-renderer.js";
import { installAttachments, messageWithFiles } from "./attachments-ui.js";
import { installPickerMenus } from "./picker-menus.js";
import { agentConnectionLabels, canSelectAgent, describeAgentConnections, displayAgentName } from "./agent-display.js";
import { runtimeRequest as bridge, runtimeMessage } from "./runtime-messages.js";
import {
  agentCapabilities, loadAgentSnapshot, loadSessionsSnapshot,
  preserveNewerCapabilities, saveAgentSnapshot, saveSessionsSnapshot,
} from "./workspace-snapshots.js";

const paths = {
  compose: '<path d="m15 3 6 6M13 5l6 6M5 14 16 3a2 2 0 0 1 3 3L8 17l-5 1z"/><path d="M12 4H5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h13a2 2 0 0 0 2-2v-7"/>',
  folder: '<path d="M3 7V5a2 2 0 0 1 2-2h4l2 3h8a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  cube: '<path d="m12 2 9 5v10l-9 5-9-5V7zM3 7l9 5 9-5M12 12v10M7 4.8l9 5"/>',
  x: '<path d="m6 6 12 12M18 6 6 18"/>',
  search: '<circle cx="10.5" cy="10.5" r="7"/><path d="m16 16 5 5"/>',
  bell: '<path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M9 21h6"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  "arrow-up": '<path d="M12 20V4M5 11l7-7 7 7"/>',
  "arrow-down": '<path d="M12 4v16m-7-7 7 7 7-7"/>',
  sparkles: '<path d="m12 2 2.8 6.8L22 10l-5.4 5.1L18 22l-6-3.7L6 22l1.4-6.9L2 10l7.2-1.2z"/>',
  shield: '<path d="m12 2 8 3v6c0 6-8 11-8 11S4 17 4 11V5zM8 12l3 3 5-6"/>',
  layers: '<path d="m12 2 10 5-10 5L2 7zM2 12l10 5 10-5M2 17l10 5 10-5"/>',
  document: '<path d="M14 2H5v20h14V7zM14 2v5h5M8 11h8M8 15h8M8 18h5"/>',
  settings: '<path d="m9 3-1 3-3 1-2 3 2 2-1 4 3 2 3-1 2 3 4-1 1-3 3-2-1-4 1-3-3-2-3 1-2-3z"/><circle cx="12" cy="12" r="3"/>',
  user: '<circle cx="12" cy="7" r="4"/><path d="M4 21v-3a6 6 0 0 1 6-5h4a6 6 0 0 1 6 5v3z"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="2.5"/>',
  panel: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/>',
  compass: '<circle cx="12" cy="12" r="9"/><path d="m16 8-2.5 5.5L8 16l2.5-5.5z"/>',
  users: '<circle cx="9" cy="7" r="3"/><path d="M2 21v-3a6 6 0 0 1 12 0v3M16 4a3 3 0 0 1 0 6M18 15a5 5 0 0 1 4 5"/>',
  refresh: '<path d="M20 7v5h-5M4 17v-5h5M6 6a8 8 0 0 1 13 3M18 18A8 8 0 0 1 5 15"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9 9a3 3 0 1 1 4 3c-1 .5-1 1-1 2M12 17h.01"/>',
  moon: '<path d="M20 14A9 9 0 0 1 10 3a9 9 0 1 0 10 11z"/>',
  chevron: '<path d="m7 10 5 5 5-5"/>',
  image: '<rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8" cy="8" r="1.5"/><path d="m3 17 5-5 4 4 4-6 5 7"/>',
  code: '<rect x="2" y="2" width="20" height="20" rx="5"/><path d="m8 8-4 4 4 4M16 8l4 4-4 4M14 6l-4 12"/>',
  paperclip: '<path d="M8 8v8a4 4 0 0 0 8 0V6a3 3 0 0 0-6 0v10a1 1 0 0 0 2 0V7M5 10v6a7 7 0 0 0 14 0V7"/>',
  sliders: '<path d="M3 6h5m4 0h9M3 12h11m4 0h3M3 18h3m4 0h11"/><circle cx="10" cy="6" r="2"/><circle cx="16" cy="12" r="2"/><circle cx="8" cy="18" r="2"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7h.01"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  chat: '<path d="M7 20 3 22v-6a7 7 0 0 1-1-4V9a6 6 0 0 1 6-6h8a6 6 0 0 1 6 6v3a6 6 0 0 1-6 6H8z"/>',
  terminal: '<path d="m4 17 6-6-6-6"/><path d="M12 19h8"/>',
  star: '<path d="m12 2.5 2.6 5.6 6.2.8-4.5 4.3 1.1 6.1L12 16.4l-5.4 2.9 1.1-6.1L3.2 8.9l6.2-.8z"/>',
  pin: '<path d="M12 17v5"/><path d="M8 4h8l-1 7 2.5 3h-11L9 11z"/>',
  edit: '<path d="M13 5h6v14H5v-6"/><path d="M5 15 15.5 4.5a1.6 1.6 0 0 1 3 3L8 18l-3.5 1z"/>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  archive: '<rect x="3" y="4" width="18" height="5" rx="1"/><path d="M5 9v9a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V9M10 13h4"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>',
  dots: '<circle cx="5" cy="12" r="1.5" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1.5" fill="currentColor" stroke="none"/>',
};
// DeepSeek harness encodes a route+model pair in the model id; show the readable model.
function displayModel(model) {
  if (model?.name) return model.name;
  const id = String(model?.id || "");
  if (id.startsWith("dsh-route:")) {
    try {
      const parts = JSON.parse(atob(id.slice("dsh-route:".length)));
      const modelId = Array.isArray(parts) ? parts[parts.length - 1] : "";
      if (typeof modelId === "string" && modelId) return modelId;
    } catch { /* fall through to the raw id */ }
  }
  return id;
}

const icon = (name) => `<svg viewBox="0 0 24 24" aria-hidden="true">${paths[name] || paths.sparkles}</svg>`;
const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (char) => { const value = (Math.random() * 16) | 0; return (char === "x" ? value : (value & 0x3) | 0x8).toString(16); }));
const escape = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]));
const $ = (selector) => document.querySelector(selector);
const hydrate = () => document.querySelectorAll("[data-icon]").forEach((el) => {
  el.insertAdjacentHTML("afterbegin", icon(el.dataset.icon));
  el.removeAttribute("data-icon");
});

const state = {
  latestGoal: null,
  pendingGoal: null,
  multiAgent: false,
  multiParticipants: [],
  multiModels: {},
  multiExecution: 'relay',
  engine: { state: "stopped", chatReady: false },
  agents: [],
  config: null,
  ...agentCapabilities(),
  selectedMode: "",
  modelPinned: false,
  agentPinned: false,
  capabilityIssue: "",
  probing: false,
  probeGeneration: 0,
  settings: {},
  projects: [],
  sessions: [],
  active: null,
  sessionStatus: undefined,
  turns: [],
  historyCursor: null,
  historyCount: 0,
  loadingHistory: false,
  viewGeneration: 0,
  running: false,
  turnId: null,
  permissionBusy: false,
  error: "",
  poll: null,
  pendingSend: null,
  pendingHandoff: null,
  pendingForks: [],
  pendingWorkspaceMove: null,
  workspaceMoved: false,
};
const capabilityProbes = new Map();
const capabilityAttempts = new Map();
const capabilityRefreshInterval = 60_000;
let automaticAgentDiscovery, automaticAgentWork, automaticAgentTimer, lastAutomaticScan = 0;
let initialCatalogPending = true;
let nativeWindowWasHidden = false;
let automaticallyDetected = new Set();
const participantProbeAttempts = new Set();
const renderedTurns = new Map();
let workspaceGeneration = 0;
let engineGeneration = 0;
let workspaceLoading = Promise.resolve();
let sessionsGeneration = 0;
let sessionsRenderKey;
const collapsedSessionGroups = new Set();
let activePollTick;
const readingVisible = () => !document.hidden && window.AgentStudioRuntime?.nativeVisible !== false &&
  !document.documentElement.matches('.settings-open, .collaboration-open');
let wasReadingVisible = readingVisible();
let preparingSend = false;
let receiptRecovery = null;

function includesSentTurn(turns, turnId) {
  return turns?.some((turn) => turn.role === "user" && turn.id === turnId ||
    turn.role === "assistant" && turn.userTurnId === turnId);
}

async function checkSendReceipt(recovery) {
  if (!recovery || recovery.busy || state.active?.id !== recovery.payload.sessionId) return;
  const generation = state.viewGeneration;
  const current = () => generation === state.viewGeneration && receiptRecovery === recovery && state.pendingSend === recovery.payload;
  recovery.busy = true;
  renderConversation();
  let read;
  try { read = await bridge("chatRead", { sessionId: recovery.payload.sessionId }); }
  catch { /* Keep the original send available for explicit reconciliation. */ }
  finally { recovery.busy = false; }
  if (!current()) return;
  const { sessionId, turnId } = recovery.payload;
  if (includesSentTurn(read?.turns, turnId) || includesSentTurn(state.turns, turnId)) {
    if (recovery.restored && $("#prompt").value === recovery.draft && !attachments.busy &&
        JSON.stringify(attachments.rows) === JSON.stringify(recovery.files)) {
      $("#prompt").value = "";
      attachments.clear();
      updatePromptCount();
    }
    receiptRecovery = null;
    state.pendingSend = null;
    newTaskContext = "";
    state.error = "";
    state.running = true;
    renderConversation();
    startPolling(sessionId, turnId, includesSentTurn(read?.turns, turnId) ? read : undefined, true);
    void refreshSessions();
  } else renderConversation();
}
let pendingAssignment;
const attachments = installAttachments({ toast });
installPickerMenus();

function toast(message) {
  const node = $("#toast");
  node.textContent = message;
  node.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { node.hidden = true; }, 3600);
}

function setError(message) {
  state.error = message;
  renderEngine();
  renderConversation();
}


function renderEngine() {
  const hint = $("#home-hint");
  const message = state.engine.state === "ready" ? state.error : "";
  if (hint.textContent !== message) hint.textContent = message;
  hint.hidden = !message;
  document.documentElement.dataset.runtimeState = state.engine.state;
  const home = $("#home-view");
  home.querySelector(".engine-callout")?.remove();
  if (state.engine.state === 'failed') {
    const callout = document.createElement("div");
    callout.className = "engine-callout";
    callout.innerHTML = `<p>${escape(state.engine.error || "暂时无法连接，请重新尝试。")}</p><button type="button" id="start-engine">重新连接</button>`;
    home.append(callout);
    callout.querySelector("#start-engine").addEventListener("click", () => void window.AgentStudioRuntime?.start());
  }
}

function renderProjects() {
  const picker = $("#project-picker");
  const selected = state.selectedProject || "";
  const missing = selected && !state.projects.some((project) => project.id === selected);
  const options = '<option value="">默认工作区</option>' +
    state.projects.map((project) => `<option value="${escape(project.id)}">${escape(project.name)}</option>`).join("") +
    (missing ? `<option value="${escape(selected)}" disabled>原工作区</option>` : '');
  if (picker.studioOptions !== options) { picker.innerHTML = options; picker.studioOptions = options; }
  picker.value = selected;
  picker.disabled = Boolean(state.active?.id);
  picker.parentElement.querySelector(".picker-trigger").title =
    picker.disabled ? `本对话工作区 · ${picker.selectedOptions[0]?.textContent || "默认工作区"}` : "选择任务工作区";
  picker.dispatchEvent(new Event("zettra:picker-sync"));
}

function renderPermissions() {
  const picker = $("#home-mode-picker");
  picker.disabled = !state.modes.length;
  picker.parentElement.querySelector(".picker-trigger").title = picker.disabled ? "使用当前 Agent 的默认权限" : "选择下一条消息的权限";
  const options = `<option value="">默认权限</option>` + state.modes.map((mode) => `<option value="${escape(mode.id)}">${escape(mode.name || mode.id)}</option>`).join("");
  if (picker.studioOptions !== options) { picker.innerHTML = options; picker.studioOptions = options; }
  picker.value = state.selectedMode || "";
  picker.dispatchEvent(new Event("zettra:picker-sync"));
}

function renderAgents() {
  const picker = $("#agent-picker");
  const visible = state.agents.filter((agent) => !agent.viaMagpie || canSelectAgent(agent) || (state.active && agent.id === state.config?.id));
  if (state.active && state.config && !state.config.supported && !visible.some((agent) => agent.id === state.config.id)) visible.push(state.config);
  const options = describeAgentConnections(visible).map(({ name, entries }) => {
    const rows = entries.map(({ agent, label, connection }) => {
      const selectable = canSelectAgent(agent);
      const status = selectable ? "" : agent.authRequired ? "（需登录）" : agent.supported ? "（无可用模型）" : "（未连接）";
      return `<option value="${escape(agent.id)}" data-connection="${escape(connection + status)}"${selectable ? "" : " disabled"}>${escape(label + status)}</option>`;
    }).join("");
    return entries.length > 1
      ? `<optgroup label="${escape(name)}" data-connections>${rows}</optgroup>`
      : rows;
  }).join("") || `<option value="">${initialCatalogPending ? "选择 Agent" : "暂无可用 Agent"}</option>`;
  if (picker.studioOptions !== options) { picker.innerHTML = options; picker.studioOptions = options; }
  if (state.config) picker.value = state.config.id;
  picker.disabled = !visible.length && state.engine.state !== 'stopped';
  picker.dispatchEvent(new Event("zettra:picker-sync"));
  renderAgentConnection();
}

function renderAgentConnection() {
  const needsConnection = !state.active && state.engine.state === "ready" && !initialCatalogPending && !state.agents.some(canSelectAgent);
  const authRequired = state.config?.authRequired === true;
  $("#composer-connect-message").textContent = authRequired ? "请先在原软件登录当前 Agent。" : "暂无可用 Agent";
  $("#home-connect").textContent = authRequired ? "Agent 设置" : "连接 Agent";
  $("#composer-connect").hidden = !authRequired && !needsConnection;
}

function effortOption() {
  return state.controls.options.find((option) => option.category === "thought_level" || option.id === "reasoning_effort");
}

function effortChoices() {
  const model = state.selectedModel;
  const declared = state.controls.declared?.[model]?.effortValues;
  if (Array.isArray(declared)) return declared.map(String);
  const ladder = state.controls.reasoningEfforts?.[model];
  if (Array.isArray(ladder)) return ladder.map(String);
  const currentModel = state.controls.options.find((option) => option.category === "model")?.currentValue;
  if (model && (currentModel ? model !== currentModel : Object.keys(state.controls.reasoningEfforts || {}).length > 0)) return [];
  const option = effortOption();
  return option ? option.options.map((value) => String(value.value)) : [];
}

function renderThinkingControls() {
  const host = $("#thinking-controls");
  const choices = effortChoices();
  const option = effortOption();
  const parts = [];
  state.settings = Object.fromEntries(Object.entries(state.settings).filter(([id, value]) => {
    if (id === (option?.id || "reasoning_effort")) return choices.includes(value);
    const control = state.controls.options.find((entry) => entry.id === id);
    return control?.type === "boolean" ? typeof value === "boolean" : control?.options.some((entry) => entry.value === value);
  }));
  if (choices.length > 0) {
    const id = option?.id || "reasoning_effort";
    const current = choices.includes(state.settings[id]) ? state.settings[id] : "";
    parts.push(`<select id="effort-select" aria-label="推理等级"><option value="">Agent 默认</option>${choices.map((value) => `<option value="${escape(value)}"${value === current ? " selected" : ""}>${escape(value)}</option>`).join("")}</select>`);
  }
  for (const control of state.controls.options) {
    if (control === option || control.category === "model") continue;
    if (control.category === "mode" && control.type === "select" && state.modes.length) continue;
    const value = state.settings[control.id] ?? control.currentValue;
    if (control.type === "boolean") {
      parts.push(`<label class="thinking-field"><input type="checkbox" data-setting="${escape(control.id)}"${value === true ? " checked" : ""}> ${escape(control.name || control.id)}</label>`);
    } else if (control.type === "select" && control.options.length) {
      parts.push(`<label class="thinking-field">${escape(control.name || control.id)}<select data-setting="${escape(control.id)}"><option value="">Agent 默认</option>${control.options.map((entry) => `<option value="${escape(entry.value)}"${state.settings[control.id] === entry.value ? " selected" : ""}>${escape(entry.name || entry.value)}</option>`).join("")}</select></label>`);
    }
  }
  const fields = parts.join("");
  if (host.studioOptions !== fields) { host.innerHTML = fields; host.studioOptions = fields; }
  renderPermissions();
}

function renderModels() {
  const picker = $("#model-picker");
  const models = state.models;
  const currentModel = state.controls.options?.find((control) => control.category === 'model')?.currentValue;
  const declaredDefault = models.find((model) => model.id === currentModel)?.id;
  const followsAgentDefault = models.length && !declaredDefault && !state.config?.viaMagpie;
  if (!state.modelPinned || !models.some((model) => model.id === state.selectedModel)) {
    state.modelPinned = false;
    state.selectedModel = declaredDefault || (followsAgentDefault ? "" : models[0]?.id || "");
  }
  // Menu structure mirroring the real harness catalog. The engine exposes routed
  // models as plain "<route>/<model>" ids (auto = the account's default routing
  // group); older installs may still carry "dsh-route:" encoded ids. Models
  // without a route prefix (plus the official account route) group under
  // "DeepSeek 账号" / 官方模型; every routed model shows under one "Magpie"
  // header with a per-entry "· <Route>" suffix, matching the upstream menu.
  const decodeRoute = (model) => {
    const id = String(model?.id || "");
    if (id.startsWith("dsh-route:")) {
      try {
        const parts = JSON.parse(atob(id.slice("dsh-route:".length)));
        if (Array.isArray(parts) && parts.length >= 2) return { provider: String(parts[0]), modelId: String(parts[1]) };
      } catch { /* fall through to the plain-id shape */ }
      return { provider: "", modelId: id };
    }
    const slash = state.config?.agentType === "deepseek" ? id.indexOf("/") : -1;
    return slash > 0 ? { provider: id.slice(0, slash), modelId: id.slice(slash + 1) } : { provider: "", modelId: id };
  };
  const isRouted = (model) => {
    const provider = decodeRoute(model).provider;
    return Boolean(provider) && provider !== "deepseek-official";
  };
  const stripRouteSuffix = (name) => {
    // Names arrive as "Model (provider)" or "Model · Route (provider)" — strip
    // the trailing parenthetical so the entry label stays readable like the upstream menu.
    return name.replace(/\s*\([^)]*\)\s*$/, "").replace(/\s*·\s*$/, "");
  };
  const routeLabel = (provider) => {
    const route = String(provider || "").toLowerCase();
    if (!route || route === "deepseek-official") return "";
    if (route === "auto") return "routing group";
    // Match the route names as the upstream menu spells them.
    const spelled = { "trae-cn": "Trae CN", "codearts": "CodeArts", "modelscope": "ModelScope", "minimax-code": "MiniMax Code", "workbuddy": "WorkBuddy" };
    if (spelled[route]) return spelled[route];
    return route.split("-").map((word) => word ? word.charAt(0).toUpperCase() + word.slice(1) : "").join(" ");
  };
  const entryLabel = (model) => {
    const route = decodeRoute(model).provider;
    if (!route) return displayModel(model);
    const base = stripRouteSuffix(displayModel(model));
    const suffix = routeLabel(route);
    return suffix ? `${base} · ${suffix}` : base;
  };
  const official = models.filter((model) => !isRouted(model));
  const magpied = models.filter((model) => isRouted(model));
  const renderOptions = (rows) => rows.map((model) => `<option value="${escape(model.id)}">${escape(entryLabel(model))}</option>`).join("");
  const renderGroup = (label, rows) => rows.length ? `<optgroup label="${escape(label)}">${renderOptions(rows)}</optgroup>` : "";
  const magpieBlock = renderGroup("Magpie", magpied);
  const officialBlock = state.config?.agentType === "deepseek" ? renderGroup("DeepSeek 账号", official) : renderOptions(official);
  const pending = state.probing || (initialCatalogPending && !capabilityAttempts.has(state.config?.id) && state.config?.supported !== false
    && automaticAgentDiscovery !== false && ["stopped", "starting", "ready"].includes(state.engine.state));
  const emptyGateway = Boolean(state.config?.viaMagpie && !models.length);
  const options = models.length
    ? `${followsAgentDefault ? '<option value="">Agent 默认</option>' : ""}${officialBlock}${magpieBlock}`
    : `<option value="">${pending ? "正在读取模型…" : state.config?.authRequired ? "需登录" : emptyGateway ? "暂无可用模型" : "默认模型"}</option>`;
  if (picker.studioOptions !== options) { picker.innerHTML = options; picker.studioOptions = options; }
  picker.disabled = state.probing && !models.length;
  $("#refresh-models").disabled = state.probing || !state.config?.supported;
  const modelStatus = $("#model-status");
  modelStatus.dataset.pickerStatus = pending ? "正在同步模型…" : state.capabilityIssue || (emptyGateway ? "该 Magpie 连接暂无可用模型" : "");
  modelStatus.textContent = modelStatus.dataset.pickerStatus || (models.length ? `${models.length} 个模型` : "使用 Agent 默认模型");
  picker.value = state.selectedModel;
  picker.dispatchEvent(new Event("zettra:picker-sync"));
  // After the selection settles: the ladder depends on which model is chosen.
  renderThinkingControls();
  renderEngine();
}

function renderSessions() {
  const query = $("#recent-search").value.toLowerCase().trim();
  const legacyArchived = window.AgentStudioArchives?.legacyIds() || new Set();
  const store = window.AgentStudioSessionState;
  const favorites = store?.favorites() || [], pins = store?.pins() || [], deleted = store?.deleted() || [];
  const key = JSON.stringify([state.sessions.map((session) => [session.id, session.title, session.createdAt, session.status?.type, store?.renameOf(session.id) || ""]), query, state.active?.id, state.engine.state === 'ready', favorites, pins, deleted, [...legacyArchived]]);
  if (key === sessionsRenderKey) return;
  sessionsRenderKey = key;
  const list = $('#recent-list'), focused = list.contains(document.activeElement) ? document.activeElement : null;
  const focusType = focused?.dataset.session ? 'session' : focused?.dataset.rowMore ? 'rowMore' : 'historyGroup';
  const focusKey = focused?.dataset[focusType];
  const hidden = new Set([...deleted, ...legacyArchived]);
  const favorite = new Set(favorites), pinned = new Set(pins);
  const displayName = (session) => store?.renameOf(session.id) || session.title || "Agent 对话";
  const sessions = state.sessions.filter((session) => !hidden.has(session.id) && (!query || String(displayName(session)).toLowerCase().includes(query)))
    .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
  $("#recent-count").textContent = `${sessions.length} 个会话`;
  const groups = [
    { id: "pinned", label: "置顶", items: [] },
    { id: "favorites", label: "收藏", items: [] },
    { id: "recent", label: "", items: [] },
  ];
  for (const session of sessions) {
    const group = pinned.has(session.id) ? groups[0] : favorite.has(session.id) ? groups[1] : groups[2];
    group.items.push(session);
  }
  list.innerHTML = sessions.length
    ? groups.filter(({ items }) => items.length).map(({ id: groupId, label, items }) => {
      const expanded = !label || Boolean(query) || !collapsedSessionGroups.has(groupId);
      const heading = label ? `<button class="history-heading" data-history-group="${groupId}" type="button" aria-controls="history-${groupId}" aria-expanded="${expanded}">${label}${icon("chevron")}</button>` : "";
      return `<section class="history-group" aria-label="${label || '最近对话'}">${heading}<div id="history-${groupId}" ${expanded ? '' : 'hidden'}>${items.map((session) => {
        const active = state.active?.id === session.id;
        const name = escape(displayName(session));
        const id = escape(session.id);
        const needsApproval = session.status?.type === "requestPermission";
        const running = ["running", "initializing"].includes(session.status?.type);
        const status = needsApproval ? "等待确认" : running ? "执行中" : "";
        const when = relativeTime(session.createdAt);
        const tail = status ? `<span class="history-signal" data-attention="${needsApproval}" title="${status}"><span class="sr-only">${status}</span></span>`
          : `<span class="task-when">${escape(when)}</span>`;
        return `<div class="history-row"><button type="button" class="recent-card${active ? " active" : ""}" data-session="${id}" title="${name}"${active ? ' aria-current="true"' : ''}><span class="task-title">${name}</span>${tail}</button><button type="button" class="archive-btn" data-row-more="${id}" aria-label="${name}的操作" aria-haspopup="menu" title="会话操作">${icon("dots")}</button></div>`;
      }).join("")}</div></section>`;
    }).join("")
    : `<p class="result-empty">${query ? '没有匹配的对话。' : state.engine.state === 'starting' ? '正在读取对话…' : '暂无对话。'}</p>`;
  if (focusKey) [...list.querySelectorAll('button')].find((button) => button.dataset[focusType] === focusKey)?.focus({ preventScroll: true });
}

const sessionStatusText = { sending: "正在提交", running: "执行中", requestPermission: "等待确认", initializing: "初始化中", failed: "执行失败", handoff: "交接待继续" };

function relativeTime(value) {
  const time = Date.parse(value || "");
  if (!Number.isFinite(time)) return "";
  const minutes = Math.max(0, Math.round((Date.now() - time) / 60000));
  if (minutes < 1) return "刚刚";
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  return `${Math.round(hours / 24)} 天前`;
}

const conversationSearch = $("#conversation-search");
const conversationSearchBox = $("#conversation-search-box");
const conversationMore = $("#conversation-more");
const conversationSearchNext = $("#conversation-search-next");
let matchedTurn, searchSession;

function updateConversationSearch(step = 0, jump = false) {
  const query = conversationSearch.value.trim().toLocaleLowerCase();
  const messages = $("#messages");
  messages.querySelector(".search-match")?.classList.remove("search-match");
  const matches = query ? [...messages.querySelectorAll("[data-search-turn]")].filter((message) =>
    message.querySelector(".markdown")?.textContent.toLocaleLowerCase().includes(query)) : [];
  const previous = matches.findIndex((message) => message.dataset.searchTurn === matchedTurn);
  const index = previous < 0 ? 0 : (previous + step + matches.length) % matches.length;
  const match = matches[index];
  matchedTurn = match?.dataset.searchTurn;
  match?.classList.add("search-match");
  if (jump && match) match.scrollIntoView({ block: "center", inline: "nearest" });
  conversationSearchNext.disabled = !matches.length;
  const status = $("#conversation-search-status");
  const label = matches.length ? `${index + 1} / ${matches.length}` : query ? "无匹配" : "";
  if (status.textContent !== label) status.textContent = label;
}

function setConversationSearch(open, { restoreFocus = false } = {}) {
  conversationSearchBox.hidden = !open;
  syncLatestMessageButton();
  if (open) { conversationSearch.focus(); return; }
  conversationSearch.value = "";
  updateConversationSearch();
  if (restoreFocus) conversationMore.focus();
}
$("#conversation-search-close").addEventListener("click", () => setConversationSearch(false, { restoreFocus: true }));
conversationSearch.addEventListener("input", () => { matchedTurn = undefined; updateConversationSearch(0, true); });
conversationSearchNext.addEventListener("click", () => updateConversationSearch(1, true));
conversationSearchBox.addEventListener("keydown", (event) => {
  if (event.isComposing || event.keyCode === 229) return;
  if (event.key === "Escape") { event.preventDefault(); setConversationSearch(false, { restoreFocus: true }); }
  if (event.key === "Enter" && event.target === conversationSearch) { event.preventDefault(); updateConversationSearch(event.shiftKey ? -1 : 1, true); }
});

const taskContextDialog = $("#task-context-dialog");
const taskContextForm = $("#task-context-form");
const taskContextText = $("#task-context-text");
const taskContextSave = $("#task-context-save");
const taskContextPreview = $("#task-context-preview");
let taskContextDraft;
let newTaskContext = "", relayTaskContext = "";
function closeTaskContext() {
  taskContextDraft = undefined;
  taskContextDialog.close();
}
taskContextDialog.addEventListener("cancel", closeTaskContext);
$("#task-context-close").addEventListener("click", closeTaskContext);
async function openTaskContext() {
  if (taskContextDialog.open) return;
  const relay = state.multiAgent;
  const draft = { relay, sessionId: relay ? undefined : state.active?.id, revision: 0, locked: false, busy: true };
  taskContextDraft = draft;
  taskContextText.value = relay ? relayTaskContext : draft.sessionId ? "" : newTaskContext;
  taskContextText.disabled = taskContextSave.disabled = Boolean(draft.sessionId);
  taskContextSave.hidden = false;
  setHandoffNotice($("#task-context-error"), "");
  $("#task-context-scope").textContent = relay ? "协作启动后，每位接力 Agent 都会收到这份约定。" : "换 Agent 后也会带上这些约定。";
  taskContextPreview.open = false;
  taskContextPreview.hidden = true;
  $("#task-context-excerpts").replaceChildren();
  taskContextDialog.showModal();
  if (!draft.sessionId) {
    draft.busy = false;
    taskContextText.focus();
    return;
  }
  try {
    await window.AgentStudioRuntime.ensureReady();
    const note = await bridge("taskContext", { action: "read", sessionId: draft.sessionId });
    if (taskContextDraft !== draft) return;
    draft.revision = note.revision;
    draft.locked = note.locked;
    taskContextText.value = note.text;
    taskContextText.disabled = taskContextSave.disabled = taskContextSave.hidden = draft.locked;
    if (draft.locked) $("#task-context-scope").textContent = "这场协作启动时已固定约定。";
    taskContextPreview.hidden = draft.locked || state.running || !state.config?.supported || state.config.id === state.active?.configId;
  } catch (error) {
    if (taskContextDraft === draft) setHandoffNotice($("#task-context-error"), String(error));
  } finally {
    draft.busy = false;
  }
}
taskContextForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const draft = taskContextDraft;
  if (!draft || draft.busy || draft.locked || taskContextSave.disabled) return;
  const text = taskContextText.value.trim();
  if (!draft.sessionId) {
    if (draft.relay) relayTaskContext = text;
    else newTaskContext = text;
    closeTaskContext();
    return;
  }
  draft.busy = true;
  taskContextText.disabled = taskContextSave.disabled = true;
  try {
    await bridge("taskContext", { action: "save", sessionId: draft.sessionId, expectedRevision: draft.revision, text });
    if (taskContextDraft === draft) closeTaskContext();
  } catch (error) {
    if (taskContextDraft !== draft) return;
    setHandoffNotice($("#task-context-error"), String(error));
    taskContextText.disabled = taskContextSave.disabled = false;
  } finally {
    draft.busy = false;
  }
});
taskContextPreview.addEventListener("toggle", async () => {
  const draft = taskContextDraft;
  if (!taskContextPreview.open || taskContextPreview.hidden || !draft?.sessionId || draft.previewed) return;
  draft.previewed = true;
  const output = $("#task-context-excerpts");
  output.textContent = "正在读取相关历史…";
  try {
    const result = await bridge("chatContextPreview", {
      sessionId: draft.sessionId, configId: state.config.id, text: $("#prompt").value.trim(),
    });
    if (taskContextDraft !== draft) return;
    const caption = document.createElement("p");
    caption.textContent = "根据当前草稿选取。修改消息后，发送时会重新选取。";
    const excerpts = result.excerpts.map(({ source, excerpt }) => {
      const detail = document.createElement("p");
      detail.textContent = (source?.role === "user" ? "用户 · " : source?.role === "assistant" ? "Agent · " : "") + excerpt;
      return detail;
    });
    if (!excerpts.length) caption.textContent = "没有可交接的历史摘录。";
    output.replaceChildren(caption, ...excerpts);
  } catch (error) {
    if (taskContextDraft === draft) output.textContent = String(error);
    draft.previewed = false;
  }
});

const handoffDialog = $("#handoff-dialog");
const workspaceMoveDialog = $("#workspace-move-dialog");
const workspaceMoveForm = $("#workspace-move-form");
const workspaceMovePicker = workspaceMoveForm.elements.projectId;
let workspaceMoveDraft;
const workspaceName = (projectId, projects = state.projects) => projectId
  ? projects.find((row) => row.id === projectId)?.name || "原工作区"
  : "默认工作区";

function renderWorkspaceMove(draft) {
  const pending = draft.pending;
  $("#workspace-move-source").textContent = draft.sourceReady ? "当前工作区 · " + workspaceName(draft.source, draft.projects) : "正在核对原工作区…";
  workspaceMovePicker.disabled = draft.busy || !draft.sourceReady || Boolean(pending);
  $("#workspace-move-submit").disabled = draft.busy || !draft.sourceReady || (!pending && workspaceMovePicker.selectedIndex < 0);
  $("#workspace-move-submit").textContent = pending ? "继续移动" : "确认移动";
  $("#workspace-move-discard").hidden = !pending;
  $("#workspace-move-discard").disabled = draft.busy;
  $("#workspace-move-close").disabled = draft.busy;
}
function setWorkspaceMoveSource(draft, meta) {
  draft.source = meta.projectId ?? null;
  draft.expectedSegmentId = meta.activeSegmentId || meta.id;
  draft.pending = meta.pendingWorkspaceMove;
  draft.sourceReady = Boolean(draft.expectedSegmentId);
  const options = [{ id: null, name: "默认工作区" }, ...draft.projects];
  workspaceMovePicker.replaceChildren(...(draft.pending
    ? [new Option(workspaceName(draft.pending.projectId, draft.projects), draft.pending.projectId ?? "")]
    : options.filter((row) => row.id !== draft.source).map((row) => new Option(row.name, row.id ?? ""))));
  if (!draft.pending) workspaceMovePicker.selectedIndex = -1;
}
async function openWorkspaceMove(sessionId) {
  if (workspaceMoveDialog.open) return;
  const draft = { sessionId, targetSessionId: crypto.randomUUID(), busy: true };
  workspaceMoveDraft = draft;
  workspaceMovePicker.replaceChildren();
  setHandoffNotice($("#workspace-move-error"), "");
  renderWorkspaceMove(draft);
  workspaceMoveDialog.showModal();
  try {
    await window.AgentStudioRuntime.ensureReady();
    const [page, projects] = await Promise.all([bridge("chatRead", { sessionId }), bridge("projects")]);
    if (workspaceMoveDraft !== draft || !workspaceMoveDialog.open) return;
    draft.projects = projects;
    state.projects = projects;
    renderProjects();
    setWorkspaceMoveSource(draft, page.meta);
  } catch (error) {
    if (workspaceMoveDraft === draft && workspaceMoveDialog.open) setHandoffNotice($("#workspace-move-error"), String(error));
  } finally {
    draft.busy = false;
    if (workspaceMoveDraft === draft && workspaceMoveDialog.open) renderWorkspaceMove(draft);
  }
}
workspaceMovePicker.addEventListener("change", () => renderWorkspaceMove(workspaceMoveDraft));
$("#workspace-move-close").addEventListener("click", () => workspaceMoveDialog.close());
workspaceMoveDialog.addEventListener("cancel", (event) => { if (workspaceMoveDraft?.busy) event.preventDefault(); });
workspaceMoveForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const draft = workspaceMoveDraft;
  const discard = event.submitter?.id === "workspace-move-discard";
  if (!draft?.sourceReady || draft.busy || (!draft.pending && (discard || workspaceMovePicker.selectedIndex < 0))) return;
  const generation = state.viewGeneration;
  const projectId = draft.pending ? draft.pending.projectId : workspaceMovePicker.value || null;
  const targetSessionId = draft.pending?.targetSessionId || draft.targetSessionId;
  draft.busy = true;
  setHandoffNotice($("#workspace-move-error"), "");
  renderWorkspaceMove(draft);
  try {
    const receipt = await bridge("chatMove", { sessionId: draft.sessionId, expectedSegmentId: draft.expectedSegmentId,
      projectId, targetSessionId, ...(discard ? { discard: true } : {}) });
    if (receipt?.sessionId !== draft.sessionId || (discard ? !receipt.discarded : receipt.projectId !== projectId)) {
      throw new Error("移动回执暂不可核对，请刷新后重试");
    }
    if (workspaceMoveDraft === draft && workspaceMoveDialog.open) workspaceMoveDialog.close();
    await refreshSessions();
    if (state.viewGeneration === generation && state.active?.id === draft.sessionId) await openSession(draft.sessionId, { keepAttachments: true });
    toast(discard ? "已放弃工作区移动" : "对话已移到 " + workspaceName(projectId, draft.projects));
  } catch (error) {
    if (workspaceMoveDraft === draft && workspaceMoveDialog.open) {
      setHandoffNotice($("#workspace-move-error"), String(error));
      const page = await bridge("chatRead", { sessionId: draft.sessionId }).catch(() => null);
      if (page?.meta?.pendingWorkspaceMove && workspaceMoveDraft === draft && workspaceMoveDialog.open) setWorkspaceMoveSource(draft, page.meta);
    }
  } finally {
    draft.busy = false;
    if (workspaceMoveDraft === draft && workspaceMoveDialog.open) renderWorkspaceMove(draft);
  }
});
const handoffForm = $("#handoff-form");
const handoffFields = $("#handoff-fields");
const handoffSubmit = $("#handoff-submit");
const handoffStatus = $("#handoff-status");
const handoffError = $("#handoff-error");
let handoffDraft;
const handoffCurrent = (draft) => handoffDialog.open && handoffDraft === draft &&
  state.active?.id === draft.sessionId && state.viewGeneration === draft.generation;
function setHandoffNotice(node, text) {
  node.textContent = text;
  node.hidden = !text;
}
function renderHandoffControls(draft) {
  const pending = draft.pending;
  handoffFields.disabled = draft.busy || Boolean(pending) || !draft.lastTurnId;
  handoffSubmit.disabled = draft.busy || (!pending && (!draft.lastTurnId || !handoffForm.elements.configId.value));
  handoffSubmit.textContent = pending ? "继续交接" : "确认交接";
  $("#handoff-discard").hidden = !pending;
  $("#handoff-discard").disabled = draft.busy;
  $("#handoff-close").disabled = draft.busy;
}
function showPendingHandoff(draft, pending) {
  draft.pending = pending;
  state.pendingHandoff = pending;
  renderConversationStatus();
  const labels = agentConnectionLabels(state.agents);
  handoffForm.elements.configId.replaceChildren(new Option(labels.get(pending.configId) || pending.configId, pending.configId));
  handoffForm.elements.model.replaceChildren(new Option(pending.model || "Agent 默认模型", pending.model || ""));
  handoffForm.elements.context.value = pending.context;
  setHandoffNotice(handoffStatus, "交接摘要已保存，继续时会核对原输入并沿用原标识。");
  renderHandoffControls(draft);
}
async function loadHandoffModels(draft) {
  const agent = state.agents.find((row) => row.id === handoffForm.elements.configId.value);
  const picker = handoffForm.elements.model;
  const showModels = (models, selected) => {
    picker.replaceChildren(new Option(agent?.viaMagpie ? "请选择模型" : "Agent 默认模型", ""),
      ...models.map((model) => new Option(displayModel(model), model.id)));
    picker.required = Boolean(agent?.viaMagpie);
    if (models.some((model) => model.id === selected)) picker.value = selected;
  };
  const available = agent && agent.id === state.config?.id ? state.models : agent?.models || [];
  showModels(available, agent?.id === state.config?.id ? state.selectedModel : "");
  setHandoffNotice(handoffStatus, "");
  if (!agent || !capabilitiesDue(agent)) return;
  const probe = Symbol();
  draft.probe = probe;
  setHandoffNotice(handoffStatus, "正在读取模型…");
  try {
    const result = await probeAgentCapabilities(agent.id, { force: Boolean(agent.fetchedAt) });
    if (!handoffCurrent(draft) || draft.probe !== probe || draft.pending ||
        handoffForm.elements.configId.value !== agent.id) return;
    if (!result.error && !result.authRequired) showModels(result.models || [], picker.value);
    setHandoffNotice(handoffStatus, result.error || (result.authRequired ? "请先连接并授权目标 Agent。" : ""));
  } catch {
    if (handoffCurrent(draft) && draft.probe === probe && !draft.pending && handoffForm.elements.configId.value === agent.id) {
      setHandoffNotice(handoffStatus, "暂时无法读取模型，请重新选择 Agent。");
    }
  }
}
async function openHandoff() {
  if (!state.active || handoffDialog.open || (state.running && !state.pendingHandoff)) return;
  const draft = { sessionId: state.active.id, generation: state.viewGeneration, busy: true };
  handoffDraft = draft;
  handoffForm.reset();
  setHandoffNotice(handoffError, "");
  setHandoffNotice(handoffStatus, "正在核对对话…");
  renderHandoffControls(draft);
  handoffDialog.showModal();
  try {
    await window.AgentStudioRuntime.ensureReady();
    const page = await bridge("chatRead", { sessionId: draft.sessionId, contextPreview: true });
    if (!handoffCurrent(draft)) return;
    if (page.meta.pendingHandoff) { showPendingHandoff(draft, page.meta.pendingHandoff); return; }
    state.pendingHandoff = null;
    renderConversationStatus();
    if (page.meta.status?.type !== "idle" || page.meta.latestGoal?.status === "active") throw new Error("请先等待当前回合结束或暂停持续目标。");
    draft.lastTurnId = page.turns.at(-1)?.id;
    if (!draft.lastTurnId) throw new Error("完成当前 Agent 的一个回合后即可交接。");
    if (typeof page.meta.suggestedHandoff === "string") handoffForm.elements.context.value = page.meta.suggestedHandoff;
    const choices = state.agents.filter((agent) => canSelectAgent(agent) && agent.id !== page.meta.configId);
    handoffForm.elements.configId.replaceChildren(new Option("请选择 Agent", ""),
      ...describeAgentConnections(choices).flatMap(({ entries }) => entries.map(({ agent, label }) => new Option(label, agent.id))));
    if (choices.some((agent) => agent.id === state.config?.id)) handoffForm.elements.configId.value = state.config.id;
    void loadHandoffModels(draft);
  } catch (error) {
    if (handoffCurrent(draft)) { setHandoffNotice(handoffStatus, ""); setHandoffNotice(handoffError, String(error)); }
  } finally {
    if (handoffCurrent(draft)) {
      draft.busy = false;
      renderHandoffControls(draft);
      if (draft.pending) handoffSubmit.focus();
      else if (draft.lastTurnId) handoffForm.elements.configId.focus();
      else $("#handoff-close").focus();
    }
  }
}
$("#handoff-close").addEventListener("click", () => handoffDialog.close());
handoffDialog.addEventListener("cancel", (event) => { if (handoffDraft?.busy) event.preventDefault(); });
handoffForm.elements.configId.addEventListener("change", () => {
  renderHandoffControls(handoffDraft);
  void loadHandoffModels(handoffDraft);
});
handoffForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const draft = handoffDraft;
  if (!draft || draft.busy || !handoffCurrent(draft)) return;
  let payload;
  if (draft.pending) payload = { sessionId: draft.sessionId, targetSessionId: draft.pending.targetSessionId,
    ...(event.submitter?.id === "handoff-discard" ? { discard: true } : {}) };
  else {
    const context = handoffForm.elements.context.value.trim();
    const configId = handoffForm.elements.configId.value;
    const model = handoffForm.elements.model.value || undefined;
    if (!draft.lastTurnId || !configId || !context) {
      setHandoffNotice(handoffError, "请选择接手 Agent 并填写交接摘要。");
      return;
    }
    const previous = draft.request;
    payload = previous && previous.configId === configId && previous.model === model && previous.context === context
      ? previous : { sessionId: draft.sessionId, targetSessionId: uuid(), turnId: uuid(), configId, model, context, expectedLastTurnId: draft.lastTurnId };
    draft.request = payload;
  }
  draft.busy = true;
  renderHandoffControls(draft);
  setHandoffNotice(handoffError, "");
  setHandoffNotice(handoffStatus, "正在提交交接…");
  try {
    await bridge("chatHandoff", payload);
    if (!handoffCurrent(draft)) return;
    handoffDialog.close();
    await openSession(draft.sessionId, { keepAttachments: true });
  } catch (error) {
    if (!handoffCurrent(draft)) return;
    setHandoffNotice(handoffStatus, "");
    setHandoffNotice(handoffError, String(error));
    const page = await bridge("chatRead", { sessionId: draft.sessionId }).catch(() => null);
    if (handoffCurrent(draft) && page?.meta?.pendingHandoff) showPendingHandoff(draft, page.meta.pendingHandoff);
  } finally {
    if (handoffCurrent(draft)) { draft.busy = false; renderHandoffControls(draft); }
  }
});

function messageCopyButton(id, label) {
  return `<button type="button" class="copy-reply message-copy" data-copy-turn="${escape(id)}" title="${label}">${icon("copy")}${icon("check")}<span class="sr-only" data-copy-label>${label}</span></button>`;
}

function renderToolActivity(turn, tools, agentName) {
  const activeTool = turn.finished ? null : tools.findLast((tool) => tool.status === "in_progress")
    || tools.findLast((tool) => tool.status === "pending");
  const failed = tools.filter((tool) => tool.status === "failed").length;
  const unfinished = turn.finished && tools.some((tool) => ["in_progress", "pending"].includes(tool.status));
  const title = (tool) => tool.title || tool.toolName || tool.toolCallId || "工具操作";
  const statuses = { completed: "已完成", failed: "失败", in_progress: turn.finished ? "未完成" : "执行中", pending: turn.finished ? "未完成" : "等待执行" };
  return `<details class="tool-activity" data-tool-turn="${escape(turn.id)}">
    <summary><span class="tool-summary-line">${icon("terminal")}${agentName ? `<span class="tool-agent">${escape(agentName)}</span>` : ""}<span class="tool-summary">工具活动 <span class="tool-count">${tools.length} 项</span></span>
    ${activeTool ? `<span class="tool-status" data-status="${activeTool.status}">${statuses[activeTool.status]}</span>` : ""}
    ${failed ? `<span class="tool-status" data-status="failed">${failed} 项失败</span>` : ""}
    ${unfinished ? '<span class="tool-status">有步骤未完成</span>' : ""}${icon("chevron")}</span>
    ${activeTool ? `<span class="tool-current" title="${escape(title(activeTool))}">${escape(title(activeTool))}</span>` : ""}</summary>
    <ul>${tools.map((tool) => `<li><span class="tool-line">${escape(title(tool))}</span><span class="tool-status" data-status="${escape(tool.status)}">${Object.hasOwn(statuses, tool.status) ? statuses[tool.status] : "状态未知"}</span></li>`).join("")}</ul>
  </details>`;
}

const conversation = $("#conversation-view");
const latestMessageButton = $("#conversation-latest");

function distanceFromLatest() {
  return conversation.scrollHeight - conversation.clientHeight - conversation.scrollTop;
}

function syncLatestMessageButton() {
  latestMessageButton.hidden = conversation.hidden || !conversationSearchBox.hidden || distanceFromLatest() < 80;
}

conversation.addEventListener("scroll", syncLatestMessageButton, { passive: true });
new ResizeObserver(syncLatestMessageButton).observe(conversation);
latestMessageButton.addEventListener("click", () => {
  conversation.scrollTop = conversation.scrollHeight;
  $("#prompt").focus({ preventScroll: true });
  syncLatestMessageButton();
});

function renderComposerIntent() {
  const action = $("#action-button");
  const label = state.running ? "停止生成" : state.multiAgent ? "发起协作" : "发送消息";
  const mode = state.running ? "stop" : "send";
  if (action.dataset.mode !== mode || !action.firstElementChild) {
    action.dataset.mode = mode;
    action.innerHTML = icon(state.running ? "stop" : "arrow-up");
  }
  action.setAttribute("aria-label", label);
  action.title = state.running ? label : `${label}（Enter）`;
  $("#prompt").placeholder = state.multiAgent ? "描述协作目标，或用 @ 分配步骤"
    : state.active ? "继续对话，或用 @ 指派 Agent" : "输入任务，或用 @ 指派 Agent";
  action.classList.toggle("stop-mode", state.running);
  $("#composer-form").classList.toggle("running", state.running);
}

function renderConversationStatus(pending = findPendingPermission(), submitted = matchingSubmission()) {
  const hasSubmittedTurn = submitted && includesSentTurn(state.turns, submitted.turnId);
  const phase = pending ? "requestPermission" : state.running && submitted && (!hasSubmittedTurn || state.sessionStatus === "idle") ? "sending" : state.sessionStatus === "initializing" ? "initializing" :
    state.running ? "running" : state.pendingHandoff ? "handoff" : state.sessionStatus === "failed" ? "failed" : "";
  const sessionState = $("#session-state");
  sessionState.hidden = !phase;
  sessionState.dataset.phase = phase;
  if (sessionState.textContent !== (sessionStatusText[phase] || "")) sessionState.textContent = sessionStatusText[phase] || "";
  return hasSubmittedTurn;
}

function matchingSubmission() {
  const submission = state.pendingSend;
  return submission && submission.sessionId === state.active?.id && submission.turnId === state.turnId ? submission : null;
}

function renderConversation() {
  const home = $("#home-view");
  const active = state.active;
  if (searchSession !== active?.id) { searchSession = active?.id; closeRowMenu(); setConversationSearch(false); }
  conversation.hidden = !active;
  $("#conversation-header").hidden = !active;
  home.hidden = Boolean(active);
  $("#composer-area").hidden = false;
  $("#new-chat").classList.toggle("active", !active);
  renderComposerIntent();
  renderAgents();
  window.AgentStudioCommands?.render();
  if (!active) {
    renderedTurns.clear();
    const messages = $("#messages");
    if (messages.childElementCount) messages.replaceChildren();
    syncLatestMessageButton();
    return;
  }
  updateConversationTitle();
  const pending = findPendingPermission();
  const submitted = matchingSubmission();
  const hasSubmittedTurn = renderConversationStatus(pending, submitted);
  const blocks = [];
  if (state.historyCursor) blocks.push(`<button type="button" id="load-history" class="history-button" ${state.loadingHistory ? "disabled" : ""}>${state.loadingHistory ? "正在读取…" : "加载更早的消息"}</button>`);
  if (state.error) blocks.push(`<p class="error-note">${escape(state.error)}</p>`);
  const visibleIds = new Set(state.turns.map((turn) => turn.id));
  const inputModels = new Map(state.turns.filter((turn) => turn.role === 'user').map((turn) => [turn.id, turn.inputConfig?.modelId]));
  for (const id of renderedTurns.keys()) if (!visibleIds.has(id)) renderedTurns.delete(id);
  let historyWorkspace;
  for (const turn of state.turns) {
    if (state.workspaceMoved && turn.desktopProjectId !== undefined && turn.desktopProjectId !== historyWorkspace) {
      historyWorkspace = turn.desktopProjectId;
      blocks.push(`<p class="stopped-note">工作区 · ${escape(workspaceName(historyWorkspace))}</p>`);
    }
    const model = inputModels.get(turn.userTurnId);
    const saved = renderedTurns.get(turn.id);
    const sameContext = saved?.sessionId === active.id && saved.model === model;
    if (sameContext && saved.turn === turn) { blocks.push(...saved.blocks); continue; }
    const signature = JSON.stringify(turn);
    if (sameContext && saved.signature === signature) { saved.turn = turn; blocks.push(...saved.blocks); continue; }
    const start = blocks.length;
    try {
    const text = (turn.items || []).filter((item) => item.type === "text").map((item) => item.text).join("\n").trim();
    if (turn.role === "system") {
      // The engine records a provider failure as its own turn carrying the reason.
      const failure = (turn.items || []).find((item) => item.type === "system_notice" && item.name === "chat_failed");
      if (failure) blocks.push(`<p class="error-note">本轮未完成：${escape(runtimeMessage(failure.meta?.message || failure.meta?.reason, "chatTurn") || "请打开设置中的诊断详情。")}</p>`);
      for (const warning of (turn.items || []).filter((item) => item.type === "system_notice" && item.name === "agent_warning")) {
        blocks.push(`<p class="error-note">Agent 配置提示：${escape(warning.meta?.message || "Agent 使用了自己的配置，请核对实际模型和选项。")}</p>`);
      }
      const origin = (turn.items || []).find((item) => item.type === "system_notice" && item.name === "session_fork_origin");
      if (origin?.meta?.sourceTitle) blocks.push(`<p class="stopped-note">分叉来源 · ${escape(origin.meta.sourceTitle)}</p>`);
      continue;
    }
    if (turn.role === "user") {
      const projectContext = turn.desktopProjectContext
        ? `<button type="button" class="text-button" data-chat-project-context="${escape(turn.id)}">项目资料 · v${turn.desktopProjectContext.revision}</button>`
        : "";
      const sentAt = Date.parse(turn.timestamp || "") >= 0 ? new Date(turn.timestamp) : null;
      const timeLabel = sentAt ? `${String(sentAt.getHours()).padStart(2, "0")}:${String(sentAt.getMinutes()).padStart(2, "0")}` : "";
      if (text) blocks.push(`<div class="message user" data-search-turn="${escape(turn.id)}"><div class="prompt-bubble markdown">${renderMarkdown(text, turn.id)}</div><div class="message-time">${projectContext}${timeLabel ? `<time datetime="${sentAt.toISOString()}">${timeLabel}</time>` : ""}${messageCopyButton(turn.id, "复制这条消息")}</div></div>`);
      else if (projectContext) blocks.push(projectContext);
      if (turn.status === "canceled") blocks.push('<p class="stopped-note">已停止这一轮。</p>');
      if (turn.status === "delivery_unknown") blocks.push('<p class="error-note">Agent 是否收到这条消息仍待确认。请先核对实际结果。</p>');
      continue;
    }
    if (turn.role !== "assistant") continue;
    const tools = (turn.items || []).filter((item) => item.type === "tool_call");
    const agentName = turn.agent && (displayAgentName(turn.agent.name) || turn.agent.name || "Agent");
    if (tools.length) blocks.push(renderToolActivity(turn, tools, text ? undefined : agentName));
    if (text || !turn.finished) {
      const relayLabel = agentName && (text || !tools.length) ? `<div class="message-label">${escape(agentName)}</div>` : "";
      const canFork = turn.finished && turn.desktopSegmentId;
      blocks.push(`<div class="message assistant" data-search-turn="${escape(turn.id)}">${relayLabel}<div class="markdown">${renderMarkdown(text, turn.id)}</div>${turn.finished ? "" : '<span class="stream-caret"></span>'}${text || canFork ? `<div class="reply-actions">${text ? messageCopyButton(turn.id, "复制回复") : ""}${canFork ? `<button type="button" class="copy-reply" data-fork-turn="${escape(turn.id)}" data-fork-segment="${escape(turn.desktopSegmentId)}">从这条分叉</button>` : ""}</div>` : ""}</div>`);
    }
    } finally { renderedTurns.set(turn.id, { turn, model, sessionId: active.id, signature, blocks: blocks.slice(start) }); }
  }
  for (const fork of state.pendingForks) {
    blocks.push(`<div class="permission-card" data-fork-recovery="${escape(fork.targetSessionId)}"><h3>有一处分叉待确认</h3><div class="permission-actions"><button type="button" data-fork-recovery-action="retry">核对分叉</button><button type="button" data-fork-recovery-action="discard">放弃未完成的分叉</button></div></div>`);
  }
  if (state.running && submitted && !hasSubmittedTurn) {
    blocks.push(`<div class="message user"><div class="prompt-bubble pending-prompt">${escape(submitted.text)}</div></div>`);
  }
  if (state.pendingWorkspaceMove) {
    blocks.push('<div class="permission-card"><h3>工作区移动待确认</h3><div class="permission-actions"><button type="button" data-workspace-move-recovery>核对移动</button></div></div>');
  }
  if (pending) {
    const request = pending.permissionRequest;
    const options = (request.options || []).map((option) => {
      const primary = option.kind === "allow_once";
      return `<button type="button" data-option="${escape(option.optionId)}" data-primary="${primary}" ${state.permissionBusy ? "disabled" : ""}>${escape(option.name || option.kind || "选择")}</button>`;
    }).join("");
    blocks.push(`<div class="permission-card" data-request="${escape(request.requestId)}"><h3>需要你的决定</h3>${renderPermissionDetails(pending)}<div class="permission-actions">${options}</div></div>`);
  }
  if (receiptRecovery && receiptRecovery.payload === submitted && !state.running) {
    blocks.push(`<div class="error-note receipt-note" role="status"><span>${receiptRecovery.busy ? "正在核对送达…" : "尚未确认送达"}</span><button type="button" class="text-button" data-check-receipt ${receiptRecovery.busy ? "disabled" : ""}>核对提交</button><details><summary>错误详情</summary><p>${escape(receiptRecovery.error)}</p></details></div>`);
  }
  const container = $("#messages");
  const top = conversation.scrollTop, height = conversation.scrollHeight;
  const sameSession = container.dataset.session === active.id;
  const follow = !sameSession || distanceFromLatest() < 80;
  const openToolGroups = new Set(sameSession ? [...container.querySelectorAll(".tool-activity[open]")].map((node) => node.dataset.toolTurn) : []);
  const focusedTool = sameSession && document.activeElement?.matches(".tool-activity > summary")
    ? document.activeElement.parentElement.dataset.toolTurn : null;
  container.dataset.session = active.id;
  if (!blocks.length) blocks.push('<p class="result-empty">这个会话还没有消息。</p>');
  let changed = false;
  // Preserve unchanged DOM so polling does not destroy selection, focus or scroll.
  blocks.forEach((html, index) => {
    const old = container.children[index];
    if (old?.studioHTML === html) return;
    const template = document.createElement('template'); template.innerHTML = html;
    const node = template.content.firstElementChild; node.studioHTML = html;
    if (node.dataset.toolTurn && openToolGroups.has(node.dataset.toolTurn)) node.open = true;
    if (old) old.replaceWith(node); else container.append(node);
    changed = true;
  });
  while (container.children.length > blocks.length) { container.lastElementChild.remove(); changed = true; }
  if (changed) {
    if (focusedTool && !container.contains(document.activeElement)) {
      container.querySelector(`[data-tool-turn="${CSS.escape(focusedTool)}"] > summary`)?.focus({ preventScroll: true });
    }
    if (state.loadingHistory) conversation.scrollTop = top + conversation.scrollHeight - height;
    else if (follow && conversationSearchBox.hidden) conversation.scrollTop = conversation.scrollHeight;
    if (!conversationSearchBox.hidden) updateConversationSearch();
  }
  syncLatestMessageButton();
}

function findPendingPermission() {
  if (!state.running) return null;
  for (const turn of state.turns) {
    for (const item of turn.items || []) {
      if (item.type === "tool_call" && item.permissionRequest && !item.permissionRequest.outcome) return item;
    }
  }
  return null;
}

async function hydrateWorkspace() {
  if (state.engine.state !== "ready") return;
  // The saved native Agent can be checked while the full directory is still loading.
  if (state.config?.fetchedAt && !state.config.viaMagpie) refreshCurrentCapabilities();
  const generation = ++workspaceGeneration;
  void bridge("projects").then((projects) => {
    if (generation !== workspaceGeneration || state.engine.state !== 'ready') return;
    state.projects = projects; renderProjects();
    window.dispatchEvent(new CustomEvent('agent-studio:projects', { detail: projects }));
  }).catch(() => { if (generation === workspaceGeneration) setError('项目列表暂时无法读取，可在设置中重试。'); });
  void refreshSessions();
  try {
    const catalog = await bridge("chatCatalog");
    if (generation !== workspaceGeneration || state.engine.state !== 'ready') return;
    initialCatalogPending = false;
    applyAgentCatalog(catalog);
    refreshCurrentCapabilities();
  } catch (error) {
    if (generation !== workspaceGeneration) return;
    initialCatalogPending = false;
    renderModels();
    setError(`Agent 目录读取失败：${String(error)}`);
  }
}

function applyAgentCatalog(catalog) {
  catalog = preserveNewerCapabilities(catalog, state.agents);
  state.agents = catalog;
  window.AgentStudioCommands?.refreshMentions();
  saveAgentSnapshot(catalog);
  const previousId = state.config?.id;
  const previous = catalog.find((agent) => agent.id === previousId) || state.config;
  const available = catalog.filter(canSelectAgent);
  const lostGateway = previous?.viaMagpie && !canSelectAgent(previous);
  state.config = (state.active || state.agentPinned && !lostGateway) && previous
    || lostGateway && available.find((agent) => !agent.viaMagpie && agent.agentType === previous.agentType)
    || available.find((agent) => agent.id === previousId && (!automaticallyDetected.size || automaticallyDetected.has(agent.id)))
    || available.find((agent) => !agent.viaMagpie && automaticallyDetected.has(agent.id))
    || available.find((agent) => !agent.viaMagpie)
    || available[0] || catalog.find((agent) => !agent.viaMagpie) || null;
  if (previousId !== state.config?.id) {
    ++state.probeGeneration;
    state.probing = false;
    state.modelPinned = false;
    state.selectedModel = "";
    state.selectedMode = "";
    state.settings = {};
    state.capabilityIssue = "";
  }
  Object.assign(state, agentCapabilities(state.config));
  renderAgents();
  renderModels();
  if (state.multiAgent) renderMultiAgentPanel();
  if (state.config && !state.config.supported) setError(state.config.unavailableReason || "请先连接这个 Agent");
}

// 按任意 configId 探测能力（in-flight 去重 + 写回 agents 缓存）；composer 与
// 多 Agent 面板共用，模型列表完全跟随 Agent 的当前配置（Magpie 增删即变）。
function probeAgentCapabilities(configId, { force = false } = {}) {
  const engine = engineGeneration;
  const pending = capabilityProbes.get(configId);
  if (pending && (!force || pending.force)) return pending.work;
  const start = () => {
    if (engine !== engineGeneration) throw new Error("引擎已重新连接");
    capabilityAttempts.set(configId, Date.now());
    return bridge("chatRefresh", { configId, ...(force ? { force: true } : {}) });
  };
  const work = (pending ? pending.work.catch(() => {}).then(start) : Promise.resolve().then(start)).then((probe) => {
      if (engine === engineGeneration) updateAgentCapabilities(configId, probe);
      return probe;
    }, (error) => {
      if (engine === engineGeneration) updateAgentCapabilities(configId, null);
      throw error;
    }).finally(() => { if (capabilityProbes.get(configId)?.work === work) capabilityProbes.delete(configId); });
  capabilityProbes.set(configId, { work, force });
  return work;
}
function updateAgentCapabilities(configId, probe) {
  const ok = probe && !probe.error && !probe.authRequired;
  if (ok) window.AgentStudioCommands?.invalidate(configId);
  const saved = state.agents.find((agent) => agent.id === configId);
  if (!saved || (!ok && !saved.viaMagpie && !probe?.authRequired)) return;
  const wasSelectable = canSelectAgent(saved);
  const hadAuthRequired = saved.authRequired === true;
  Object.assign(saved, agentCapabilities(ok ? probe : null), {
    authRequired: probe?.authRequired === true,
    fetchedAt: probe?.fetchedAt || Date.now(),
  });
  if (saved.viaMagpie && wasSelectable !== canSelectAgent(saved) && state.config?.id === configId) {
    applyAgentCatalog(state.agents);
    return;
  }
  saveAgentSnapshot(state.agents);
  if (state.config?.id === configId) {
    Object.assign(state, agentCapabilities(saved));
    if (saved.authRequired || hadAuthRequired) state.capabilityIssue = saved.authRequired ? "这个 Agent 需要在原软件中登录" : "";
    renderModels();
  }
  if (wasSelectable !== canSelectAgent(saved)) {
    renderAgents();
    window.AgentStudioCommands?.refreshMentions();
    if (state.multiAgent) renderMultiAgentPanel();
  }
}
function capabilitiesDue(agent, interval = capabilityRefreshInterval) {
  const last = capabilityAttempts.get(agent.id) ?? 0;
  const age = Date.now() - last;
  return age < 0 || age >= interval;
}
function refreshCurrentCapabilities({ intent = false, nativeVisible = false } = {}) {
  const agent = state.config;
  if (automaticAgentDiscovery && !intent && !agent?.fetchedAt && !automaticallyDetected.has(agent?.id)) return;
  if (state.engine.state === "ready" && agent?.supported && !state.probing && !state.running && !document.hidden && capabilitiesDue(agent)) {
    if (!intent && !nativeVisible) {
      return window.__TAURI__.core.invoke('desktop_action', { action: 'visibility' }).then(({ visible }) => {
        if (visible === true && state.config?.id === agent.id) return refreshCurrentCapabilities({ nativeVisible: true });
      }).catch(() => {});
    }
    return probeCapabilities({ force: Boolean(agent.fetchedAt) });
  }
}

function scheduleAutomaticAgents() {
  clearTimeout(automaticAgentTimer);
  if (document.hidden || automaticAgentDiscovery === false || automaticAgentWork) return;
  automaticAgentTimer = setTimeout(() => {
    automaticAgentWork = scanAutomaticAgents().catch(() => {}).finally(() => {
      automaticAgentWork = undefined;
      if (automaticAgentDiscovery) scheduleAutomaticAgents();
    });
  }, Math.max(0, lastAutomaticScan + capabilityRefreshInterval - Date.now()));
}

async function scanAutomaticAgents() {
  if (document.hidden) return;
  lastAutomaticScan = Date.now();
  const visibility = await window.__TAURI__.core.invoke('desktop_action', { action: 'visibility' });
  automaticAgentDiscovery = visibility.automaticAgentDiscovery === true;
  nativeWindowWasHidden = visibility.visible === false;
  const runtime = window.AgentStudioRuntime;
  if (!automaticAgentDiscovery || visibility.visible !== true || document.hidden || state.running || preparingSend || !runtime.canDiscoverAgents) return;
  await runtime.ensureReady({ automatic: true });
  const generation = engineGeneration;
  if (document.hidden || state.running || preparingSend || !runtime.canDiscoverAgents || !runtime.ready) return;
  const probingId = state.config?.id;
  const earlyProbe = refreshCurrentCapabilities({ nativeVisible: true }) || capabilityProbes.get(probingId)?.work;
  const earlyResult = earlyProbe?.catch(() => ({ error: true }));
  const { configs, added } = await bridge("chatDiscoverAgents");
  await workspaceLoading;
  if (generation !== engineGeneration || !runtime.ready) return;
  automaticallyDetected = new Set(configs);
  const needsCatalog = configs.some((id) => !state.agents.some((agent) => agent.id === id && (!agent.viaMagpie || agent.supported)));
  if (needsCatalog) {
    const catalog = await bridge("chatCatalog");
    if (generation !== engineGeneration || !runtime.ready) return;
    applyAgentCatalog(catalog);
  } else if (!state.active && !state.agentPinned && configs.some((id) => state.agents.find((agent) => agent.id === id && !agent.viaMagpie))
             && !automaticallyDetected.has(state.config?.id)) {
    applyAgentCatalog(state.agents);
  }
  const activeId = state.config?.id;
  const ordered = state.agents.filter((agent) => automaticallyDetected.has(agent.id))
    .sort((left, right) => Number(right.id === activeId) - Number(left.id === activeId));
  const checked = [];
  for (const agent of ordered) {
    if (generation !== engineGeneration || !runtime.ready || document.hidden || state.running || preparingSend || !runtime.canDiscoverAgents) break;
    if (!capabilitiesDue(agent, agent.id === activeId ? capabilityRefreshInterval : 5 * capabilityRefreshInterval)) continue;
    const force = Boolean(agent.fetchedAt) || capabilityAttempts.has(agent.id);
    try {
      const result = agent.id === state.config?.id
        ? await probeCapabilities({ force })
        : await probeAgentCapabilities(agent.id, { force });
      if (result) checked.push({ id: agent.id, ...result });
    } catch { checked.push({ id: agent.id, error: true }); }
  }
  const first = await earlyResult;
  if (first && !checked.some((row) => row.id === probingId)) checked.unshift({ id: probingId, ...first });
  if (generation === engineGeneration && runtime.ready && (checked.length || added.length)) {
    if (state.multiAgent) renderMultiAgentPanel();
    window.dispatchEvent(new CustomEvent('agent-studio:automatic-agents', { detail: { catalog: state.agents, checked } }));
  }
}

async function probeCapabilities({ force = false, manual = false } = {}) {
  const config = state.config;
  if (!config?.supported) return;
  const configId = config.id;
  if (manual) window.AgentStudioCommands?.invalidate(configId);
  const generation = ++state.probeGeneration;
  const engine = engineGeneration;
  state.probing = true;
  state.capabilityIssue = "";
  renderModels();
  try {
    const probe = await probeAgentCapabilities(configId, { force });
    if (engine !== engineGeneration || generation !== state.probeGeneration || state.config?.id !== configId) return;
    if (probe.authRequired) {
      state.capabilityIssue = "这个 Agent 需要在原软件中登录";
      if (manual) toast(state.capabilityIssue);
      return probe;
    }
    if (probe.error) throw new Error(probe.error);
    Object.assign(state, agentCapabilities(probe));
    if (!state.modes.some((mode) => mode.id === state.selectedMode)) state.selectedMode = "";
    if (manual) toast("模型与设置已刷新");
    return probe;
  } catch (error) {
    if (engine !== engineGeneration || generation !== state.probeGeneration || state.config?.id !== configId) return;
    const reason = runtimeMessage(error.message || String(error), "chatRefresh");
    state.capabilityIssue = `模型刷新失败：${reason}${state.models.length ? "（显示上次读取的模型）" : ""}`;
    if (manual) toast(state.capabilityIssue);
    return { error: state.capabilityIssue };
  } finally {
    if (generation === state.probeGeneration && state.config?.id === configId) {
      state.probing = false;
      renderModels();
      renderEngine();
    }
  }
}

function newChat() {
  window.AgentStudioCommands?.close();
  closeTaskContext();
  newTaskContext = relayTaskContext = "";
  handoffDialog.close();
  workspaceMoveDialog.close();
  window.AgentStudioCollaboration?.close();
  window.AgentStudioRuntime?.close();
  stopPolling();
  state.active = null;
  receiptRecovery = null;
  attachments.clear();
  state.pendingSend = null;
  state.pendingHandoff = null;
  state.pendingForks = [];
  state.pendingWorkspaceMove = null;
  state.workspaceMoved = false;
  state.latestGoal = null; state.pendingGoal = null;
  state.turns = [];
  state.historyCursor = null;
  state.historyCount = 0;
  state.loadingHistory = false;
  state.turnId = null;
  state.running = false;
  state.error = "";
  state.sessionStatus = undefined;
  $("#prompt").value = "";
  setComposerMode(false);
  updatePromptCount();
  renderConversation();
  if (state.config && !canSelectAgent(state.config)) applyAgentCatalog(state.agents);
  else renderAgents();
  renderProjects();
  renderSessions();
  $("#prompt").focus();
}

async function openSession(id, { keepAttachments = false } = {}) {
  window.AgentStudioCommands?.close();
  closeTaskContext();
  newTaskContext = relayTaskContext = "";
  handoffDialog.close();
  workspaceMoveDialog.close();
  window.AgentStudioCollaboration?.close();
  if (!keepAttachments) attachments.clear();
  window.AgentStudioRuntime?.close();
  stopPolling();
  const generation = state.viewGeneration;
  state.error = "";
  try {
    await window.AgentStudioRuntime.ensureReady();
    await workspaceLoading;
    if (generation !== state.viewGeneration) return;
    const read = await bridge("chatRead", { sessionId: id });
    if (generation !== state.viewGeneration) return;
    if (state.active?.id !== id) setComposerMode(false);
    const saved = state.sessions.find((session) => session.id === id);
    const ownerId = read.meta?.configId || saved?.configId;
    const config = state.agents.find((agent) => agent.id === ownerId) || {
      id: ownerId || "", name: "原 Agent", supported: false,
      unavailableReason: "原 Agent 未连接。你可以阅读历史，或选择其他 Agent 继续。",
    };
    if (!config.supported) state.error = config.unavailableReason || "原 Agent 未连接。你可以阅读历史，或选择其他 Agent 继续。";
    const changedConfig = state.config !== config;
    if (changedConfig) {
      state.config = config;
      Object.assign(state, agentCapabilities(config));
      state.selectedMode = "";
      state.settings = {};
      state.selectedModel = "";
    }
    state.selectedProject = read.meta?.projectId || saved?.projectId || "";
    state.active = { id, title: read.meta?.title, configId: read.meta?.configId || saved?.configId };
    state.pendingHandoff = read.meta?.pendingHandoff || null;
    state.pendingForks = read.meta?.pendingForks || [];
    state.pendingWorkspaceMove = read.meta?.pendingWorkspaceMove || null;
    state.workspaceMoved = read.meta?.workspaceMoved === true;
    state.latestGoal = read.meta?.latestGoal || null; state.pendingGoal = null;
    state.sessionStatus = read.meta?.status?.type;
    state.turns = read.turns || [];
    state.historyCount = read.count || state.turns.length;
    state.historyCursor = read.cursor || null;
    state.loadingHistory = false;
    state.turnId = [...state.turns].reverse().find((turn) => turn.role === "user")?.id;
    state.settings = {};
    state.selectedMode = "";
    state.selectedModel = "";
    const lastInput = [...state.turns].reverse().find((turn) => turn.role === "user")?.inputConfig;
    state.selectedModel = lastInput?.modelId || read.meta?.continuedModel || "";
    state.modelPinned = Boolean(state.selectedModel);
    state.running = state.latestGoal?.status === "active" || ["running", "requestPermission", "initializing"].includes(state.sessionStatus);
    renderProjects();
    renderModels();
    refreshCurrentCapabilities({ intent: true });
    if (state.running) startPolling(id);
    renderConversation();
    while (read.meta?.segments > 1 && state.turns.length < 40 && state.historyCursor && generation === state.viewGeneration) {
      const cursor = state.historyCursor;
      await loadOlderHistory();
      if (state.historyCursor === cursor) break;
    }
  } catch (error) {
    if (generation !== state.viewGeneration) return;
    setError(String(error));
  }
  renderConversation();
  renderSessions();
}

async function loadOlderHistory() {
  if (!state.active || !state.historyCursor || state.loadingHistory) return;
  const id = state.active.id;
  const generation = state.viewGeneration;
  state.loadingHistory = true;
  renderConversation();
  try {
    const read = await bridge("chatRead", { sessionId: id, cursor: state.historyCursor });
    if (generation !== state.viewGeneration || state.active?.id !== id) return;
    const ids = new Set(state.turns.map((turn) => turn.id));
    state.turns = [...(read.turns || []).filter((turn) => !ids.has(turn.id)), ...state.turns];
    state.historyCursor = read.cursor || null;
    renderConversation();
  } catch (error) {
    if (generation === state.viewGeneration) setError(`读取更早消息失败：${String(error)}`);
  } finally {
    if (generation === state.viewGeneration) {
      state.loadingHistory = false;
      const button = $("#load-history");
      if (button) { button.disabled = false; button.textContent = "加载更早的消息"; }
    }
  }
}


function turnSearchText(turn) {
  return (turn.items || []).filter((item) => item.type === "text").map((item) => item.text).join("\n");
}


async function startMultiAgent(goal, steps) {
  if (attachments.rows.length) { toast("多 Agent 协作不支持附件，请去掉附件后再发送"); return; }
  if (state.running || preparingSend) { toast("当前回合尚未结束"); return; }
  const view = state.viewGeneration;
  if (state.engine.state !== 'ready') {
    preparingSend = true;
    try { await window.AgentStudioRuntime.ensureReady(); await workspaceLoading; }
    catch { toast('暂时无法连接，请重试。'); return; }
    finally { preparingSend = false; }
    if (view !== state.viewGeneration || $("#prompt").value.trim() !== goal) return;
  }
  const leadId = state.config?.id;
  if (!steps && (!leadId || !canSelectAgent(state.config))) { toast("请先选择可用的 Agent 作为指挥"); return; }
  const supported = new Set(state.agents.filter(canSelectAgent).map((agent) => agent.id));
  const participants = state.multiParticipants.filter((id) => supported.has(id));
  if (!steps && state.multiParticipants.length && participants.length < 2 && state.multiExecution !== "parallel") { toast("接力至少需要两个不同的参与 Agent，请再选一个或清空"); return; }
  const models = {}; for (const id of participants) if (state.multiModels[id]) models[id] = state.multiModels[id];
  if (new TextEncoder().encode(goal).length > 8000) { toast("目标超过 8000 字节，请缩短内容"); return; }
  const execution = !steps && state.multiExecution === 'parallel' ? 'parallel' : undefined;
  if (execution && !state.selectedProject) { toast("先选择要并行处理的 Git 项目"); return; }
  if (execution && participants.length < 2) { toast("并行分支至少需要两位参与 Agent，请再选一个"); return; }
  preparingSend = true;
  window.AgentStudioCommands?.close();
  $("#prompt").disabled = true;
  try {
    const taskContext = state.multiAgent ? relayTaskContext : !state.active ? newTaskContext : "";
    const input = { action: "start", goal,
      ...(taskContext ? { taskContext } : {}),
      ...(state.selectedProject ? { projectId: state.selectedProject } : {}),
      ...(steps ? { steps } : { leadId, ...(execution ? { execution } : {}),
        ...(participants.length >= 2 ? { participants, ...(Object.keys(models).length ? { models } : {}) } : {}) }) };
    const signature = JSON.stringify(input);
    if (pendingAssignment?.signature !== signature) pendingAssignment = { signature, id: uuid() };
    const result = await bridge("collaboration", { id: pendingAssignment.id, ...input });
    pendingAssignment = undefined;
    if (view !== state.viewGeneration) return;
    $("#prompt").value = ""; updatePromptCount();

    relayTaskContext = "";
    state.multiAgent = false; state.multiParticipants = []; state.multiModels = {}; state.multiExecution = 'relay';
    setComposerMode(false);
    toast(steps ? "已按指派顺序启动接力" : execution ? "并行协作已启动，指挥正在拆分互不依赖的分支" : "多 Agent 协作已启动，指挥正在筹划分工");
    renderSessions();
    window.AgentStudioCollaboration?.open(result.run?.id);
  } catch (failure) { toast(`协作启动失败：${String(failure)}`); }
  finally { preparingSend = false; $("#prompt").disabled = false; }
}
async function sendMessage(text) {
  if (state.pendingHandoff) { toast("请先继续已确认的交接"); return; }
  if (state.pendingWorkspaceMove) { void openWorkspaceMove(state.active.id); return; }
  if (await window.AgentStudioCommands?.handle(text)) return;
  const draft = $("#prompt").value.trim();
  const mentionsAgent = draft.startsWith("@");
  if (state.multiAgent && !mentionsAgent) { void startMultiAgent(text); return; }
  const files = attachments.rows;
  if (!draft && !files.length) return;
  if (attachments.busy) { toast("文件仍在读取，请稍后发送"); return; }
  text = messageWithFiles(draft, files);
  if (state.running || preparingSend || receiptRecovery?.busy && receiptRecovery.payload.sessionId === state.active?.id) return;
  if (state.engine.state !== 'ready' || initialCatalogPending && (mentionsAgent || !state.config?.supported)) {
    const view = state.viewGeneration;
    const status = $("#selection-status");
    status.textContent = "正在连接本地引擎…";
    status.hidden = false;
    preparingSend = true;
    try { await window.AgentStudioRuntime.ensureReady(); await workspaceLoading; }
    catch { toast('暂时无法连接，请重试。'); return; }
    finally { preparingSend = false; status.hidden = true; }
    if (view !== state.viewGeneration || text !== messageWithFiles($('#prompt').value.trim(), attachments.rows)) return;
  }
  const assignment = parseAssignedPrompt(draft, agentMentions(state.agents));
  if (assignment.error) { toast(assignment.error); return; }
  if (assignment.steps) { void startMultiAgent(draft, assignment.steps); return; }
  if (assignment.configId) {
    const selected = state.agents.find((agent) => agent.id === assignment.configId);
    selectComposerAgent(selected, { probe: false });
  }
  text = messageWithFiles(assignment.text, files);
  if (state.config?.authRequired) { toast("请先在原软件登录当前 Agent"); return; }
  if (!state.config?.supported) { toast("请先选择或连接 Agent"); return; }
  if (state.config.viaMagpie && !state.models.length) { toast("请先读取这个 Agent 的 Magpie 模型"); return; }
  const sessionId = state.active?.id || uuid();
  let turnId = uuid();
  const payload = { sessionId, turnId, configId: state.config.id, text };
  const initialTaskContext = state.active ? state.pendingSend?.sessionId === sessionId && state.pendingSend.initialTaskContext : newTaskContext;
  if (initialTaskContext) payload.initialTaskContext = initialTaskContext;
  if (state.selectedMode) payload.modeId = state.selectedMode;
  const settings = Object.fromEntries(Object.entries(state.settings).filter(([, value]) => value !== "" && value !== undefined));
  if (Object.keys(settings).length > 0) payload.settings = settings;
  if (state.selectedModel) payload.model = state.selectedModel;
  if (state.selectedProject) payload.projectId = state.selectedProject;
  if (new TextEncoder().encode(JSON.stringify({ id: Number.MAX_SAFE_INTEGER, action: "chatSend", payload })).length + 1 > 65536) {
    toast("消息超过 64 KiB，请缩短内容后发送");
    return;
  }
  if (state.pendingSend && JSON.stringify({ ...state.pendingSend, turnId }) === JSON.stringify(payload)) {
    turnId = state.pendingSend.turnId; payload.turnId = turnId;
  }
  receiptRecovery = null;
  state.pendingSend = payload;
  window.AgentStudioCommands?.close();
  state.turnId = turnId;
  state.running = true;
  state.sessionStatus = undefined;
  state.error = "";
  state.active = { id: sessionId, title: state.active?.title || text.slice(0, 60), configId: state.active?.configId || payload.configId };
  $("#prompt").value = "";
  attachments.clear();
  updatePromptCount();
  renderConversation();
  renderProjects();
  const sending = bridge("chatSend", payload);
  const confirmRead = startPolling(sessionId, turnId);
  const generation = state.viewGeneration;
  try {
    await sending;
    if (state.pendingSend === payload) {
      state.pendingSend = null;
      newTaskContext = "";
    }
  } catch (error) {
    if (generation !== state.viewGeneration) return;
    stopPolling();
    state.running = false;
    const restored = !$("#prompt").value && !attachments.rows.length && !attachments.busy;
    if (restored) { $("#prompt").value = draft; attachments.restore(files); updatePromptCount(); }
    receiptRecovery = { payload, draft, files, restored, busy: false, error: String(error) };
    await checkSendReceipt(receiptRecovery);
    return;
  }
  if (generation !== state.viewGeneration) return;
  confirmRead();
  void refreshSessions();
}

async function refreshSessions() {
  const generation = ++sessionsGeneration;
  const current = () => generation === sessionsGeneration && state.engine.state === 'ready';
  let sessions;
  try {
    sessions = await bridge('chatList');
    if (current() && window.AgentStudioArchives?.legacyIds().size) {
      sessions = await window.AgentStudioArchives.migrate(sessions, current);
    }
  }
  catch {
    if (current()) toast('对话列表暂时无法读取，请重试刷新。');
    return;
  }
  if (!current()) return;
  state.sessions = sessions;
  saveSessionsSnapshot(sessions);
  renderSessions();
}

function startPolling(sessionId, submittingTurnId, firstRead, recovered = false) {
  stopPolling();
  const generation = state.viewGeneration;
  const fastUntil = performance.now() + 2000;
  let awaitingReceipt = Boolean(submittingTurnId) && !recovered;
  let firstOutput = false;
  let readAfterReceipt = false;
  let lastSnapshot;
  let interval = 700;
  const tick = async () => {
    if (inFlight || !state.running || generation !== state.viewGeneration || !readingVisible()) return;
    clearTimeout(state.poll); state.poll = null;
    inFlight = true;
    try {
      const read = firstRead || await bridge("chatRead", { sessionId });
      firstRead = undefined;
      if (generation !== state.viewGeneration || state.active?.id !== sessionId) return;
      const latest = read.turns || [];
      const submitted = submittingTurnId && latest.find((turn) => turn.role === "user" && turn.id === submittingTurnId);
      const reply = submittingTurnId && latest.find((turn) => turn.role === "assistant" && turn.userTurnId === submittingTurnId);
      if (awaitingReceipt && !submitted && !reply) return;
      if (reply?.items?.some((item) => item.type === "text" && item.text?.trim())) firstOutput = true;
      const snapshot = JSON.stringify([read.meta, read.cursor, read.count, read.turns]);
      if (snapshot === lastSnapshot && !readAfterReceipt) {
        interval = 1400;
        return;
      }
      lastSnapshot = snapshot;
      interval = 700;
      state.historyCount = read.count || latest.length;
      const first = state.turns.findIndex((turn) => turn.id === latest[0]?.id);
      const changedAgent = state.active.configId && read.meta?.configId && state.active.configId !== read.meta.configId;
      state.turns = first >= 0 ? [...state.turns.slice(0, first), ...latest] : changedAgent ? [...state.turns, ...latest] : latest;
      if (first < 0 && !changedAgent) state.historyCursor = read.cursor || null;
      state.sessionStatus = read.meta?.status?.type;
      state.active = { id: sessionId, title: read.meta?.title || state.active?.title, configId: read.meta?.configId || state.active?.configId };
      state.pendingHandoff = read.meta?.pendingHandoff || null;
      state.pendingForks = read.meta?.pendingForks || [];
      state.pendingWorkspaceMove = read.meta?.pendingWorkspaceMove || null;
      state.workspaceMoved = read.meta?.workspaceMoved === true;
      state.latestGoal = read.meta?.latestGoal || null;
      if (state.pendingGoal && (JSON.stringify(state.latestGoal) !== JSON.stringify(state.pendingGoal.previousGoal)
        || state.turns.some((turn) => !state.pendingGoal.turns.includes(turn.id) && (turn.role === 'assistant' || turn.items?.some((item) => item.type === 'system_notice' && item.name === 'chat_failed'))))) state.pendingGoal = null;
      const assistant = state.turns.find((turn) => turn.role === "assistant" && turn.userTurnId === state.turnId);
      const user = state.turns.find((turn) => turn.id === state.turnId);
      if (user?.status === "failed") { state.running = false; setError("这一轮未能送达 Agent，请核对后重新发送。"); }
      const pendingAssistant = state.turns.some((turn) => turn.role === 'assistant' && !turn.finished && !turn.endedAt);
      const activeGoal = state.latestGoal?.status === 'active';
      if (!awaitingReceipt && (assistant?.finished || assistant?.endedAt || (state.sessionStatus === 'idle' && user?.status !== "prepared")) && !activeGoal && !state.pendingGoal && !pendingAssistant) {
        state.running = false;
        stopPolling();
        void refreshSessions();
      }
      if (activeGoal || state.pendingGoal || pendingAssistant) state.running = true;
      if (readingVisible()) renderConversation();
    } catch (error) {
      if (generation !== state.viewGeneration || awaitingReceipt || readAfterReceipt) return;
      state.running = false;
      stopPolling();
      state.error = `读取会话失败：${String(error)}`;
      if (readingVisible()) renderConversation();
      return;
    } finally {
      inFlight = false;
      if (state.running && generation === state.viewGeneration && readingVisible()) {
        const delay = readAfterReceipt ? 0 : submittingTurnId && !firstOutput && performance.now() < fastUntil ? 200 : interval;
        readAfterReceipt = false;
        state.poll = setTimeout(tick, delay);
      }
    }
  };
  let inFlight = false;
  activePollTick = tick;
  void tick();
  return () => {
    awaitingReceipt = false;
    lastSnapshot = undefined;
    if (inFlight) readAfterReceipt = true;
    else void tick();
  };
}

function stopPolling() {
  state.viewGeneration += 1;
  activePollTick = undefined;
  clearTimeout(state.poll);
  state.poll = null;
}

function syncReadingVisibility() {
  const visible = readingVisible();
  if (visible === wasReadingVisible) return;
  wasReadingVisible = visible;
  clearTimeout(state.poll); state.poll = null;
  if (visible) {
    renderConversation();
    if (activePollTick) void activePollTick();
  }
}
document.addEventListener('visibilitychange', syncReadingVisibility);
document.addEventListener('agent-studio:native-visibility', syncReadingVisibility);
function syncAgentVisibility() {
  if (!document.hidden && nativeWindowWasHidden) lastAutomaticScan = 0;
  scheduleAutomaticAgents();
  refreshCurrentCapabilities();
}
document.addEventListener('visibilitychange', syncAgentVisibility);
window.addEventListener('focus', syncAgentVisibility);
window.addEventListener('load', scheduleAutomaticAgents, { once: true });
document.addEventListener('zettra:model-picker-open', () => {
  void window.AgentStudioRuntime.ensureReady().then(async () => {
    if (!state.config) await workspaceLoading;
    refreshCurrentCapabilities({ intent: true });
  }).catch(() => {});
});
new MutationObserver(syncReadingVisibility).observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });

async function stopGeneration() {
  const sessionId = state.active?.id;
  if (!sessionId) return;
  try {
    await bridge("chatCancel", { sessionId });
    toast("已请求停止这一轮。");
  } catch (error) {
    // The turn can finish between the click and the cancel, so re-read instead of reporting a failure.
    if (String(error).includes('这一轮已经结束')) { await openSession(sessionId).catch(() => {}); toast('这一轮已经结束。'); return; }
    setError(`停止失败：${String(error)}`);
  }
}

async function answerPermission(requestId, optionId) {
  const sessionId = state.active?.id;
  if (!sessionId || state.permissionBusy) return;
  state.permissionBusy = true;
  renderConversation();
  try {
    await bridge("chatPermission", { sessionId, requestId, optionId });
  } catch (error) {
    setError(`权限应答失败：${String(error)}`);
  } finally {
    state.permissionBusy = false;
    renderConversation();
  }
}

const multiAgentPanel = $("#multiagent-panel");
const multiAgentExecution = $("#multiagent-execution");
const multiAgentOptions = $("#multiagent-options");

function renderMultiAgentPanel() {
  $("#collaboration-setup").hidden = !state.multiAgent;
  if (!state.multiAgent) { multiAgentPanel.open = false; return; }
  const supported = state.agents.filter(canSelectAgent);
  for (const entry of supported) {
    const model = state.multiModels[entry.id];
    if (model && entry.fetchedAt && !entry.models?.some((option) => option.id === model)) delete state.multiModels[entry.id];
  }
  const count = supported.filter((entry) => state.multiParticipants.includes(entry.id)).length;
  multiAgentExecution.value = state.multiExecution;
  $("#compose-parallel").hidden = state.multiExecution !== "parallel";
  $("#multiagent-execution-label").textContent = multiAgentExecution.selectedOptions[0].textContent;
  $("#multiagent-selection-label").textContent = count ? `已选 ${count} 位` :
    state.multiExecution === 'parallel' || state.multiParticipants.length ? '选择参与者' : '自动选人';
  if (!multiAgentPanel.open) return;
  const labels = agentConnectionLabels(supported);
  const engine = engineGeneration;
  const refreshPanel = () => { if (engine === engineGeneration && state.multiAgent) renderMultiAgentPanel(); };
  if (state.engine.state === "ready") {
    for (const entry of supported) {
      const configId = entry.id;
      if (!capabilitiesDue(entry) || participantProbeAttempts.has(configId) || !state.multiParticipants.includes(configId)) continue;
      // An empty or failed probe is a settled result for this panel visit.
      participantProbeAttempts.add(configId);
      void probeAgentCapabilities(configId, { force: Boolean(entry.fetchedAt) }).then(refreshPanel, refreshPanel);
    }
  }
  const markup = supported.length ? supported.map((entry) => {
    const id = entry.id;
    const checked = state.multiParticipants.includes(id);
    const label = escape(labels.get(id));
    let model = '';
    const models = entry.models || [];
    if (checked) {
      const current = state.multiModels[id] || '';
      model = models.length
        ? `<select name="participant-model-${escape(id)}" aria-label="${label} 模型"><option value="">默认模型</option>${models.map((option) => `<option value="${escape(option.id)}" ${current === option.id ? 'selected' : ''}>${escape(option.name || option.id)}</option>`).join('')}</select>`
        : `<small>${capabilityProbes.has(id) ? '正在读取模型…' : '使用默认模型'}</small>`;
    }
    return `<div class="multiagent-option"><label title="${label}"><input type="checkbox" name="participant-${escape(id)}" data-participant="${escape(id)}" ${checked ? 'checked' : ''}><span>${label}</span></label>${model}</div>`;
  }).join('') : `<p class="multiagent-empty" role="status">${state.engine.state === 'failed' ? 'Agent 暂未连接' :
    state.engine.state === 'ready' && !initialCatalogPending ? '没有可用的 Agent' : '正在读取 Agent…'}</p>`;
  if (multiAgentOptions.markup !== markup) {
    const focused = multiAgentOptions.contains(document.activeElement) ? document.activeElement.name : '';
    multiAgentOptions.innerHTML = markup;
    multiAgentOptions.markup = markup;
    if (focused) multiAgentOptions.querySelector(`[name="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
  }
}
function setComposerMode(multi) {
  if (multi && !state.multiAgent) participantProbeAttempts.clear();
  state.multiAgent = multi;
  renderMultiAgentPanel();
  renderComposerIntent();
}
$("#mode-normal").addEventListener("click", () => {
  setComposerMode(false);
  $("#prompt").focus({ preventScroll: true });
});
$("#home-connect").addEventListener("click", () => window.AgentStudioRuntime.open("agents"));
$("#compose-parallel").addEventListener("click", () => {
  void window.AgentStudioParallel.open({
    goal: $("#prompt").value.trim(),
    projectId: state.selectedProject,
    agentId: state.config?.id,
  });
});
multiAgentPanel.addEventListener("toggle", () => {
  if (!multiAgentPanel.open || !state.multiAgent) return;
  renderMultiAgentPanel();
  if (state.engine.state !== 'ready') {
    void window.AgentStudioRuntime.ensureReady().then(() => workspaceLoading).catch(() => {}).finally(renderMultiAgentPanel);
  }
});
multiAgentPanel.addEventListener("keydown", (event) => {
  if (event.key !== 'Escape' || !multiAgentPanel.open || event.defaultPrevented || event.isComposing) return;
  multiAgentPanel.open = false;
  multiAgentPanel.querySelector('summary').focus();
});
multiAgentPanel.addEventListener("change", ({ target }) => {
  if (target === multiAgentExecution) {
    state.multiExecution = target.value;
    renderMultiAgentPanel();
    return;
  }
  const participant = target.dataset.participant;
  if (participant) {
    if (target.checked) state.multiParticipants.push(participant);
    else {
      state.multiParticipants = state.multiParticipants.filter((id) => id !== participant);
      delete state.multiModels[participant];
    }
    renderMultiAgentPanel();
    return;
  }
  const name = target.name || '';
  if (!name.startsWith('participant-model-')) return;
  const id = name.slice('participant-model-'.length);
  if (target.value) state.multiModels[id] = target.value; else delete state.multiModels[id];
});
$("#composer-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const text = $("#prompt").value.trim();
  if (!text && !attachments.rows.length) return;
  void sendMessage(text);
});
$("#prompt").addEventListener("keydown", (event) => {
  if (event.isComposing || event.keyCode === 229) return;
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    $("#composer-form").requestSubmit();
  }
});
$("#action-button").addEventListener("click", () => {
  if (state.running) void stopGeneration();
  else $("#composer-form").requestSubmit();
});
function selectComposerAgent(next, { probe = true } = {}) {
  if (!canSelectAgent(next)) { renderAgents(); toast("该 Agent 暂不可用"); return; }
  state.agentPinned = true;
  if (state.config?.id === next.id) return;
  ++state.probeGeneration;
  state.probing = false;
  state.error = "";
  state.config = next;
  Object.assign(state, agentCapabilities(next));
  state.selectedMode = "";
  state.selectedModel = "";
  state.modelPinned = false;
  state.capabilityIssue = "";
  state.settings = {};
  renderAgents();
  renderModels();
  if (probe) refreshCurrentCapabilities({ intent: true });
  if (state.active && state.running) toast("当前任务继续执行，完成后由所选 Agent 接续");
}
$("#agent-picker").addEventListener("change", (event) =>
  selectComposerAgent(state.agents.find((agent) => agent.id === event.target.value)));
$("#new-chat").addEventListener("click", newChat);
$("#refresh-sessions").addEventListener("click", () => { void window.AgentStudioRuntime.ensureReady().then(refreshSessions).catch(() => {}); });
window.addEventListener("zettra:archives", ({ detail }) => {
  const hidden = new Set(detail?.hidden || []);
  if (detail?.archived) hidden.add(detail.id);
  if (hidden.size) state.sessions = state.sessions.filter((row) => !hidden.has(row.id));
  renderSessions();
  if (detail?.id) void refreshSessions();
});

function archiveConversation(session) {
  if (session) void window.AgentStudioArchives.archive(session).catch((error) => toast(String(error)));
}

const forkTargets = new Map();
let forkBusy = false;
async function forkConversation(sessionId, { sourceTurnId, sourceSegmentId, targetSessionId, discard, button } = {}) {
  if (forkBusy) return;
  forkBusy = true;
  if (button) button.disabled = true;
  const generation = state.viewGeneration;
  try {
    await window.AgentStudioRuntime.ensureReady();
    if (!sourceTurnId) {
      const source = await bridge("chatRead", { sessionId });
      const turn = source.turns?.findLast((entry) => entry.role === "assistant" && entry.finished && entry.desktopSegmentId);
      if (!turn) throw new Error("当前会话还没有已完成的回复。");
      sourceTurnId = turn.id;
      sourceSegmentId = turn.desktopSegmentId;
    }
    const key = JSON.stringify([sessionId, sourceSegmentId || sessionId, sourceTurnId]);
    targetSessionId ||= forkTargets.get(key) || crypto.randomUUID();
    forkTargets.set(key, targetSessionId);
    const result = await bridge("chatFork", { sessionId, sourceTurnId, targetSessionId,
      ...(sourceSegmentId && sourceSegmentId !== sessionId ? { sourceSegmentId } : {}), ...(discard ? { discard: true } : {}) });
    if (result?.success === false) {
      forkTargets.delete(key);
      throw new Error(result.message);
    }
    if (result?.success === true && result.discarded === true) {
      forkTargets.delete(key);
      if (state.viewGeneration === generation && state.active?.id === sessionId) {
        state.pendingForks = state.pendingForks.filter((entry) => entry.targetSessionId !== targetSessionId);
        renderConversation();
      }
      toast("已放弃未完成的分叉");
      return;
    }
    if (result?.success !== true || typeof result.sessionId !== "string" || result.sessionId === sessionId) throw new Error("未收到有效分叉回执，请重试核对。");
    forkTargets.delete(key);
    await refreshSessions();
    if (state.viewGeneration === generation) await openSession(result.sessionId, { keepAttachments: true });
    toast(result.warnings?.length ? "已分叉。部分本地附件或历史文件差异仍留在原会话。" : "已创建分叉会话");
  } catch (error) {
    toast(String(error));
    if (state.viewGeneration === generation && state.active?.id === sessionId) {
      const source = await bridge("chatRead", { sessionId }).catch(() => null);
      if (source && state.viewGeneration === generation && state.active?.id === sessionId) {
        state.pendingForks = source.meta?.pendingForks || [];
        renderConversation();
      }
    }
  }
  finally { forkBusy = false; if (button) button.disabled = false; }
}

// Native-feel right click: the WebView default menu is suppressed everywhere
// except text fields, and workspace conversation rows get a Zettra-style menu
// with the archive and delete actions. The hover "⋯" button opens the same menu.
function closeRowMenu(restoreFocus = false) {
  const menu = document.querySelector(".row-menu");
  if (!menu) return;
  menu.remove();
  if (menu.trigger?.hasAttribute("aria-haspopup")) menu.trigger.setAttribute("aria-expanded", "false");
  if (restoreFocus) menu.trigger?.focus({ preventScroll: true });
}
function openSessionMenu(items, { x, y, trigger, alignEnd = false }) {
  closeRowMenu();
  const menu = document.createElement("div");
  menu.className = "row-menu";
  menu.setAttribute("role", "menu");
  menu.setAttribute("aria-label", "会话操作");
  menu.trigger = trigger;
  for (const item of items) {
    if (item.sep) { const line = document.createElement("div"); line.className = "row-menu-sep"; menu.append(line); continue; }
    const node = document.createElement("button");
    node.type = "button";
    node.className = "row-menu-item" + (item.danger ? " danger" : "");
    node.setAttribute("role", "menuitem");
    node.innerHTML = `${icon(item.icon)}<span>${escape(item.label)}</span>` + (item.hint ? `<span class="row-menu-hint">${escape(item.hint)}</span>` : "");
    node.addEventListener("click", () => { closeRowMenu(true); item.run(); });
    menu.append(node);
  }
  document.body.append(menu);
  if (trigger?.hasAttribute("aria-haspopup")) trigger.setAttribute("aria-expanded", "true");
  menu.style.left = Math.max(8, Math.min(x - (alignEnd ? menu.offsetWidth : 0), window.innerWidth - menu.offsetWidth - 8)) + "px";
  menu.style.top = Math.max(8, Math.min(y, window.innerHeight - menu.offsetHeight - 8)) + "px";
  const buttons = [...menu.querySelectorAll("button")];
  buttons[0]?.focus({ preventScroll: true });
  menu.addEventListener("keydown", (event) => {
    const current = buttons.indexOf(document.activeElement);
    if (event.key === "Tab") { closeRowMenu(true); return; }
    const index = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 :
      event.key === "ArrowDown" ? (current + 1) % buttons.length :
      event.key === "ArrowUp" ? (current + buttons.length - 1) % buttons.length : -1;
    if (index >= 0) { event.preventDefault(); buttons[index].focus(); }
  });
}
const rowMenuItems = (session, { inConversation = false } = {}) => {
  const move = { icon: "folder", label: "移动到工作区", run: () => void openWorkspaceMove(session.id) };
  const archive = { icon: "archive", label: "归档会话", hint: "Ctrl+Shift+A", run: () => archiveConversation(session) };
  if (inConversation) return [move, archive];
  const pinned = window.AgentStudioSessionState?.isPinned(session.id);
  const favorite = window.AgentStudioSessionState?.isFavorite(session.id);
  const project = state.projects.find((row) => row.id === session.projectId);
  return [
    { icon: "star", label: favorite ? "取消收藏" : "收藏", run: () => window.AgentStudioSessionState?.toggleFavorite(session.id) },
    { icon: "pin", label: pinned ? "取消置顶" : "置顶对话", run: () => window.AgentStudioSessionState?.togglePin(session.id) },
    { icon: "edit", label: "重命名", hint: "Ctrl+Alt+G", run: () => startRowRename(session) },
    { sep: true },
    { icon: "copy", label: "复制 Session ID", run: () => { navigator.clipboard?.writeText(session.id).then(() => toast("Session ID 已复制")); } },
    ...(project ? [{ icon: "folder", label: "在文件夹显示", run: () => window.AgentStudioDesktop?.reveal(project.path).catch((failure) => toast(String(failure))) }] : []),
    move,
    { icon: "copy", label: "从最新回复分叉", run: () => void forkConversation(session.id) },
    { sep: true },
    archive,
    { icon: "trash", label: "删除会话", danger: true, run: () => deleteSessionWithEngine(session) },
  ];
};
conversationMore.addEventListener("click", (event) => {
  if (!state.active) return;
  event.stopPropagation();
  if (conversationMore.getAttribute("aria-expanded") === "true") { closeRowMenu(true); return; }
  const session = { ...state.active, projectId: state.selectedProject };
  const items = [{ icon: "search", label: "在对话中查找", hint: "Ctrl+F", run: () => setConversationSearch(true) }];
  const project = state.projects.find((row) => row.id === session.projectId);
  if (project) items.push({ icon: "folder", label: "文件与差异", run: () => void window.AgentStudioReview?.open({ projectId: project.id, label: project.name, changes: true }) });
  if (state.pendingHandoff || (!state.running && state.agents.some((agent) => canSelectAgent(agent) && agent.id !== session.configId))) {
    items.push({ icon: "users", label: state.pendingHandoff ? "继续交接" : "交接给另一位 Agent", run: () => void openHandoff() });
  }
  const rect = conversationMore.getBoundingClientRect();
  openSessionMenu([...items, { sep: true }, ...rowMenuItems(session, { inConversation: true })], {
    x: rect.right, y: rect.bottom + 4, trigger: conversationMore, alignEnd: true,
  });
});
// Real engine deletion: the tombstone only hides the row locally, the doc and
// its content are removed through chatDelete. A failed engine call restores the
// row so the list never lies about what still exists.
async function deleteSessionWithEngine(session) {
  const confirmed = await window.AgentStudioSessionState?.confirmDelete(session);
  if (!confirmed) return;
  window.AgentStudioSessionState?.delete(session.id);
  if (state.active?.id === session.id) newChat();
  try {
    await bridge("chatDelete", { sessionId: session.id });
    toast("对话已删除");
  } catch (failure) {
    window.AgentStudioSessionState?.restoreDeleted(session.id);
    toast(`删除失败：${failure}`);
  }
  void refreshSessions().catch(() => {});
}
function startRowRename(session) {
  const card = document.querySelector(`[data-session="${CSS.escape(session.id)}"]`);
  if (!card) { const name = window.prompt("新的对话名称", window.AgentStudioSessionState?.renameOf(session.id) || session.title || ""); if (name !== null) window.AgentStudioSessionState?.rename(session.id, name); return; }
  const input = document.createElement("input");
  input.type = "text";
  input.value = window.AgentStudioSessionState?.renameOf(session.id) || session.title || "";
  input.maxLength = 120;
  input.className = "row-rename";
  input.setAttribute("aria-label", "重命名对话");
  card.replaceWith(input);
  input.focus(); input.select();
  const finish = (save, restoreFocus = false) => {
    if (!input.isConnected) return;
    input.replaceWith(card);
    if (restoreFocus) card.focus({ preventScroll: true });
    if (save && input.value !== card.title) window.AgentStudioSessionState?.rename(session.id, input.value);
  };
  input.addEventListener("keydown", (event) => {
    event.stopPropagation();
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter" || event.key === "Escape") { event.preventDefault(); finish(event.key === "Enter", true); }
  });
  input.addEventListener("blur", () => finish(true));
  input.addEventListener("click", (event) => event.stopPropagation());
}
// Native-feel right click: the WebView default menu is suppressed everywhere
// except text fields, and workspace conversation rows get the Zettra-style menu.
document.addEventListener("contextmenu", (event) => {
  const editable = event.target.closest("input, textarea, [contenteditable=true]");
  const card = event.target.closest(".history-row")?.querySelector(".recent-card");
  if (editable) return;
  event.preventDefault();
  if (!card) { closeRowMenu(); return; }
  const session = state.sessions.find((row) => row.id === card.dataset.session);
  if (!session) { closeRowMenu(); return; }
  openSessionMenu(rowMenuItems(session), { x: event.clientX, y: event.clientY, trigger: card });
});
document.addEventListener("click", () => closeRowMenu());
document.addEventListener("keydown", (event) => { if (event.key === "Escape") closeRowMenu(true); });
function updateConversationTitle() {
  if (state.active) $("#conversation-title").textContent = window.AgentStudioSessionState?.renameOf(state.active.id) || state.active.title || "未命名对话";
}
window.addEventListener("zettra:sessions", () => {
  renderSessions();
  updateConversationTitle();
});
document.addEventListener("keydown", (event) => {
  if (!state.active || document.querySelector("dialog[open]")) return;
  if (event.ctrlKey && event.altKey && event.key.toLowerCase() === "g") { event.preventDefault(); startRowRename(state.active); }
  if (event.ctrlKey && event.shiftKey && event.key.toLowerCase() === "a") { event.preventDefault(); archiveConversation(state.active); }
});
// Leading-edge + trailing debounce: the first keystroke renders at once
// (single dispatches and slow typing stay synchronous), fast bursts coalesce.
let recentSearchTimer, recentSearchLast = 0;
const recentSearch = $("#recent-search");
const recentTools = $("#recent-tools");
const recentSearchToggle = $("#recent-search-toggle");
function setRecentSearch(open) {
  recentTools.hidden = !open;
  recentSearchToggle.setAttribute("aria-expanded", String(open));
  if (open) recentSearch.focus();
  else {
    recentSearchToggle.focus();
    if (recentSearch.value) {
      recentSearch.value = "";
      renderSessions();
    }
  }
}
recentSearchToggle.addEventListener("click", () => setRecentSearch(recentTools.hidden));
recentTools.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !event.isComposing && event.keyCode !== 229) {
    event.preventDefault();
    setRecentSearch(false);
  }
});
recentSearch.addEventListener("input", () => {
  clearTimeout(recentSearchTimer);
  const now = performance.now();
  if (now - recentSearchLast >= 120) { recentSearchLast = now; renderSessions(); return; }
  recentSearchTimer = setTimeout(() => { recentSearchLast = performance.now(); renderSessions(); }, 120);
});
// Relative times ("5 分钟前") need a periodic refresh; a visible-only 60s
// repaint replaces the per-minute key that used to force redraws for everyone.
setInterval(() => { if (!document.hidden) { sessionsRenderKey = ""; renderSessions(); } }, 60000);

$("#model-picker").addEventListener("change", (event) => {
  state.selectedModel = event.target.value;
  state.modelPinned = Boolean(state.selectedModel);
  state.chatModelName = event.target.selectedOptions[0]?.textContent || event.target.value;
  state.settings = {};
  renderThinkingControls();
});
$("#refresh-models").addEventListener("click", () => {
  void window.AgentStudioRuntime.ensureReady().then(() => workspaceLoading)
    .then(() => probeCapabilities({ force: true, manual: true }))
    .catch((error) => toast(String(error)));
});
$("#thinking-controls").addEventListener("change", (event) => {
  event.currentTarget.studioOptions = undefined;
  const field = event.target;
  if (field.id === "effort-select") {
    state.settings[effortOption()?.id || "reasoning_effort"] = field.value;
    return;
  }
  const id = field.dataset?.setting;
  if (id) state.settings[id] = field.type === "checkbox" ? Boolean(field.checked) : field.value;
});
$("#recent-list").addEventListener("click", (event) => {
  const more = event.target.closest("[data-row-more]");
  if (more) {
    event.stopPropagation();
    const session = state.sessions.find((row) => row.id === more.dataset.rowMore);
    if (session) {
      const rect = more.getBoundingClientRect();
      openSessionMenu(rowMenuItems(session), { x: rect.right, y: rect.bottom + 4, trigger: more });
    }
    return;
  }
  const heading = event.target.closest(".history-heading");
  if (heading) {
    const expanded = heading.getAttribute("aria-expanded") !== "false";
    if (expanded) collapsedSessionGroups.add(heading.dataset.historyGroup); else collapsedSessionGroups.delete(heading.dataset.historyGroup);
    heading.setAttribute("aria-expanded", String(!expanded));
    heading.nextElementSibling.hidden = expanded;
    return;
  }
  const card = event.target.closest("[data-session]");
  if (card) void openSession(card.dataset.session);
});
$("#messages").addEventListener("click", (event) => {
  if (event.target.closest("[data-check-receipt]")) { void checkSendReceipt(receiptRecovery); return; }
  if (event.target.closest("#load-history")) { void loadOlderHistory(); return; }
  if (event.target.closest("[data-workspace-move-recovery]") && state.active) { void openWorkspaceMove(state.active.id); return; }
  const fork = event.target.closest("[data-fork-turn]");
  if (fork && state.active) {
    void forkConversation(state.active.id, { sourceTurnId: fork.dataset.forkTurn, sourceSegmentId: fork.dataset.forkSegment, button: fork });
    return;
  }
  const recovery = event.target.closest("[data-fork-recovery-action]");
  if (recovery && state.active) {
    const entry = state.pendingForks.find((row) => row.targetSessionId === recovery.closest("[data-fork-recovery]").dataset.forkRecovery);
    if (!entry) return;
    const sessionId = state.active.id;
    const discard = recovery.dataset.forkRecoveryAction === "discard";
    if (!discard) void forkConversation(sessionId, { ...entry, button: recovery });
    else void window.AgentStudioSessionState.confirmDiscardFork().then((confirmed) => {
      if (confirmed && state.active?.id === sessionId) void forkConversation(sessionId, { ...entry, discard, button: recovery });
    });
    return;
  }
  const option = event.target.closest("[data-option]");
  if (!option) return;
  const card = option.closest("[data-request]");
  if (card) void answerPermission(card.dataset.request, option.dataset.option);
});
function updatePromptCount() { const count = $("#prompt").value.length; $("#prompt-count").textContent = `${count}/25000`; $("#prompt-count").hidden = count < 2000; }
$("#prompt").addEventListener("input", updatePromptCount);
document.addEventListener("click", (event) => {
  const action = event.target.closest("[data-action]")?.dataset.action;
  if (["projects", "agents", "extensions", "engine"].includes(action)) window.AgentStudioRuntime?.open(action);
});
$("#sidebar-toggle").addEventListener("click", () => {
  const collapsed = document.documentElement.classList.toggle("sidebar-collapsed");
  $("#sidebar-toggle").setAttribute("aria-expanded", String(!collapsed));
  $("#sidebar-toggle").setAttribute("aria-label", collapsed ? "展开侧栏" : "收起侧栏");
});
const systemTheme = matchMedia("(prefers-color-scheme: dark)");
const themeOptions = ["light", "dark", "system"];
function setTheme(preference) {
  const root = document.documentElement;
  root.dataset.themePreference = preference;
  root.dataset.theme = preference === "system" ? (systemTheme.matches ? "dark" : "light") : preference;
}
let savedTheme;
try { savedTheme = localStorage.getItem("agent-studio-theme"); } catch { /* Storage can be unavailable. */ }
setTheme(themeOptions.includes(savedTheme) ? savedTheme : "light");
window.addEventListener("agent-studio:desktop-preferences", () => {
  if (themeOptions.includes(savedTheme)) return;
  const nativeTheme = window.AgentStudioDesktop?.preferences.theme;
  if (!themeOptions.includes(nativeTheme)) return;
  savedTheme = nativeTheme;
  setTheme(nativeTheme);
});
systemTheme.addEventListener("change", () => {
  if (document.documentElement.dataset.themePreference === "system") setTheme("system");
});
document.addEventListener("change", (event) => {
  const { name, checked, value } = event.target;
  if (name !== "pref-theme" || !checked || !themeOptions.includes(value)) return;
  savedTheme = value;
  setTheme(value);
  try { localStorage.setItem("agent-studio-theme", value); } catch { /* Theme remains usable without storage. */ }
  // 同步到原生偏好：下次启动窗口背景直接以该主题绘制，无亮色闪屏。
  try {
    const desktop = window.AgentStudioDesktop;
    if (desktop?.preferences) void desktop.set({ ...desktop.preferences, theme: value }).catch(() => {});
  } catch { /* 主题仍按本地存储生效。 */ }
});

document.addEventListener("keydown", (event) => {
  if (event.isComposing || event.keyCode === 229 || event.altKey || event.shiftKey || !(event.ctrlKey || event.metaKey)) return;
  if (document.querySelector("dialog[open]")) return;
  const key = event.key.toLowerCase();
  if (key === "f" && state.active && conversation.getClientRects().length) {
    event.preventDefault();
    closeRowMenu();
    setConversationSearch(true);
  } else if (key === "n") {
    event.preventDefault();
    newChat();
  }
});
// Runtime UI owns startup, retry and stop; adopt its status without another request.
window.addEventListener("agent-studio:runtime", (event) => {
  const detail = event.detail || {};
  const wasReady = state.engine.state === "ready";
  state.engine = { ...detail };
  if (wasReady && state.engine.state !== 'ready') {
    ++engineGeneration; ++workspaceGeneration; ++sessionsGeneration; ++state.probeGeneration;
    initialCatalogPending = false;
    capabilityProbes.clear(); capabilityAttempts.clear(); participantProbeAttempts.clear(); window.AgentStudioCommands?.invalidate(); state.probing = false; stopPolling();
    renderModels();
  }
  renderEngine();
  renderAgentConnection();
  if (state.engine.state === "ready" && !wasReady) workspaceLoading = hydrateWorkspace();
});
$("#project-picker").addEventListener("change", (event) => {
  if (!state.active) state.selectedProject = event.target.value;
  renderProjects();
});
$("#home-mode-picker").addEventListener("change", (event) => { state.selectedMode = event.target.value; const label = event.target.selectedOptions[0]?.textContent || "默认权限"; toast("下一轮将使用 " + label); });
// A provider import changes the catalog; re-read it so the picker shows it.
window.addEventListener("agent-studio:providers", () => { workspaceLoading = hydrateWorkspace(); });
window.addEventListener("agent-studio:agent-probe", ({ detail }) => updateAgentCapabilities(detail.id, detail.probe));

for (const selector of ['#prompt', '.picker-select:has(> #agent-picker) > .picker-trigger', '.workbench-project > .picker-trigger', '#recent-search']) {
  for (const event of ['pointerdown', 'keydown', 'input']) $(selector).addEventListener(event, () => { void window.AgentStudioRuntime?.ensureReady().catch(() => {}); });
}

hydrate();
updatePromptCount();
{ // 上一次的 Agent 目录与会话列表先渲染，等待引擎期间侧栏与选择器不再是空的。
  const snapshot = loadAgentSnapshot();
  if (snapshot.length) {
    state.agents = snapshot;
    state.config = snapshot.find((agent) => !agent.viaMagpie && canSelectAgent(agent)) || snapshot.find(canSelectAgent) || null;
    Object.assign(state, agentCapabilities(state.config));
  }
  const sessionsSnapshot = loadSessionsSnapshot();
  if (sessionsSnapshot.length) state.sessions = sessionsSnapshot;
}
renderEngine();
renderAgents();
renderProjects();
renderModels();
renderSessions();
renderConversation();

window.addEventListener("agent-studio:open-session", (event) => { void openSession(event.detail); });
window.addEventListener('agent-studio:collaboration', ({ detail }) => {
  const run = detail?.run, step = run?.steps[run.index];
  if (state.engine.state !== 'ready' || state.active?.id !== run?.sessionId || step?.phase !== 'running' || !step.turnId) return;
  if (state.running && state.turnId === step.turnId) return;
  state.turnId = step.turnId; state.running = true; startPolling(run.sessionId);
  if (readingVisible()) renderConversation();
});

installMessageActions({ turns: () => state.turns, toast });
document.addEventListener('click', (event) => {
  const button = event.target.closest('[data-chat-project-context]');
  if (button) { const turn = state.turns.find((row) => row.id === button.dataset.chatProjectContext); window.AgentStudioProjectContext?.previewTurn(turn); }
});


installCommands({
  get: () => ({ config: state.config, activeControls: state.agents.find((agent) => agent.id === state.active?.configId)?.controls, controls: state.controls, settings: state.settings, active: state.active, turns: state.turns, latestGoal: state.latestGoal }),
  toast, icon, newChat, stop: stopGeneration,
  isCollaborating: () => state.multiAgent,
  mentions: () => agentMentions(state.agents),
  prepareAgents: () => window.AgentStudioRuntime.ensureReady().then(() => workspaceLoading),
  actions: {
    relay: () => setComposerMode(true),
    notes: openTaskContext,
    attach: attachments.pick,
  },
  text(value) { $("#prompt").value = value; updatePromptCount(); },
  plan(id, value) { state.settings[id] = value; renderThinkingControls(); },
  capabilities(value) {
    state.controls.commands = value.commands || []; state.controls.goalActions = value.goalActions || [];
    for (const option of value.options || []) if (['plan_mode', 'collaboration_mode'].includes(option.id)) {
      state.controls.options = state.controls.options.filter((row) => row.id !== option.id); state.controls.options.push(option);
    }
    if (state.config) state.config.controls = state.controls;
    renderThinkingControls();
  },
  watchGoal(id, previous) {
    if (state.active?.id !== id) return;
    state.pendingGoal = previous;
    state.running = true; startPolling(id); renderConversation();
  },
});
