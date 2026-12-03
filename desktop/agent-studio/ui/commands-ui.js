import { runtimeRequest } from "./runtime-messages.js";
import { mentionQuery, parseAssignedPrompt } from "./agent-mentions.js";
import { openComposerPicker } from "./picker-menus.js";
const escape = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]));
const workspace = [
  ["new", "新建对话"], ["stop", "停止当前执行"],
  ["model", "选择模型"], ["agent", "选择 Agent"], ["help", "查看可用指令"],
];
export function planOption(controls) {
  const options = controls?.options || [];
  const boolean = options.find((row) => row.id === "plan_mode" && row.type === "boolean");
  if (boolean) return { id: boolean.id, on: true, off: false, current: boolean.currentValue };
  const legacy = options.find((row) => row.id === "collaboration_mode" && row.type === "select" && row.options.some((option) => option.value === "plan") && row.options.some((option) => option.value === "default"));
  return legacy ? { id: legacy.id, on: "plan", off: "default", current: legacy.currentValue } : null;
}
export function commandIntent(text, controls) {
  const match = /^\/([a-z][\w-]*)(?:[ \t]+([\s\S]*))?$/i.exec(text.trim());
  if (!match) return { type: "ordinary" };
  const name = match[1].toLowerCase(), argument = (match[2] || "").trim();
  if (name === "handoff") return { type: "agent", argument };
  if (workspace.some(([id]) => id === name)) return { type: name, argument };
  if (name === "plan") return planOption(controls) ? { type: "plan", argument } : { type: "unsupported", name };
  if (name === "goal") {
    if (!argument || argument === "status") return { type: "show-goal" };
    const action = ["pause", "resume", "clear"].includes(argument) ? argument : "set";
    if (controls?.goalActions?.includes(action)) return { type: "goal", action, ...(action === "set" ? { objective: argument } : {}) };
    if (action === "set" && controls?.commands?.some((row) => row.name.replace(/^\//, "") === "goal")) return { type: "native" };
    return { type: "unsupported", name: "goal" };
  }
  return controls?.commands?.some((row) => row.name.replace(/^\//, "").toLowerCase() === name) ? { type: "native" } : { type: "unsupported", name };
}

export function installCommands(api) {
  const prompt = document.querySelector("#prompt"), menu = document.querySelector("#command-menu"), banner = document.querySelector("#goal-banner");
  let visible = [], highlighted = 0, menuRevision = 0, goalBusy = false;
  let menuKind = "commands";
  const cachedCapabilities = new Map();
  const context = () => api.get();
  const goal = () => {
    const current = context();
    for (const turn of [...current.turns].reverse()) for (const item of [...(turn.items || [])].reverse()) if (item.type === "goal") return item;
    return current.latestGoal;
  };
  async function capabilities() {
    const id = context().config?.id;
    if (!id) return;
    let entry = cachedCapabilities.get(id);
    if (!entry) {
      entry = { pending: runtimeRequest("chatCommands", { configId: id }) };
      cachedCapabilities.set(id, entry);
      entry.pending.then((controls) => {
        entry.value = controls;
        entry.pending = undefined;
      }, () => {
        if (cachedCapabilities.get(id) === entry) cachedCapabilities.delete(id);
      });
    }
    const controls = entry.value ?? await entry.pending;
    if (cachedCapabilities.get(id) === entry && context().config?.id === id) api.capabilities(controls);
  }
  function entries() {
    const current = context(), controls = current.controls;
    const rows = [];
    if (planOption(controls)) rows.push({ name: "plan", description: "计划模式，可接任务内容" });
    if (controls?.goalActions?.includes("set") || controls?.commands?.some((row) => row.name.replace(/^\//, "") === "goal")) rows.push({ name: "goal", description: "持续目标，例如 /goal 完成测试修复" });
    rows.push(...workspace.map(([name, description]) => ({ name, description, immediate: true })));
    for (const action of ["pause", "resume", "clear"]) if (controls?.goalActions?.includes(action)) rows.push({ name: `goal ${action}`, description: { pause: "暂停持续目标", resume: "继续持续目标", clear: "清除持续目标" }[action], immediate: true });
    for (const row of controls?.commands || []) {
      const name = row.name.replace(/^\//, "");
      if (!rows.some((entry) => entry.name === name)) rows.push({ name, description: row.description || "Agent 原生指令" });
    }
    return rows;
  }
  function renderMenu() {
    const mention = menuKind === "agents" && mentionQuery(prompt.value, prompt.selectionStart);
    if (menuKind === "agents" && !mention) { close(); return; }
    const query = mention ? mention.query.trim().toLocaleLowerCase() : prompt.value.startsWith("/") ? prompt.value.slice(1).toLowerCase() : "";
    if (mention) {
      visible = api.mentions().filter((row) => row.available &&
        row.aliases.some((alias) => alias.toLocaleLowerCase().includes(query)))
        .map((row) => ({ display: '@' + row.label, mention: row }));
    } else if (menuKind === "actions") {
      visible = [
        { display: "添加附件", action: "attach", icon: "paperclip" },
        { display: "指派 Agent", action: "mention", key: "@" },
        ...api.isCollaborating() ? [] : [{ display: "发起协作", action: "relay", icon: "users" }],
        { display: "任务约定", action: "notes", icon: "document" },
        { display: "Agent 指令", action: "commands", key: "/" },
      ];
    } else visible = entries().filter((row) => row.name.toLowerCase().includes(query));
    highlighted = Math.min(highlighted, Math.max(0, visible.length - 1));
    const loading = menuKind === "commands" && Boolean(cachedCapabilities.get(context().config?.id)?.pending);
    const heading = mention ? "指派 Agent" : menuKind === "actions" ? "任务操作" : `${context().config?.name || "工作台"} 指令`;
    menu.setAttribute('aria-label', heading);
    menu.dataset.kind = menuKind;
    document.querySelector("#commands-open").setAttribute("aria-expanded", String(menuKind === "actions"));
    const menuHeading = menuKind === "actions" ? "" : `<div class="command-menu-heading">${escape(heading)}${loading ? " · 读取中…" : ""}</div>`;
    menu.innerHTML = menuHeading + (visible.length ? visible.map((row, index) => `<button type="button" id="compose-option-${index}" role="option" aria-selected="${index === highlighted}" data-command-index="${index}"${row.action ? ` data-compose-action="${row.action}"` : ""}>${row.icon ? api.icon(row.icon) : row.key ? `<span class="command-key" aria-hidden="true">${row.key}</span>` : ""}<strong>${escape(row.display || '/' + row.name)}</strong>${row.description ? `<span>${escape(row.description).slice(0, 140)}</span>` : ""}</button>`).join("") : `<p class="command-empty">${mention ? "没有匹配的 Agent" : "没有匹配的指令"}</p>`);
    if (visible.length) prompt.setAttribute("aria-activedescendant", "compose-option-" + highlighted);
    else prompt.removeAttribute("aria-activedescendant");
    prompt.setAttribute("aria-expanded", "true");
    menu.hidden = false;
  }
  function close() {
    ++menuRevision;
    if (menu.hidden) return;
    menu.hidden = true;
    document.querySelector("#commands-open").setAttribute("aria-expanded", "false");
    prompt.setAttribute("aria-expanded", "false");
    prompt.removeAttribute("aria-activedescendant");
  }
  async function show() {
    menuKind = "commands";
    const revision = ++menuRevision, agent = context().config?.id;
    const lookup = capabilities();
    highlighted = 0;
    renderMenu();
    try {
      await lookup;
      if (revision === menuRevision && context().config?.id === agent) renderMenu();
    } catch (error) {
      if (revision === menuRevision && context().config?.id === agent) { renderMenu(); api.toast(String(error)); }
    }
  }
  function showMentions() {
    menuKind = "agents";
    const revision = ++menuRevision;
    highlighted = 0;
    renderMenu();
    if (!api.mentions().some((row) => row.available)) {
      void api.prepareAgents().then(() => {
        if (revision === menuRevision) renderMenu();
      }).catch(() => {});
    }
  }
  function syncInput() {
    if (/^\/\S*$/.test(prompt.value)) { void show(); return; }
    const mention = mentionQuery(prompt.value, prompt.selectionStart);
    const directory = mention && api.mentions();
    if (mention && !parseAssignedPrompt('@' + mention.query, directory).configId) showMentions();
    else close();
  }
  async function applyGoal(action, objective) {
    const current = context();
    if (!current.active) { api.toast("请先发送消息建立会话，再设置持续目标"); return; }
    if (goalBusy) return;
    const previous = { previousGoal: goal(), turns: current.turns.map((turn) => turn.id) };
    goalBusy = true; renderGoal();
    try {
      const result = await runtimeRequest("chatGoal", { sessionId: current.active.id, action, ...(objective ? { objective } : {}) });
      api.toast(result.disposition === "queued" ? "目标操作已排队，等待当前回合结束" : "目标操作已提交");
      api.watchGoal(current.active.id, previous);
    } catch (error) { api.toast(String(error)); throw error; }
    finally { goalBusy = false; renderGoal(); }
  }
  async function handle(text) {
    if (!/^\/[a-z][\w-]*(?:\s|$)/i.test(text.trim())) return false;
    const id = context().config?.id;
    const goalControl = /^\/goal\s+(pause|resume|clear|status)\s*$/i.test(text.trim());
    const local = commandIntent(text, { options: [], commands: [] });
    if (!goalControl && !["new", "stop", "model", "agent", "handoff", "help"].includes(local.type)) {
      try { await capabilities(); } catch (error) { api.toast(String(error)); return true; }
      if (prompt.value.trim() !== text.trim() || context().config?.id !== id) return true;
    }
    const current = context(), intent = commandIntent(text, goalControl ? current.activeControls || current.controls : current.controls);
    if (intent.type === "ordinary" || intent.type === "native") return false;
    if (intent.type === "unsupported") { api.toast(`当前 Agent 不支持 /${intent.name}`); return true; }
    if (intent.type === "help") { renderMenu(); return true; }
    if (intent.type === "show-goal") { renderGoal(); api.toast(goal() ? "目标状态显示在对话上方" : "用法：/goal 目标内容；支持时可用 pause、resume、clear"); return true; }
    if (intent.type === "goal") {
      if (intent.action === "set" && current.active?.configId && current.active.configId !== current.config?.id) { api.toast("请先发送消息完成 Agent 切换，再设置持续目标"); return true; }
      if (!current.active && intent.action === "set" && current.controls.commands?.some((row) => row.name.replace(/^\//, "") === "goal")) return false;
      try { await applyGoal(intent.action, intent.objective); if (current.active && context().active?.id === current.active.id && prompt.value.trim() === text.trim()) api.text(""); } catch { /* Keep the original command for explicit retry. */ }
      return true;
    }
    if (intent.type === "plan") {
      const option = planOption(current.controls);
      const enabled = intent.argument === "off" ? false : intent.argument === "on" ? true : intent.argument ? true : (current.settings[option.id] ?? option.current) !== option.on;
      api.plan(option.id, enabled ? option.on : option.off);
      close();
      if (intent.argument && !["on", "off"].includes(intent.argument)) { api.text(intent.argument); return false; }
      api.text(""); api.toast(enabled ? "下条消息将使用计划模式" : "下条消息将使用普通模式"); return true;
    }
    api.text(""); close();
    if (intent.type === "new") api.newChat();
    if (intent.type === "stop") await api.stop();
    if (intent.type === "model" || intent.type === "agent") openComposerPicker(intent.type);
    return true;
  }
  function insertMention() {
    prompt.focus();
    if (prompt.value.trimStart().startsWith("@")) prompt.setRangeText("\n@", prompt.value.length, prompt.value.length, "end");
    else {
      prompt.value = prompt.value ? "@ " + prompt.value : "@";
      prompt.setSelectionRange(1, 1);
    }
    api.text(prompt.value);
    showMentions();
  }
  function choose(index) {
    const row = visible[index]; if (!row) return;
    if (row.mention) {
      const mention = mentionQuery(prompt.value, prompt.selectionStart);
      if (!mention) { close(); return; }
      prompt.setRangeText('@' + row.mention.label + ' ', mention.from, mention.to, 'end');
      api.text(prompt.value);
      close(); prompt.focus();
      return;
    }
    if (row.action) {
      close(); prompt.focus();
      if (row.action === "mention") insertMention();
      else if (row.action === "commands") {
        if (!prompt.value) api.text("/");
        void show();
      } else api.actions[row.action]?.();
      return;
    }
    prompt.value = `/${row.name}${row.immediate ? "" : " "}`; close(); prompt.focus();
    if (row.immediate) void handle(prompt.value);
  }
  function renderGoal() {
    if (!banner) return;
    const value = goal();
    banner.hidden = !value || value.status === "cleared";
    if (banner.hidden) return;
    const actions = context().activeControls?.goalActions || context().controls?.goalActions || [];
    const labels = { active: "目标进行中", paused: "目标已暂停", blocked: "目标等待继续", complete: "目标已完成" };
    const buttons = value.status === "active" ? ["pause", "clear"] : ["paused", "blocked"].includes(value.status) ? ["resume", "clear"] : ["clear"];
    banner.innerHTML = `<div><strong>${escape(labels[value.status] || "目标状态")}</strong><p>${escape(value.objective)}</p></div><div class="goal-actions">${buttons.filter((action) => actions.includes(action)).map((action) => `<button type="button" class="secondary-button" data-goal-action="${action}" ${goalBusy ? "disabled" : ""}>${{ pause: "暂停", resume: "继续", clear: "清除" }[action]}</button>`).join("")}</div>`;
  }
  prompt.setAttribute('aria-controls', 'command-menu');
  prompt.addEventListener("input", (event) => { if (!event.isComposing) syncInput(); });
  prompt.addEventListener("compositionend", syncInput);
  prompt.addEventListener("keydown", (event) => {
    if (event.isComposing || event.keyCode === 229) return;
    if (menu.hidden) return;
    if (["ArrowDown", "ArrowUp"].includes(event.key)) { event.preventDefault(); event.stopImmediatePropagation(); highlighted = (highlighted + (event.key === "ArrowDown" ? 1 : -1) + Math.max(visible.length, 1)) % Math.max(visible.length, 1); renderMenu(); menu.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" }); }
    if (["Enter", "Tab"].includes(event.key) && !event.shiftKey && visible.length) { event.preventDefault(); event.stopImmediatePropagation(); choose(highlighted); }
    if (event.key === "Escape") { event.preventDefault(); event.stopImmediatePropagation(); close(); }
  }, true);
  document.querySelector("#commands-open").addEventListener("click", () => {
    if (!menu.hidden && menuKind === "actions") { close(); return; }
    ++menuRevision; menuKind = "actions"; highlighted = 0; prompt.focus(); renderMenu();
  });
  menu.addEventListener("click", (event) => {
    const row = event.target.closest('[data-command-index]');
    if (row) { event.stopPropagation(); choose(Number(row.dataset.commandIndex)); }
  });
  banner?.addEventListener("click", (event) => { const action = event.target.closest('[data-goal-action]')?.dataset.goalAction; if (action) void applyGoal(action).catch(() => {}); });
  document.addEventListener("click", (event) => { if (!event.target.closest('#command-menu,#commands-open,#prompt')) close(); });
  window.AgentStudioCommands = { handle, close, render: renderGoal,
    refreshMentions: () => { if (!menu.hidden && menuKind === "agents") renderMenu(); },
    invalidate: (id) => id ? cachedCapabilities.delete(id) : cachedCapabilities.clear() };
}
