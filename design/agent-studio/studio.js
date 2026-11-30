const paths = {
  compose:
    '<path d="m15 3 6 6M13 5l6 6M5 14 16 3a2 2 0 0 1 3 3L8 17l-5 1z"/><path d="M12 4H5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h13a2 2 0 0 0 2-2v-7"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  search: '<circle cx="10.5" cy="10.5" r="7"/><path d="m16 16 5 5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  folder:
    '<path d="M3 7V5a2 2 0 0 1 2-2h4l2 3h8a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="2"/><rect x="14" y="3" width="7" height="7" rx="2"/><rect x="3" y="14" width="7" height="7" rx="2"/><rect x="14" y="14" width="7" height="7" rx="2"/>',
  settings:
    '<path d="m9 3-1 3-3 1-2 3 2 2-1 4 3 2 3-1 2 3 4-1 1-3 3-2-1-4 1-3-3-2-3 1-2-3z"/><circle cx="12" cy="12" r="3"/>',
  chevron: '<path d="m9 5 7 7-7 7"/>',
  "chevron-down": '<path d="m6 9 6 6 6-6"/>',
  "arrow-up-right": '<path d="M6 18 18 6M6 6h12v12"/>',
  "arrow-up": '<path d="M12 20V4M5 11l7-7 7 7"/>',
  sparkles:
    '<path d="m12 2 2.8 6.8L22 10l-5.4 5.1L18 22l-6-3.7L6 22l1.4-6.9L2 10l7.2-1.2z"/>',
  pencil:
    '<path d="m15 3 6 6M4 14 16 2a2 2 0 0 1 3 0l3 3a2 2 0 0 1 0 3L10 20l-8 2zM4 14l6 6"/>',
  agents:
    '<rect x="3" y="2" width="8" height="8" rx="3"/><rect x="3" y="14" width="8" height="8" rx="3"/><rect x="15" y="14" width="7" height="8" rx="3"/><path d="M16 4h3v5M16 9l3 3 3-3"/>',
  user: '<circle cx="12" cy="7" r="4"/><path d="M4 21v-3a6 6 0 0 1 6-5h4a6 6 0 0 1 6 5v3z"/>',
  cube: '<path d="m12 2 9 5v10l-9 5-9-5V7zM3 7l9 5 9-5M12 12v10M7 4.8l9 5"/>',
  paperclip:
    '<path d="m8 13 7-7a3 3 0 0 1 4 4l-9 9a5 5 0 0 1-7-7L13 2M7 16l9-9"/>',
  sliders:
    '<path d="M3 6h9m4 0h5M3 12h3m4 0h11M3 18h11m4 0h3"/><circle cx="14" cy="6" r="2"/><circle cx="8" cy="12" r="2"/><circle cx="16" cy="18" r="2"/>',
  shield: '<path d="m12 2 8 3v6c0 6-8 11-8 11S4 17 4 11V5zM8 12l3 3 5-6"/>',
  layers: '<path d="m12 2 10 5-10 5L2 7zM2 12l10 5 10-5M2 17l10 5 10-5"/>',
  more: '<circle cx="4" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="20" cy="12" r="1"/>',
  image:
    '<rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8" cy="8" r="1.5"/><path d="m3 17 6-6 4 4 3-3 5 5"/>',
  chart:
    '<rect x="3" y="3" width="18" height="18" rx="5"/><path d="m7 16 3-4 3 2 4-7M14 7h3v3"/>',
  document: '<path d="M14 2H5v20h14V7zM14 2v5h5M8 11h8M8 15h8M8 18h5"/>',
  database:
    '<ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v14c0 4 16 4 16 0V5M4 12c0 4 16 4 16 0"/>',
  close: '<path d="m6 6 12 12M6 18 18 6"/>',
  panel: '<rect x="3" y="3" width="18" height="18" rx="3"/><path d="M9 3v18"/>',
  check: '<path d="m5 12 4 4L20 5"/>',
  link: '<path d="m9 15 6-6M8 8l3-3a5 5 0 0 1 7 7l-3 3M16 16l-3 3a5 5 0 0 1-7-7l3-3"/>',
  trash: '<path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7"/>',
  star: '<path d="m12 2 3 6 7 1-5 5 1 7-6-3-6 3 1-7-5-5 7-1z"/>',
};
const icon = (name) =>
  `<svg viewBox="0 0 24 24" aria-hidden="true">${paths[name] || paths.sparkles}</svg>`;
function hydrate(root = document) {
  root.querySelectorAll("[data-icon]").forEach((el) => {
    const name = el.dataset.icon;
    el.removeAttribute("data-icon");
    el.insertAdjacentHTML("afterbegin", icon(name));
  });
}
const $ = (selector) => document.querySelector(selector);
const escape = (value) =>
  String(value).replace(
    /[&<>"']/g,
    (char) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        char
      ],
  );
const key = "lody-agent-studio-ui-v1";
const agents = [
  {
    id: "claude",
    name: "Claude Code",
    subtitle: "创作、分析与代码协作",
    glyph: "sparkles",
  },
  { id: "codex", name: "Codex", subtitle: "工程实现与问题排查", glyph: "cube" },
  {
    id: "kimi",
    name: "Kimi Code",
    subtitle: "阅读、整理与长文写作",
    glyph: "document",
  },
  { id: "pi", name: "Pi", subtitle: "灵活的 Agent 工作流", glyph: "agents" },
];
const models = [
  {
    id: "claude-sonnet",
    name: "Claude Sonnet",
    provider: "示例模型",
    agent: "claude",
  },
  { id: "gpt-sol", name: "GPT-6 Sol", provider: "示例模型", agent: "codex" },
  { id: "kimi", name: "Kimi", provider: "示例模型", agent: "kimi" },
  { id: "magpie-deepseek", name: "DeepSeek", provider: "Magpie · 目录示例" },
  { id: "magpie-qwen", name: "Qwen", provider: "Magpie · 目录示例" },
];
function seed() {
  return {
    projects: [
      {
        id: "creative",
        name: "品牌创意",
        path: "~/Projects/brand-studio",
        description: "文案、视觉与每一次新灵感",
      },
      {
        id: "studio",
        name: "Agent Studio",
        path: "~/Projects/agent-studio",
        description: "让 Agent 协作自然发生",
      },
    ],
    sessions: [
      {
        id: "sample-poster",
        title: "生成产品海报",
        description: "创建一张极简风格的产品海报",
        age: "2 小时前",
        glyph: "image",
        color: "peach",
        sample: true,
        agent: "claude",
        model: "claude-sonnet",
        project: "creative",
        pinned: false,
        messages: [
          {
            role: "user",
            text: "创建一张极简风格的产品海报，使用柔和的暖色。",
          },
          {
            role: "assistant",
            text: "这是一段示例对话。视觉方向已整理为：柔白底色、轻盈排版与珊瑚色点缀。接下来可以围绕产品卖点细化文案与构图。",
          },
        ],
      },
      {
        id: "sample-market",
        title: "市场分析报告",
        description: "分析 AI 工具市场趋势并整理洞察",
        age: "3 小时前",
        glyph: "chart",
        color: "purple",
        sample: true,
        agent: "codex",
        model: "gpt-sol",
        project: "studio",
        pinned: true,
        messages: [
          { role: "user", text: "整理 AI 工具市场的分析框架。" },
          {
            role: "assistant",
            text: "这是一段示例对话。分析框架包括目标用户、主要场景、产品差异和付费意愿，具体数据将在接入执行引擎后研究。",
          },
        ],
      },
      {
        id: "sample-prompt",
        title: "优化文案提示词",
        description: "帮我优化这段产品介绍的提示词",
        age: "5 小时前",
        glyph: "document",
        color: "blue",
        sample: true,
        agent: "claude",
        model: "claude-sonnet",
        project: "creative",
        pinned: false,
        messages: [
          { role: "user", text: "帮我优化产品介绍的提示词。" },
          {
            role: "assistant",
            text: "这是一段示例对话。可以先明确受众、语气、关键信息和输出格式，再补充一个符合预期的例子。",
          },
        ],
      },
      {
        id: "sample-data",
        title: "数据分析任务",
        description: "分析用户行为数据，生成可读结论",
        age: "1 天前",
        glyph: "database",
        color: "green",
        sample: true,
        agent: "codex",
        model: "gpt-sol",
        project: "studio",
        pinned: false,
        messages: [
          { role: "user", text: "分析用户行为数据，先梳理需要的数据维度。" },
          {
            role: "assistant",
            text: "这是一段示例对话。建议从访问、激活、留存和转化四个维度开始，并为每个维度定义一致的统计口径。",
          },
        ],
      },
    ],
    schedules: [],
    selection: { project: null, agent: null, model: null },
    active: null,
    draft: "",
    preferences: { single: true, context: true },
  };
}
let state = seed();
try {
  const saved = JSON.parse(localStorage.getItem(key) || "null");
  if (
    saved &&
    Array.isArray(saved.projects) &&
    Array.isArray(saved.sessions) &&
    saved.selection &&
    saved.preferences &&
    saved.sessions.every((s) => Array.isArray(s.messages))
  )
    state = { ...state, ...saved };
} catch {
  /* A corrupt or unavailable browser store falls back to the synthetic preview. */
}
let view = state.active ? "conversation" : "chat";
let recentFilter = "all";
let attachedFiles = [];
let popoverAnchor;
let toastTimer;
function persist() {
  try {
    localStorage.setItem(key, JSON.stringify(state));
  } catch {
    toast("浏览器存储不可用，本次修改仅在当前页面保留。");
  }
}
function toast(message) {
  clearTimeout(toastTimer);
  $("#toast").textContent = message;
  $("#toast").hidden = false;
  toastTimer = setTimeout(() => {
    $("#toast").hidden = true;
  }, 3500);
}
function currentSession() {
  return state.sessions.find((s) => s.id === state.active);
}
function closePopover() {
  $("#popover").hidden = true;
  $("#popover").replaceChildren();
  document
    .querySelectorAll("[aria-expanded=true]")
    .forEach((el) => el.setAttribute("aria-expanded", "false"));
}
function closeSidebar() {
  const restoreFocus =
    window.innerWidth <= 680 && $(".sidebar").contains(document.activeElement);
  $(".sidebar").classList.remove("open");
  $(".nav-scrim")?.classList.remove("visible");
  syncNavigation();
  if (restoreFocus) $("[data-action=menu]").focus();
}
function syncNavigation() {
  const narrow = window.innerWidth <= 680;
  const open = narrow && $(".sidebar").classList.contains("open");
  $(".sidebar").inert = narrow && !open;
  $(".main-pane").inert = open;
  $(".recent-pane").inert = open;
  $("[data-action=menu]").setAttribute("aria-expanded", String(open));
}
function setView(next) {
  view = next;
  closePopover();
  closeSidebar();
  if (next === "chat") {
    state.active = null;
    persist();
  }
  render();
}
function render() {
  $("#home-view").hidden = view !== "chat";
  $("#conversation-view").hidden = view !== "conversation";
  $("#projects-view").hidden = view !== "projects";
  $("#schedules-view").hidden = view !== "schedules";
  $("#composer-area").hidden = !["chat", "conversation"].includes(view);
  const names = {
    chat: "新对话",
    conversation: "对话",
    projects: "项目管理",
    schedules: "定时任务",
  };
  $("#breadcrumb").innerHTML =
    `工作空间 <span>/</span> ${names[view] || "新对话"}`;
  document
    .querySelectorAll(".nav-item")
    .forEach((el) =>
      el.classList.toggle(
        "active",
        el.dataset.nav === (view === "conversation" ? "chat" : view),
      ),
    );
  $("#sidebar-projects").innerHTML = state.projects
    .map(
      (p) =>
        `<button class="project-row" data-project="${escape(p.id)}"><span class="project-dot"></span><span>${escape(p.name)}</span><small>${state.sessions.filter((s) => s.project === p.id).length}</small></button>`,
    )
    .join("");
  renderRecent();
  renderSelection();
  if (view === "conversation") renderConversation();
  if (view === "projects") renderProjects();
  if (view === "schedules") renderSchedules();
  $("#prompt").value = state.draft || "";
  hydrate();
}
function renderRecent() {
  const query = $("#recent-search").value.toLowerCase().trim();
  const sessions = state.sessions.filter(
    (s) =>
      (!query || `${s.title} ${s.description}`.toLowerCase().includes(query)) &&
      (recentFilter !== "pinned" || s.pinned),
  );
  $("#recent-count").textContent = `${sessions.length} 个任务`;
  $("#recent-list").innerHTML = sessions.length
    ? sessions
        .map(
          (s) =>
            `<article class="recent-card" tabindex="0" role="button" aria-label="打开${escape(s.title)}" data-session="${escape(s.id)}"><span class="task-icon ${escape(s.color || "peach")}">${icon(s.glyph || "document")}</span><div class="task-content"><div class="task-title">${escape(s.title)}</div><p class="task-description">${escape(s.description)}</p><div class="task-time">${escape(s.age || "刚刚")}${s.sample ? '<span class="sample-tag">示例</span>' : ""}${s.pinned ? '<span class="sample-tag">已收藏</span>' : ""}</div></div><button class="icon-button task-more" data-task-menu="${escape(s.id)}" aria-label="${escape(s.title)}的更多操作">${icon("more")}</button></article>`,
        )
        .join("")
    : '<p class="result-empty">没有找到匹配的任务</p>';
}
function renderSelection() {
  const { project, agent, model } = state.selection;
  const selectedAgent = agents.find((a) => a.id === agent);
  $("#project-label").textContent =
    state.projects.find((p) => p.id === project)?.name || "选择项目";
  $("#agent-label").textContent = selectedAgent?.name || "选择 Agent";
  $("#model-label").textContent =
    models.find((m) => m.id === model)?.name || "选择模型";
  $("#selection-status").hidden = view !== "conversation";
  $("#selection-status").innerHTML =
    `<span class="small-dot"></span><span>${escape(selectedAgent?.name || "尚未选择 Agent")} · ${state.preferences.single ? "单 Agent 模式" : "协作模式"}预览</span><span>执行引擎未连接</span>`;
  if (window.AgentStudioRuntime?.ready) $("#selection-status").lastElementChild.textContent = "本地引擎就绪 · 对话适配待接入";
}
function renderConversation() {
  const session = currentSession();
  if (!session) {
    setView("chat");
    return;
  }
  $("#conversation-title").textContent = session.title;
  $("#messages").innerHTML = session.messages
    .map((m) =>
      m.role === "event"
        ? `<div class="message event">${escape(m.text)}</div>`
        : `<div class="message ${m.role === "user" ? "user" : "assistant"}">${m.role === "assistant" ? `<div class="message-label">${icon("sparkles")} ${escape(m.agent || agents.find((a) => a.id === session.agent)?.name || "Agent Studio")} <span>· ${session.sample ? "示例对话" : "界面演示"}</span></div>` : ""}${escape(m.text)}${m.files?.length ? `<div class="message-label">${icon("paperclip")}${m.files.map(escape).join("、")}</div>` : ""}</div>`,
    )
    .join("");
}
function openSession(id) {
  const session = state.sessions.find((s) => s.id === id);
  if (!session) return;
  state.active = id;
  state.selection = {
    project: session.project,
    agent: session.agent,
    model: session.model,
  };
  persist();
  setView("conversation");
}
function renderProjects() {
  $("#projects-view").innerHTML =
    `<div class="page-title"><div><p class="eyebrow">为每个想法，留一个位置</p><h1>我的项目</h1><p>把对话、灵感与工作放在一起。</p></div><button class="primary-button" data-action="new-project">${icon("plus")}新建项目</button></div><div class="project-grid">${state.projects.map((p) => `<article class="project-tile">${icon("folder")}<button class="icon-button project-delete" data-edit-project="${escape(p.id)}" aria-label="编辑${escape(p.name)}">${icon("sliders")}</button><h2>${escape(p.name)}</h2><p>${escape(p.description || "还没有项目描述")}</p><p style="margin-top:8px;font-size:9px">${escape(p.path || "未设置目录")}</p><button class="project-open" data-project="${escape(p.id)}">${state.sessions.filter((s) => s.project === p.id).length} 个对话 · 开始新对话 ${icon("arrow-up-right")}</button></article>`).join("")}</div>`;
}
function renderSchedules() {
  $("#schedules-view").innerHTML =
    `<div class="page-title"><div><p class="eyebrow">让重复的事，有自己的节奏</p><h1>定时任务</h1><p>安排下一次灵感与工作。</p></div><button class="primary-button" data-action="new-schedule">${icon("plus")}新建任务</button></div>${state.schedules.length ? state.schedules.map((s) => `<article class="schedule-row">${icon("clock")}<div><h2>${escape(s.name)}</h2><p>每天 ${escape(s.time)} · 草稿，尚未启用</p></div><button class="icon-button" data-remove-schedule="${escape(s.id)}" aria-label="移除任务草稿">${icon("trash")}</button></article>`).join("") : `<div class="empty-state">${icon("clock")}<strong>留一点时间给重要的事</strong><p>每天整理资讯，或定期回顾项目。先创建一份任务草稿。</p><button class="primary-button" data-action="new-schedule">创建任务草稿</button></div>`}`;
}
function modal(title, description, body) {
  closePopover();
  $("#dialog-content").innerHTML =
    `<div class="dialog-top"><h2>${escape(title)}</h2><button class="icon-button" data-action="close-dialog" aria-label="关闭弹窗">${icon("close")}</button></div><p class="dialog-description">${escape(description)}</p>${body}`;
  if (!$("#dialog").open) $("#dialog").showModal();
}
function positionPopover(anchor) {
  popoverAnchor = anchor;
  const rect = anchor.getBoundingClientRect();
  const popup = $("#popover");
  const width = Math.min(310, window.innerWidth - 24);
  popup.style.width = `${width}px`;
  popup.style.left = `${Math.max(12, Math.min(rect.left, window.innerWidth - width - 12))}px`;
  const height = popup.getBoundingClientRect().height;
  popup.style.top = `${rect.top > height + 14 ? rect.top - height - 10 : Math.min(rect.bottom + 8, window.innerHeight - height - 12)}px`;
}
function showPicker(kind, anchor) {
  if (
    !$("#popover").hidden &&
    anchor.getAttribute("aria-expanded") === "true"
  ) {
    closePopover();
    return;
  }
  closePopover();
  anchor.setAttribute("aria-expanded", "true");
  let content;
  if (kind === "project") {
    content = `<div class="popover-heading">选择项目<span class="language-label">${state.projects.length} 个项目</span></div><button class="option-row ${!state.selection.project ? "selected" : ""}" data-select-project="">${icon("folder")}<span class="option-label"><strong>独立对话</strong><small>先聊聊，不关联项目</small></span></button>${state.projects.map((p) => `<button class="option-row ${state.selection.project === p.id ? "selected" : ""}" data-select-project="${escape(p.id)}">${icon("folder")}<span class="option-label"><strong>${escape(p.name)}</strong><small>${escape(p.description || p.path || "")}</small></span>${state.selection.project === p.id ? icon("check") : ""}</button>`).join("")}<button class="popover-action" data-action="new-project">${icon("plus")}新建项目</button>`;
  } else if (kind === "agent") {
    content = `<div class="popover-heading">选择 Agent<span class="language-label">${state.preferences.single ? "单 Agent 模式" : "协作模式"}</span></div>${agents.map((a) => `<button class="option-row ${state.selection.agent === a.id ? "selected" : ""}" data-select-agent="${a.id}">${icon(a.glyph)}<span class="option-label"><strong>${a.name}</strong><small>${a.subtitle}</small></span><span class="option-state">${state.selection.agent === a.id ? "已选中" : "未启用"}</span></button>`).join("")}<p class="popover-note">界面演示保留当前消息与草稿。跨 Agent 上下文交接及进程关闭将在执行层接入后实现。</p>`;
  } else {
    const visibleModels = models.filter(
      (m) =>
        !m.agent ||
        !state.selection.agent ||
        m.agent === state.selection.agent ||
        state.selection.agent === "pi",
    );
    content = `<div class="popover-heading">选择模型<button class="icon-button" data-action="magpie" aria-label="Magpie 模型来源">${icon("link")}</button></div>${visibleModels.map((m) => `<button class="option-row ${state.selection.model === m.id ? "selected" : ""}" data-select-model="${m.id}">${icon("cube")}<span class="option-label"><strong>${m.name}</strong><small>${m.provider}</small></span>${state.selection.model === m.id ? icon("check") : ""}</button>`).join("")}<button class="popover-action" data-action="magpie">${icon("plus")}从 Magpie 获取更多模型</button><p class="popover-note">这里展示示例目录；可用模型将以后端返回的 Agent 能力为准。</p>`;
  }
  $("#popover").innerHTML = content;
  $("#popover").hidden = false;
  positionPopover(anchor);
}
function updateSelection(kind, value) {
  const before = { ...state.selection };
  state.selection[kind] = value || null;
  if (
    kind === "agent" &&
    models.find((m) => m.id === state.selection.model)?.agent &&
    models.find((m) => m.id === state.selection.model)?.agent !== value
  )
    state.selection.model = null;
  const session = currentSession();
  if (session) {
    Object.assign(session, state.selection);
    const name =
      kind === "agent"
        ? agents.find((a) => a.id === value)?.name
        : kind === "model"
          ? models.find((m) => m.id === value)?.name
          : state.projects.find((p) => p.id === value)?.name || "独立对话";
    if (before[kind] !== state.selection[kind])
      session.messages.push({
        role: "event",
        text: `${kind === "agent" ? "Agent" : kind === "model" ? "模型" : "项目"}选择：${name} · 界面演示，消息与草稿保留`,
      });
  }
  persist();
  closePopover();
  renderSelection();
  if (session) renderConversation();
  $("#prompt").focus();
}
function projectDialog(id) {
  const project = state.projects.find((p) => p.id === id);
  if (project?.runtime) {
    modal("Lody 本地项目", "此目录已由本地引擎校验并登记。", `<div class="notice-box">${escape(project.path)}</div><p class="dialog-description">当前页面显示已登记项目的镜像。此阶段尚未接入项目重命名、移除及目录迁移。</p>`);
    return;
  }
  modal(
    project ? "编辑项目" : "新建项目",
    "给这个项目一个名字，让相关的想法和对话聚在一起。",
    `<form id="project-form" data-id="${escape(id || "")}"><label class="dialog-field">项目名称<input name="name" required maxlength="60" value="${escape(project?.name || "")}" placeholder="例如：我的新产品" autofocus /></label><label class="dialog-field">项目描述<input name="description" maxlength="150" value="${escape(project?.description || "")}" placeholder="想在这里完成什么？" /></label><label class="dialog-field">本地目录<input name="path" value="${escape(project?.path || "")}" maxlength="500" placeholder="例如：D:\\Projects\\my-product" /><small>预览只保存目录文字；正式接入后通过 Lody 选择并验证本地目录。</small></label><div class="dialog-actions"><button type="button" class="secondary-button" data-action="close-dialog">取消</button><button class="primary-button" type="submit">保存项目</button></div></form>`,
  );
}
function settingsDialog(preferences = false) {
  modal(
    preferences ? "对话偏好" : "工作空间设置",
    "先设定你希望的协作方式。这里的选择只用于界面预览。",
    `<div class="settings-row"><div>切换时只保留当前 Agent<small>后续执行层将先确认旧实例退出，再启动新实例。</small></div><button class="switch" role="switch" aria-checked="${state.preferences.single}" aria-label="只保留当前 Agent" data-toggle="single"></button></div><div class="settings-row"><div>切换时保留对话上下文<small>预览保留可见历史；跨 Agent 交接尚未接入。</small></div><button class="switch" role="switch" aria-checked="${state.preferences.context}" aria-label="保留上下文" data-toggle="context" disabled></button></div><button class="option-row" data-action="magpie">${icon("link")}<span class="option-label"><strong>Magpie 模型来源</strong><small>统一管理 Agent 可用模型</small></span>${icon("chevron")}</button><div class="notice-box">UI Preview 01 · 尚未连接 Lody 执行引擎。当前不启动 Agent、不发送模型请求，也不创建实际定时任务。</div>`,
  );
  if (window.AgentStudioRuntime) $("#dialog-content .notice-box").textContent = "Runtime 0.2 · 引擎状态与真实项目登记已接通。聊天、Agent／模型切换和 Magpie 尚在接入中，定时任务仍为草稿。";
}
function magpieDialog() {
  modal(
    "连接 Magpie",
    "让你的 Agent 使用同一个模型目录。",
    `<label class="dialog-field">本地网关<input value="http://127.0.0.1:3425" readonly aria-label="Magpie 本地网关示例" /><small>Lody 已有 Magpie 集成。正式接入将复用原有的本地确认和模型目录流程。</small></label><div class="notice-box">当前为来源设置预览，模型列表是示例数据。连接执行引擎后，才会读取 Magpie 新增的模型与 Agent 兼容能力。</div><div class="dialog-actions"><button class="primary-button" data-action="close-dialog">知道了</button></div>`,
  );
}
function contextDialog() {
  const session = currentSession();
  if (!session) return;
  modal(
    "对话上下文",
    "切换界面选择后，这段对话仍保留在同一个窗口。",
    `<div class="context-stat"><span>对话标识</span><strong>${escape(session.id.slice(0, 22))}</strong></div><div class="context-stat"><span>消息</span><strong>${session.messages.filter((m) => m.role !== "event").length} 条</strong></div><div class="context-stat"><span>切换记录</span><strong>${session.messages.filter((m) => m.role === "event").length} 条</strong></div><div class="context-stat"><span>当前选择</span><strong>${escape(agents.find((a) => a.id === state.selection.agent)?.name || "未选择")}</strong></div><div class="context-history">${session.messages
      .filter((m) => m.role === "event")
      .map((m) => `<p>${escape(m.text)}</p>`)
      .join(
        "",
      )}</div><div class="notice-box">此处验证的是 UI 历史保留。Agent 的原生会话、工具状态和交接摘要，仍需接入执行层后验证。</div>`,
  );
}
function searchDialog() {
  modal(
    "搜索对话",
    "找回之前的想法，接着往下聊。",
    `<label class="search-box">${icon("search")}<input id="global-search" autofocus placeholder="搜索标题或对话内容…" aria-label="搜索所有对话" /></label><div id="global-results"></div>`,
  );
  searchResults("");
}
function searchResults(query) {
  query = query.toLowerCase().trim();
  const found = state.sessions.filter((s) =>
    `${s.title} ${s.messages.map((m) => m.text).join(" ")}`
      .toLowerCase()
      .includes(query),
  );
  $("#global-results").innerHTML = found.length
    ? found
        .map(
          (s) =>
            `<button class="search-result" data-open-result="${escape(s.id)}"><strong>${escape(s.title)}</strong><small>${escape(s.description)}${s.sample ? " · 示例" : ""}</small></button>`,
        )
        .join("")
    : '<p class="result-empty">没有找到匹配的对话，试试其他关键词。</p>';
}
function newSchedule() {
  modal(
    "新建任务草稿",
    "把需要定期完成的工作记下来。",
    `<form id="schedule-form"><label class="dialog-field">任务名称<input name="name" required maxlength="60" placeholder="例如：回顾项目进展" /></label><label class="dialog-field">每天执行时间<input name="time" type="time" value="09:00" required /></label><label class="dialog-field">任务说明<textarea name="prompt" required maxlength="2000" placeholder="希望 Agent 帮你做什么？"></textarea></label><div class="notice-box">当前只保存界面草稿，不会安排自动执行或发送通知。</div><div class="dialog-actions"><button type="button" class="secondary-button" data-action="close-dialog">取消</button><button type="submit" class="primary-button">保存草稿</button></div></form>`,
  );
}
function taskMenu(id, anchor) {
  const session = state.sessions.find((s) => s.id === id);
  if (!session) return;
  closePopover();
  $("#popover").innerHTML =
    `<div class="popover-heading">${escape(session.title)}</div><button class="option-row" data-pin-session="${escape(id)}">${icon("star")}<span class="option-label"><strong>${session.pinned ? "取消收藏" : "收藏对话"}</strong></span></button><button class="option-row" data-rename-session="${escape(id)}">${icon("pencil")}<span class="option-label"><strong>重命名</strong></span></button>`;
  $("#popover").hidden = false;
  positionPopover(anchor);
}
const actions = {
  "new-project": () => projectDialog(),
  settings: () => settingsDialog(),
  preferences: () => settingsDialog(true),
  magpie: magpieDialog,
  "close-dialog": () => $("#dialog").close(),
  context: contextDialog,
  "new-schedule": newSchedule,
  attach: () => $("#file-input").click(),
  workspace: () =>
    modal(
      "Lody · 个人工作空间",
      "把自己的项目、对话与 Agent 放在一个地方。",
      '<div class="notice-box">这是一份本地 UI 原型，数据保存在当前浏览器。项目和对话为示例及你在预览中创建的内容。</div>',
    ),
  "preview-info": () =>
    modal(
      "Agent Studio · UI Preview 01",
      "基于 Lody 的第一版界面方向。",
      '<div class="notice-box">可预览项目管理、历史搜索、对话创建和 Agent／模型选择。当前不调用 Agent 或模型；切换仅演示界面中的消息与草稿保留。后续会接回 Lody 的真实执行、项目与 Magpie 能力。</div>',
    ),
  activity: () => {
    if (window.innerWidth <= 1000) searchDialog();
    else $("#recent-search").focus();
  },
  "explore-agents": () => showPicker("agent", $("[data-picker=agent]")),
  menu: () => {
    $(".sidebar").classList.toggle("open");
    $(".nav-scrim").classList.toggle("visible");
    syncNavigation();
    if ($(".sidebar").classList.contains("open")) $(".brand").focus();
  },
};
document.addEventListener("click", (event) => {
  const target = event.target.closest("button,a,[data-session]");
  if (!target) {
    if (!event.target.closest("#popover")) closePopover();
    return;
  }
  if (target.matches(".brand")) {
    event.preventDefault();
    setView("chat");
    return;
  }
  if (target.dataset.taskMenu) {
    taskMenu(target.dataset.taskMenu, target);
    return;
  }
  if (target.dataset.session) {
    openSession(target.dataset.session);
    return;
  }
  if (target.dataset.picker) {
    showPicker(target.dataset.picker, target);
    return;
  }
  if (target.dataset.action) {
    actions[target.dataset.action]?.();
    return;
  }
  if (target.dataset.nav) {
    target.dataset.nav === "search"
      ? searchDialog()
      : setView(target.dataset.nav);
    return;
  }
  if (target.dataset.prompt) {
    setView("chat");
    state.draft = target.dataset.prompt;
    $("#prompt").value = state.draft;
    persist();
    $("#prompt").focus();
    return;
  }
  if ("selectProject" in target.dataset) {
    updateSelection("project", target.dataset.selectProject);
    return;
  }
  if (target.dataset.selectAgent) {
    updateSelection("agent", target.dataset.selectAgent);
    return;
  }
  if (target.dataset.selectModel) {
    updateSelection("model", target.dataset.selectModel);
    return;
  }
  if (target.dataset.project) {
    setView("chat");
    updateSelection("project", target.dataset.project);
    return;
  }
  if (target.dataset.editProject) {
    projectDialog(target.dataset.editProject);
    return;
  }
  if (target.dataset.filter) {
    recentFilter = target.dataset.filter;
    document
      .querySelectorAll("[data-filter]")
      .forEach((el) => el.classList.toggle("selected", el === target));
    renderRecent();
    return;
  }
  if (target.dataset.openResult) {
    $("#dialog").close();
    openSession(target.dataset.openResult);
    return;
  }
  if (target.dataset.toggle) {
    const pref = target.dataset.toggle;
    state.preferences[pref] = !state.preferences[pref];
    target.setAttribute("aria-checked", String(state.preferences[pref]));
    persist();
    renderSelection();
    return;
  }
  if (target.dataset.pinSession) {
    const s = state.sessions.find((s) => s.id === target.dataset.pinSession);
    if (s) s.pinned = !s.pinned;
    persist();
    closePopover();
    renderRecent();
    return;
  }
  if (target.dataset.renameSession) {
    const s = state.sessions.find((s) => s.id === target.dataset.renameSession);
    if (!s) return;
    modal(
      "重命名对话",
      "一个容易找到的名字。",
      `<form id="rename-form" data-id="${escape(s.id)}"><label class="dialog-field">对话名称<input name="name" value="${escape(s.title)}" required maxlength="80" /></label><div class="dialog-actions"><button class="primary-button" type="submit">保存</button></div></form>`,
    );
    return;
  }
  if (target.dataset.removeSchedule) {
    state.schedules = state.schedules.filter(
      (s) => s.id !== target.dataset.removeSchedule,
    );
    persist();
    renderSchedules();
    return;
  }
  if (target.dataset.removeAttachment) {
    attachedFiles.splice(Number(target.dataset.removeAttachment) - 1, 1);
    renderAttachments();
    return;
  }
  if (!target.closest("#popover")) closePopover();
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    closePopover();
    closeSidebar();
  }
  if ($("#dialog").open) return;
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    searchDialog();
  }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "n") {
    event.preventDefault();
    setView("chat");
    $("#prompt").focus();
  }
  if (
    event.key === "/" &&
    !["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement.tagName)
  ) {
    event.preventDefault();
    searchDialog();
  }
  if (
    (event.key === "Enter" || event.key === " ") &&
    event.target.matches(".recent-card")
  ) {
    event.preventDefault();
    openSession(event.target.dataset.session);
  }
});
$("#prompt").addEventListener("input", (event) => {
  state.draft = event.target.value;
  persist();
});
$("#prompt").addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    $("#composer-form").requestSubmit();
  }
});
$("#recent-search").addEventListener("input", renderRecent);
document.addEventListener("input", (event) => {
  if (event.target.id === "global-search") searchResults(event.target.value);
});
document.addEventListener("submit", (event) => {
  event.preventDefault();
  const form = event.target;
  if (form.id === "composer-form") {
    const text = state.draft.trim();
    if (!text && !attachedFiles.length) {
      $("#prompt").focus();
      return;
    }
    let session = currentSession();
    if (!session) {
      session = {
        id: crypto.randomUUID(),
        title: (text || attachedFiles[0].name).slice(0, 32),
        description: text.slice(0, 80),
        age: "刚刚",
        glyph: "document",
        color: "peach",
        ...state.selection,
        messages: [],
      };
      state.sessions.unshift(session);
      state.active = session.id;
    }
    session.messages.push({
      role: "user",
      text,
      files: attachedFiles.map((f) => f.name),
    });
    if (
      !session.messages.some((m) => m.role === "assistant" && !session.sample)
    )
      session.messages.push({
        role: "assistant",
        agent: "Agent Studio",
        text: "消息已保存在这个对话中。你可以继续输入，或切换 Agent 与模型来预览交互；聊天执行适配尚未接通，因此不会产生模型回复。",
      });
    state.draft = "";
    attachedFiles = [];
    persist();
    setView("conversation");
    renderAttachments();
    $("#prompt").focus();
    $("#conversation-view").scrollTop = $("#conversation-view").scrollHeight;
    return;
  }
  const data = new FormData(form);
  if (form.id === "project-form") {
    const name = String(data.get("name")).trim();
    if (!name) return;
    const fields = {
      name,
      description: String(data.get("description")).trim(),
      path: String(data.get("path")).trim(),
    };
    const existing = state.projects.find((p) => p.id === form.dataset.id);
    if (existing) Object.assign(existing, fields);
    else state.projects.push({ id: crypto.randomUUID(), ...fields });
    persist();
    $("#dialog").close();
    render();
    toast("项目已保存在界面预览中");
  }
  if (form.id === "schedule-form") {
    const name = String(data.get("name")).trim(),
      prompt = String(data.get("prompt")).trim();
    if (!name || !prompt) return;
    state.schedules.push({
      id: crypto.randomUUID(),
      name,
      time: String(data.get("time")),
      prompt,
    });
    persist();
    $("#dialog").close();
    setView("schedules");
    toast("任务草稿已保存，尚未启用执行");
  }
  if (form.id === "rename-form") {
    const s = state.sessions.find((s) => s.id === form.dataset.id);
    const name = String(data.get("name")).trim();
    if (s && name) s.title = name;
    persist();
    $("#dialog").close();
    render();
  }
});
function renderAttachments() {
  $("#attachments").innerHTML = attachedFiles
    .map(
      (f, i) =>
        `<div class="attachment-chip">${icon("paperclip")}<span>${escape(f.name)}</span><button class="icon-button" type="button" data-remove-attachment="${i + 1}" aria-label="移除${escape(f.name)}">${icon("close")}</button></div>`,
    )
    .join("");
}
$("#file-input").addEventListener("change", (event) => {
  attachedFiles.push(...Array.from(event.target.files));
  renderAttachments();
  event.target.value = "";
  toast("仅在预览中显示附件名称，不上传文件内容。");
});
$("#dialog").addEventListener("click", (event) => {
  if (event.target === $("#dialog")) {
    const rect = event.target.getBoundingClientRect();
    if (
      event.clientX < rect.left ||
      event.clientX > rect.right ||
      event.clientY < rect.top ||
      event.clientY > rect.bottom
    )
      event.target.close();
  }
});
window.addEventListener("resize", () => {
  syncNavigation();
  if (!$("#popover").hidden && popoverAnchor) positionPopover(popoverAnchor);
});
const scrim = document.createElement("div");
scrim.className = "nav-scrim";
scrim.addEventListener("click", closeSidebar);
document.body.append(scrim);
hydrate();
render();
syncNavigation();
window.addEventListener("agent-studio:runtime", renderSelection);
window.addEventListener("agent-studio:projects", ({ detail }) => {
  for (const project of detail) {
    const id = `lody:${project.workspaceId}:${project.id || project.path}`;
    const existing = state.projects.find((item) => item.id === id);
    const fields = { id, name: project.name, path: project.path, description: "Lody 本地引擎登记的项目", runtime: true };
    if (existing) Object.assign(existing, fields); else state.projects.push(fields);
  }
  persist();
  render();
});
