// Zettra dropdown menus for the composer. The native <select>
// elements stay in the DOM as the source of truth (options, value, disabled,
// change listeners all keep working); only the button and themed popup are
// interactive. A label would also activate the native WebView2 select.
function renderValue(select) {
  const pill = select.closest(".picker-select");
  if (!pill) return;
  const trigger = pill.querySelector(".picker-trigger");
  const label = trigger.querySelector(".picker-value");
  const option = select.selectedOptions[0];
  const agent = pill.querySelector("#agent-picker");
  if (agent) {
    const model = pill.querySelector("#model-picker");
    const connection = agent.selectedOptions[0];
    const agentLabel = connectionGroup(connection)?.label || connection?.textContent || "选择 Agent";
    const modelLabel = model.selectedOptions[0]?.textContent || "";
    trigger.querySelector(".picker-agent").textContent = agentLabel;
    label.textContent = modelLabel;
    label.hidden = !connection?.value;
    trigger.disabled = agent.disabled && model.disabled;
    trigger.title = [connection?.textContent || agentLabel, !label.hidden && modelLabel].filter(Boolean).join(" · ");
    trigger.setAttribute("aria-label", "选择 Agent 和模型 · " + trigger.title);
    const agentRow = pill.querySelector("[data-picker-agent]");
    if (agentRow) agentRow.querySelector(".picker-menu-row-value").textContent = agentLabel;
    return;
  }
  label.textContent = connectionGroup(option)?.label || option?.textContent || "";
  trigger.disabled = select.disabled;
  trigger.setAttribute("aria-label", [select.getAttribute("aria-label"), option?.textContent || label.textContent].filter(Boolean).join(" · "));
  pill.classList.toggle("picker-empty", !option || !option.value);
}

const effortLabels = new Map([
  ["", "默认"], ["none", "关闭"], ["minimal", "最少"], ["low", "低"],
  ["medium", "中"], ["high", "高"], ["xhigh", "极高"], ["max", "最大"], ["ultra", "超高"],
]);
function effortLabel(value) {
  return effortLabels.get(value) ?? value;
}

function addModelRefresh(menu) {
  const source = document.querySelector("#refresh-models");
  const button = document.createElement("button");
  button.type = "button";
  button.className = "picker-model-refresh";
  button.textContent = "刷新模型";
  button.disabled = source.disabled;
  button.addEventListener("click", () => source.dispatchEvent(new Event("click")));
  menu.append(button);
  const status = document.createElement("p");
  status.className = "picker-model-status";
  menu.append(status);
  syncModelRefresh(menu);
}

function syncModelRefresh(menu) {
  const button = menu.querySelector(".picker-model-refresh");
  if (!button) return;
  button.disabled = document.querySelector("#refresh-models").disabled;
  const status = menu.querySelector(".picker-model-status");
  status.textContent = document.querySelector("#model-status").dataset.pickerStatus || "";
  status.hidden = !status.textContent;
}

function openMenu(pill, menu) {
  pill.append(menu);
  pill.classList.add("picker-open");
  pill.querySelector(".picker-trigger").setAttribute("aria-expanded", "true");
}

const selectableItems = ":is(.picker-menu-item,.picker-menu-row):not([hidden]):not(:disabled)";

function navigateMenu(menu, event) {
  if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
  const { key, target } = event;
  const moving = key === "ArrowDown" || key === "ArrowUp";
  if (!moving && !["Home", "End"].includes(key)) return;
  const items = [...menu.querySelectorAll(selectableItems)];
  const index = items.indexOf(target);
  if (!items.length || (!moving && index < 0)) return;
  if (key === "ArrowDown" && target.matches(".picker-menu-search")) {
    const firstMatch = menu.querySelector(`.picker-menu-choices ${selectableItems}`);
    if (firstMatch) {
      event.preventDefault();
      firstMatch.focus();
      return;
    }
  }
  const last = items.length - 1;
  const next = key === "Home" ? 0 : key === "End" ? last
    : key === "ArrowDown" ? (index + 1) % items.length : index <= 0 ? last : index - 1;
  event.preventDefault();
  items[next].focus();
}

function connectionGroup(option) {
  const group = option?.parentElement;
  return group?.hasAttribute("data-connections") ? group : undefined;
}

function syncSelection(item, select) {
  const selectedOption = select.selectedOptions[0];
  const group = item.dataset.connections;
  const selected = group !== undefined ? connectionGroup(selectedOption)?.label === group : item.dataset.value === select.value;
  item.classList.toggle("selected", selected);
  item.setAttribute("aria-selected", String(selected));
  const marker = item.querySelector(".picker-menu-item-check");
  if (group !== undefined) marker.textContent = selected ? selectedOption.dataset.connection : "";
  marker.hidden = !selected;
}

function pickerItem(label, value) {
  const item = document.createElement("button");
  item.type = "button";
  item.className = "picker-menu-item";
  item.dataset.value = value;
  item.setAttribute("role", "option");
  const text = document.createElement("span");
  text.className = "picker-menu-item-label";
  text.textContent = label;
  text.title = label;
  const marker = document.createElement("span");
  marker.className = "picker-menu-item-check";
  marker.textContent = "✓";
  item.append(text, marker);
  return item;
}

function buildMenu(select, pill, opts = {}) {
  closeMenus();
  const group = Array.from(select.querySelectorAll("optgroup[data-connections]"))
    .find((node) => node.label === opts.connections);
  if (opts.connections && !group) opts = {};
  const menu = document.createElement("div");
  menu.className = "picker-menu";
  const isModelMenu = select.id === "model-picker";
  if (isModelMenu) menu.classList.add("picker-menu-model");
  if (select.id === "agent-picker") menu.classList.add("picker-menu-agents");
  menu.pickerSelect = select;
  menu.pickerOptions = opts;
  menu.addEventListener("keydown", (event) => navigateMenu(menu, event));
  if (opts.back || group) {
    const back = document.createElement("button");
    back.type = "button";
    back.className = "picker-menu-back";
    back.textContent = group ? `‹ ${group.label}` : "‹ 返回模型";
    if (group) back.setAttribute("aria-label", "返回 Agent 列表");
    back.addEventListener("click", (event) => {
      event.stopPropagation();
      if (group) buildMenu(select, pill, { ...opts, connections: undefined, focusedValue: `connections:${group.label}`, query: opts.parentQuery });
      else opts.back();
    });
    menu.append(back);
  }
  if (isModelMenu) {
    const agentRow = document.createElement("button");
    agentRow.type = "button";
    agentRow.className = "picker-menu-row picker-menu-agent";
    agentRow.dataset.pickerAgent = "";
    agentRow.innerHTML = '<span>Agent</span><span class="picker-menu-row-value"></span><span class="picker-menu-row-chevron" aria-hidden="true">›</span>';
    agentRow.querySelector(".picker-menu-row-value").textContent = pill.querySelector(".picker-agent").textContent;
    agentRow.addEventListener("click", (event) => {
      event.stopPropagation();
      openComposerPicker("agent", {
        query: menu.querySelector(".picker-menu-search").value,
        scrollTop: choices.scrollTop,
        focusAgent: true,
      });
    });
    menu.append(agentRow);
  }
  const choices = document.createElement("div");
  choices.className = "picker-menu-choices";
  choices.setAttribute("role", "listbox");
  choices.setAttribute("aria-label", group ? `${group.label} 的连接` : select.getAttribute("aria-label") || "选项");
  // Search is shared by the model menu and any long list.
  let focusTarget;
  if (isModelMenu || (group?.children.length ?? select.options.length) > 8) {
    const search = document.createElement("input");
    search.type = "search";
    search.className = "picker-menu-search";
    search.placeholder = isModelMenu ? "搜索模型…" : "搜索…";
    search.setAttribute("aria-label", isModelMenu ? "搜索模型" : "搜索选项");
    menu.append(search);
    search.value = opts.query || "";
    if (opts.focusSearch !== false) focusTarget = search;
    search.addEventListener("input", () => {
      const query = search.value.trim().toLowerCase();
      for (const item of choices.querySelectorAll(".picker-menu-item")) {
        item.hidden = Boolean(query) && ![item.dataset.value, item.textContent].some((value) => value.toLowerCase().includes(query));
      }
      for (const header of choices.querySelectorAll(".picker-menu-header")) {
        const siblings = [...choices.children].filter((el) => el.matches(".picker-menu-item") && el.dataset.group === header.dataset.group);
        header.hidden = query && siblings.every((el) => el.hidden);
      }
      empty.hidden = Boolean(choices.querySelector(".picker-menu-item:not([hidden])"));
    });
    search.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.isComposing && event.keyCode !== 229) {
        event.preventDefault();
        const first = menu.querySelector(".picker-menu-item:not([hidden]):not(:disabled)");
        if (first) first.click();
      }
    });
  }
  const groups = new Map();
  for (const node of (group || select).querySelectorAll("optgroup, option")) {
    if (node.tagName === "OPTGROUP") {
      if (node.hasAttribute("data-connections")) {
        const item = pickerItem(node.label, `connections:${node.label}`);
        item.dataset.connections = node.label;
        item.setAttribute("aria-haspopup", "listbox");
        item.disabled = !node.querySelector("option:not(:disabled)");
        const arrow = document.createElement("span");
        arrow.className = "picker-menu-row-chevron";
        arrow.setAttribute("aria-hidden", "true");
        arrow.textContent = "›";
        item.append(arrow);
        syncSelection(item, select);
        item.addEventListener("click", (event) => {
          event.stopPropagation();
          buildMenu(select, pill, { back: opts.back, connections: node.label, parentQuery: menu.querySelector(".picker-menu-search")?.value });
        });
        choices.append(item);
        continue;
      }
      const group = String(groups.size);
      groups.set(node, group);
      const header = document.createElement("div");
      header.className = "picker-menu-header";
      header.dataset.group = group;
      header.textContent = node.label;
      choices.append(header);
      continue;
    }
    const option = node;
    if (!group && connectionGroup(option)) continue;
    const label = group ? option.dataset.connection
      : opts.effort ? effortLabel(option.value) : option.textContent;
    const item = pickerItem(label, option.value);
    const presentationGroup = groups.get(option.parentElement);
    if (presentationGroup !== undefined) item.dataset.group = presentationGroup;
    item.disabled = option.disabled;
    syncSelection(item, select);
    item.addEventListener("click", () => {
      select.value = option.value;
      select.dispatchEvent(new Event("change", { bubbles: true }));
      renderValue(select);
      closeMenus(true);
    });
    choices.append(item);
  }
  menu.append(choices);
  const empty = document.createElement("p");
  empty.className = "picker-model-status";
  empty.setAttribute("role", "status");
  empty.textContent = "未找到匹配项";
  empty.hidden = true;
  menu.append(empty);
  menu.querySelector(".picker-menu-search")?.dispatchEvent(new Event("input"));
  if (isModelMenu) {
    const reasoning = document.createElement("button");
    reasoning.type = "button";
    reasoning.className = "picker-menu-row";
    reasoning.dataset.pickerReasoning = "";
    reasoning.innerHTML = '<span>推理等级</span><span class="picker-menu-row-value"></span><span class="picker-menu-row-chevron" aria-hidden="true">›</span>';
    reasoning.addEventListener("click", (event) => {
      event.stopPropagation();
      const effort = document.querySelector("#effort-select");
      if (!effort) return;
      const previous = { query: menu.querySelector(".picker-menu-search").value, scrollTop: choices.scrollTop, focusReasoning: true };
      buildMenu(effort, pill, { effort: true, back: () => buildMenu(select, pill, previous) });
    });
    menu.append(reasoning);
    syncReasoning(reasoning);
    addModelRefresh(menu);
  }
  if (select.id === "project-picker") {
    const manage = document.createElement("button");
    manage.type = "button";
    manage.className = "picker-menu-footer";
    manage.textContent = "管理工作区";
    manage.addEventListener("click", () => {
      closeMenus();
      window.AgentStudioRuntime.open("projects");
    });
    menu.append(manage);
  }
  openMenu(pill, menu);
  const scrollArea = isModelMenu ? choices : menu;
  scrollArea.scrollTop = opts.scrollTop || 0;
  if (opts.focusAgent || opts.focusReasoning || opts.focusedValue !== undefined) {
    const row = opts.focusAgent ? menu.querySelector("[data-picker-agent]")
      : opts.focusReasoning ? menu.querySelector("[data-picker-reasoning]:not([hidden])")
      : [...choices.querySelectorAll(selectableItems)].find((item) => item.dataset.value === opts.focusedValue);
    (row || menu.querySelector(".picker-menu-search") || pill.querySelector(".picker-trigger"))?.focus({ preventScroll: true });
  } else if (opts.focusSearch !== false) {
    (focusTarget || choices.querySelector(".picker-menu-item.selected:not(:disabled)") || choices.querySelector(selectableItems))?.focus();
  }
}

export function openComposerPicker(kind, modelOptions) {
  const pill = document.querySelector(".model-pill");
  const model = pill.querySelector("#model-picker");
  const openModels = () => {
    buildMenu(model, pill, modelOptions);
    document.dispatchEvent(new Event("zettra:model-picker-open"));
  };
  if (kind === "agent") buildMenu(pill.querySelector("#agent-picker"), pill, { back: openModels });
  else openModels();
}

function syncReasoning(row, effort = document.querySelector("#effort-select")) {
  row.hidden = !effort || effort.options.length <= 1;
  if (!row.hidden) row.querySelector(".picker-menu-row-value").textContent = effortLabel(effort.value);
  else if (document.activeElement === row) row.closest(".picker-menu").querySelector(".picker-menu-search")?.focus();
}

function closeMenus(restoreFocus = false) {
  for (const menu of document.querySelectorAll(".picker-menu")) menu.remove();
  for (const pill of document.querySelectorAll(".picker-select.picker-open")) {
    pill.classList.remove("picker-open");
    const trigger = pill.querySelector(".picker-trigger");
    trigger.setAttribute("aria-expanded", "false");
    if (restoreFocus) trigger.focus({ preventScroll: true });
  }
}

export function installPickerMenus() {
  const pills = document.querySelectorAll(".picker-select");
  for (const pill of pills) {
    const selects = [...pill.querySelectorAll(":scope > select")];
    const select = selects[0];
    if (!select || pill.dataset.pickerMenu) continue;
    pill.dataset.pickerMenu = "installed";
    const trigger = pill.querySelector(".picker-trigger");
    const refresh = () => renderValue(select);
    const sync = (source) => {
      refresh();
      const menu = pill.querySelector(".picker-menu");
      if (!menu) return;
      syncModelRefresh(menu);
      if (menu.pickerSelect === source) for (const item of menu.querySelectorAll(".picker-menu-item")) syncSelection(item, source);
    };
    refresh();
    for (const source of selects) {
      source.addEventListener("change", () => sync(source));
      source.addEventListener("zettra:picker-sync", () => sync(source));
      new MutationObserver(() => {
        sync(source);
        const menu = pill.querySelector(".picker-menu");
        if (menu?.pickerSelect !== source) return;
        const search = menu.querySelector(".picker-menu-search");
        const focused = menu.contains(document.activeElement) ? document.activeElement : null;
        buildMenu(source, pill, {
          ...menu.pickerOptions, query: search?.value, scrollTop: (menu.querySelector(".picker-menu-model > .picker-menu-choices") || menu).scrollTop,
          focusAgent: focused?.hasAttribute("data-picker-agent"),
          focusReasoning: focused?.hasAttribute("data-picker-reasoning"),
          focusSearch: Boolean(focused && focused === search), focusedValue: focused?.dataset.value,
        });
      }).observe(source, { childList: true });
    }
    // Reasoning chip beside the model name (hidden when no ladder exists).
    if (pill.classList.contains("model-pill")) {
      const chip = document.createElement("span");
      chip.className = "picker-effort";
      chip.hidden = true;
      const chevron = pill.querySelector(".picker-chevron");
      if (chevron) chevron.before(chip); else trigger.append(chip);
      const syncChip = () => {
        const effort = document.querySelector("#effort-select");
        const on = effort && effort.options.length > 1;
        chip.hidden = !on || !effort.value;
        if (on) chip.textContent = effortLabel(effort.value);
        const menu = pill.querySelector(".picker-menu");
        const reasoning = menu?.querySelector("[data-picker-reasoning]");
        if (reasoning) syncReasoning(reasoning, effort);
        else if (menu?.pickerOptions?.effort && menu.pickerSelect !== effort) {
          if (on) buildMenu(effort, pill, menu.pickerOptions);
          else menu.pickerOptions.back();
        }
      };
      syncChip();
      // The effort select is re-created whenever the agent/model config
      // re-renders, so observe the stable ancestor instead of holding a node.
      const host = document.querySelector("#thinking-controls");
      if (host) new MutationObserver(syncChip).observe(host, { childList: true, subtree: true });
      document.addEventListener("change", (event) => {
        if (event.target.id === "effort-select") syncChip();
      });
    }
    pill.addEventListener("click", (event) => {
      if (event.target !== pill && !trigger.contains(event.target)) return;
      if (trigger.disabled) return;
      if (pill.querySelector(".picker-menu")) { closeMenus(); return; }
      if (select.id === "model-picker") openComposerPicker("model");
      else buildMenu(select, pill);
    });
  }
  document.addEventListener("click", (event) => {
    if (!event.target.closest(".picker-select")) closeMenus();
  });
  document.addEventListener("focusin", (event) => {
    const open = document.querySelector(".picker-open");
    if (open && !open.contains(event.target)) closeMenus();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && document.querySelector(".picker-open")?.contains(event.target)) {
      event.preventDefault();
      closeMenus(true);
    } else if (event.key === "Escape") closeMenus();
  });
}
