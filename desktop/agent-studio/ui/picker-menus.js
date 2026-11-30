// Zettra dropdown menus for the composer. The native <select>
// elements stay in the DOM as the source of truth (options, value, disabled,
// change listeners all keep working); only the button and themed popup are
// interactive. A label would also activate the native WebView2 select.
//
// The model pill additionally carries a two-level cascade: clicking it first opens a
// two-row panel (模型 / 推理等级), and each row swaps the panel for that row's
// submenu. Rows point at hidden <select> elements via data-cascade JSON.
function renderValue(select) {
  const pill = select.closest(".picker-select");
  if (!pill) return;
  const trigger = pill.querySelector(".picker-trigger");
  const label = trigger.querySelector(".picker-value");
  const option = select.selectedOptions[0];
  label.textContent = connectionGroup(option)?.label || option?.textContent || "";
  trigger.disabled = select.disabled;
  trigger.setAttribute("aria-label", [select.getAttribute("aria-label"), option?.textContent || label.textContent].filter(Boolean).join(" · "));
  if (select.id === "agent-picker") trigger.title = option?.value ? option.textContent : "选择下一条消息使用的 Agent";
  pill.classList.toggle("picker-empty", !option || !option.value);
}

const effortLabels = new Map([
  ["", "默认"], ["none", "关闭"], ["minimal", "最少"], ["low", "低"],
  ["medium", "中"], ["high", "高"], ["xhigh", "极高"], ["max", "最大"], ["ultra", "超高"],
]);
function effortLabel(value) {
  return effortLabels.get(value) ?? value;
}

function addModelRefresh(menu, pill) {
  if (!pill.classList.contains("model-pill")) return;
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

const selectableItems = ".picker-menu-item:not([hidden]):not(:disabled), .picker-menu-row:not(:disabled)";

function navigateMenu(menu, event) {
  if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
  const { key, target } = event;
  const moving = key === "ArrowDown" || key === "ArrowUp";
  if (!moving && !["Home", "End"].includes(key)) return;
  const items = [...menu.querySelectorAll(selectableItems)];
  const index = items.indexOf(target);
  if (!items.length || (!moving && index < 0)) return;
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
  if (select.id === "agent-picker") menu.classList.add("picker-menu-agents");
  menu.pickerSelect = select;
  menu.pickerOptions = opts;
  menu.addEventListener("keydown", (event) => navigateMenu(menu, event));
  if (opts.back || group) {
    const back = document.createElement("button");
    back.type = "button";
    back.className = "picker-menu-back";
    back.textContent = group ? `‹ ${group.label}` : "‹ 模型与推理等级";
    if (group) back.setAttribute("aria-label", "返回 Agent 列表");
    back.addEventListener("click", (event) => {
      event.stopPropagation();
      if (group) buildMenu(select, pill, { focusedValue: `connections:${group.label}`, query: opts.parentQuery });
      else opts.back();
    });
    menu.append(back);
  }
  const choices = document.createElement("div");
  choices.setAttribute("role", "listbox");
  choices.setAttribute("aria-label", group ? `${group.label} 的连接` : select.getAttribute("aria-label") || "选项");
  // Search is shared by the model menu and any long list.
  let focusTarget;
  if ((group?.children.length ?? select.options.length) > 8 || opts.placeholder) {
    const search = document.createElement("input");
    search.type = "search";
    search.className = "picker-menu-search";
    search.placeholder = opts.placeholder || "搜索…";
    search.setAttribute("aria-label", "搜索选项");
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
          buildMenu(select, pill, { connections: node.label, parentQuery: menu.querySelector(".picker-menu-search")?.value });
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
  if (!opts.effort) addModelRefresh(menu, pill);
  openMenu(pill, menu);
  menu.scrollTop = opts.scrollTop || 0;
  if (opts.focusedValue !== undefined) {
    const row = [...choices.querySelectorAll(selectableItems)].find((item) => item.dataset.value === opts.focusedValue);
    (row || menu.querySelector(".picker-menu-search") || pill.querySelector(".picker-trigger"))?.focus({ preventScroll: true });
  } else if (opts.focusSearch !== false) {
    (focusTarget || choices.querySelector(".picker-menu-item.selected:not(:disabled)") || choices.querySelector(selectableItems))?.focus();
  }
}

// Cascade panel: one row per data-cascade entry. The 推理等级 row hides
// itself when the active agent exposes no effort ladder (single empty option).
function buildCascadeMenu(pill, select, focusSelect) {
  closeMenus();
  let rows;
  try { rows = JSON.parse(pill.dataset.cascade || "[]"); } catch { rows = []; }
  const menu = document.createElement("div");
  menu.className = "picker-menu picker-menu-cascade";
  menu.setAttribute("role", "group");
  menu.setAttribute("aria-label", "模型与推理等级");
  menu.addEventListener("keydown", (event) => navigateMenu(menu, event));
  menu.pickerCascade = true;
  for (const row of rows) {
    const target = row.select ? document.querySelector(row.select) : null;
    if (!target) continue;
    if (row.effort && target.options.length <= 1) continue;
    const item = document.createElement("button");
    item.type = "button";
    item.className = "picker-menu-row";
    item.dataset.menuTarget = target.id;
    const label = document.createElement("span");
    label.className = "picker-menu-row-label";
    label.textContent = row.label || "";
    const value = document.createElement("span");
    value.className = "picker-menu-row-value";
    if (row.effort) value.dataset.effortValue = "";
    value.textContent = row.effort
      ? effortLabel(target.value)
      : (target.closest(".picker-select")?.querySelector(".picker-value")?.textContent || "");
    const chevron = document.createElement("span");
    chevron.className = "picker-menu-row-chevron";
    chevron.textContent = "›";
    item.append(label, value, chevron);
    item.addEventListener("click", (event) => {
      // buildMenu swaps the panel in place; stop the click from bubbling to
      // the document closer, which would see a detached target (this row is
      // removed by the swap) and instantly close the fresh submenu.
      event.stopPropagation();
      buildMenu(target, pill, {
        placeholder: row.placeholder, effort: row.effort,
        back: () => buildCascadeMenu(pill, select, target.id),
      });
    });
    menu.append(item);
  }
  if (!menu.children.length) { buildMenu(select, pill); return; }
  openMenu(pill, menu);
  const rowsToFocus = [...menu.querySelectorAll(".picker-menu-row")];
  (rowsToFocus.find((row) => row.dataset.menuTarget === focusSelect) || rowsToFocus[0])?.focus({ preventScroll: true });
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
    const select = pill.querySelector("select");
    if (!select || pill.dataset.pickerMenu) continue;
    pill.dataset.pickerMenu = "installed";
    const trigger = pill.querySelector(".picker-trigger");
    const refresh = () => renderValue(select);
    const sync = () => {
      refresh();
      const menu = pill.querySelector(".picker-menu");
      if (!menu) return;
      syncModelRefresh(menu);
      if (menu.pickerCascade) {
        const row = menu.querySelector(".picker-menu-row-value");
        if (row) row.textContent = pill.querySelector(".picker-value").textContent;
      }
      if (menu.pickerSelect === select) for (const item of menu.querySelectorAll(".picker-menu-item")) syncSelection(item, select);
    };
    refresh();
    select.addEventListener("change", sync);
    select.addEventListener("zettra:picker-sync", sync);
    new MutationObserver(() => {
      sync();
      const menu = pill.querySelector(".picker-menu");
      if (menu?.pickerSelect !== select) return;
      const search = menu.querySelector(".picker-menu-search");
      const focused = menu.contains(document.activeElement) ? document.activeElement : null;
      buildMenu(select, pill, {
        ...menu.pickerOptions, query: search?.value, scrollTop: menu.scrollTop,
        focusSearch: Boolean(focused && focused === search), focusedValue: focused?.dataset.value,
      });
    }).observe(select, { childList: true });
    // Reasoning chip beside the model name (hidden when no ladder exists).
    if (pill.dataset.effortChip) {
      const chip = document.createElement("span");
      chip.className = "picker-effort";
      chip.hidden = true;
      const chevron = pill.querySelector(".picker-chevron");
      if (chevron) chevron.before(chip); else trigger.append(chip);
      const syncChip = () => {
        const effort = document.querySelector(pill.dataset.effortChip);
        const on = effort && effort.options.length > 1;
        chip.hidden = !on;
        if (on) chip.textContent = effortLabel(effort.value);
        const menu = pill.querySelector(".picker-menu");
        if (menu?.pickerCascade) {
          const effortValue = menu.querySelector("[data-effort-value]");
          if (Boolean(effortValue) !== Boolean(on)) buildCascadeMenu(pill, select);
          else if (on) effortValue.textContent = effortLabel(effort.value);
        } else if (menu?.pickerOptions?.effort && menu.pickerSelect !== effort) {
          if (on) buildMenu(effort, pill, menu.pickerOptions);
          else buildCascadeMenu(pill, select);
        }
      };
      syncChip();
      // The effort select is re-created whenever the agent/model config
      // re-renders, so observe the stable ancestor instead of holding a node.
      const host = document.querySelector("#thinking-controls");
      if (host) new MutationObserver(syncChip).observe(host, { childList: true, subtree: true });
      document.addEventListener("change", (event) => {
        if (event.target.id === pill.dataset.effortChip.slice(1)) syncChip();
      });
    }
    pill.addEventListener("click", (event) => {
      if (event.target !== pill && !trigger.contains(event.target)) return;
      if (select.disabled) return;
      if (pill.querySelector(".picker-menu")) { closeMenus(); return; }
      if (pill.dataset.cascade) buildCascadeMenu(pill, select);
      else buildMenu(select, pill);
      if (pill.classList.contains("model-pill")) document.dispatchEvent(new Event("zettra:model-picker-open"));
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
