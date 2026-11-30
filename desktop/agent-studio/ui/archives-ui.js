// Favorites, pins, rename overrides and deletion tombstones are view preferences.
// The old archive key is kept only until the engine acknowledges migration.
const ARCHIVE_KEY = "zettra-archived-sessions";
const FAVORITE_KEY = "zettra-favorite-sessions";
const PIN_KEY = "zettra-pinned-sessions";
const RENAME_KEY = "zettra-renamed-sessions";
const DELETE_KEY = "zettra-deleted-sessions";

const readIds = (key) => {
  try {
    const raw = localStorage.getItem(key);
    const rows = raw ? JSON.parse(raw) : [];
    return Array.isArray(rows) ? rows.filter((row) => typeof row === "string") : [];
  } catch { return []; }
};
const writeIds = (key, rows) => {
  try { localStorage.setItem(key, JSON.stringify(rows)); } catch { /* state stays session-scoped without storage */ }
};
const readMap = (key) => {
  try {
    const raw = localStorage.getItem(key);
    const rows = raw ? JSON.parse(raw) : {};
    return rows && typeof rows === "object" && !Array.isArray(rows) ? rows : {};
  } catch { return {}; }
};

const readLegacyArchives = () => {
  try {
    const raw = localStorage.getItem(ARCHIVE_KEY);
    const rows = raw ? JSON.parse(raw) : [];
    return Array.isArray(rows) ? rows : [];
  } catch { return []; }
};
const legacyId = (row) => typeof row === "string" ? row : typeof row?.id === "string" ? row.id : "";
const resolvedLegacy = new Set();
const legacyIds = () => new Set(readLegacyArchives().map(legacyId).filter((id) => id && !resolvedLegacy.has(id)));
const archivedRows = new Map(), pendingLegacy = new Map(), changing = new Set();
let archiveQueue = Promise.resolve(), loading = false, archiveError = "", ready = false, engineRevision = 0;
import { runtimeRequest as invokeArchive } from "./runtime-messages.js";
const notifyArchives = (detail) => window.dispatchEvent(new CustomEvent("zettra:archives", { detail }));

function queueArchive(action) {
  const work = archiveQueue.then(action);
  archiveQueue = work.catch(() => {});
  return work;
}

function acknowledgeLegacy(ids) {
  const confirmed = new Set(ids);
  if (!confirmed.size) return;
  for (const id of confirmed) { resolvedLegacy.add(id); pendingLegacy.delete(id); }
  const rows = readLegacyArchives();
  const remaining = rows.filter((row) => !confirmed.has(legacyId(row)));
  if (remaining.length !== rows.length) writeIds(ARCHIVE_KEY, remaining);
}

async function requestArchive(id, archived, legacy = false) {
  const receipt = await invokeArchive("chatArchive", { sessionId: id, archived, ...(legacy ? { legacy: true } : {}) });
  if (receipt?.sessionId !== id || typeof receipt.archived !== "boolean" || (!legacy && receipt.archived !== archived)) {
    throw new Error("引擎未确认归档状态，请重新读取后重试。");
  }
  return receipt.archived;
}

async function importLegacyArchives(sessions, current) {
  if (!current()) return sessions;
  const ids = legacyIds();
  const candidates = sessions.filter((session) => ids.has(session.id));
  pendingLegacy.clear();
  const confirmed = [], hidden = new Set();
  for (const session of candidates) {
    if (!current()) break;
    try {
      const archived = await requestArchive(session.id, true, true);
      if (!current()) break;
      confirmed.push(session.id);
      if (archived) { archivedRows.set(session.id, session); hidden.add(session.id); }
    } catch {
      if (current()) pendingLegacy.set(session.id, session);
    }
  }
  acknowledgeLegacy(confirmed);
  if (candidates.length && current()) notifyArchives({ hidden: [...hidden] });
  return sessions.filter((session) => !hidden.has(session.id));
}

async function changeArchive(id, archived, session) {
  if (changing.has(id)) return;
  changing.add(id);
  notifyArchives();
  try {
    await window.AgentStudioRuntime.ensureReady();
    const revision = engineRevision;
    await queueArchive(async () => {
      if (revision !== engineRevision) return;
      await requestArchive(id, archived);
      if (revision !== engineRevision) return;
      acknowledgeLegacy([id]);
      if (archived) archivedRows.set(id, session); else archivedRows.delete(id);
      archiveError = "";
      notifyArchives({ id, archived });
    });
  } catch (error) {
    archiveError = String(error);
    throw error;
  } finally {
    changing.delete(id);
    notifyArchives();
  }
}

window.addEventListener("agent-studio:runtime", ({ detail }) => {
  if (ready && detail.state !== "ready") {
    engineRevision++;
    archivedRows.clear();
    pendingLegacy.clear();
    resolvedLegacy.clear();
    archiveError = "";
  }
  ready = detail.state === "ready";
});

const escape = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]));

// Zettra destructive confirmation: a small alert dialog sharing the settings
// panel's surface language. Resolves true only on the explicit delete button.
const confirmModal = ({ title, body, confirmLabel }) => new Promise((resolve) => {
  const overlay = document.createElement("div");
  overlay.className = "confirm-overlay";
  overlay.innerHTML = `<div class="confirm-panel" role="alertdialog" aria-modal="true" aria-label="${escape(title)}"><h2>${escape(title)}</h2><p>${escape(body)}</p><div class="confirm-actions"><button type="button" class="secondary-button" data-confirm-cancel>取消</button><button type="button" class="danger-button" data-confirm-delete>${escape(confirmLabel)}</button></div></div>`;
  const settle = (value) => { overlay.remove(); window.removeEventListener("keydown", onKey, true); resolve(value); };
  const onKey = (event) => { if (event.key === "Escape") { event.stopPropagation(); settle(false); } };
  overlay.addEventListener("click", (event) => {
    if (event.target === overlay) settle(false);
    if (event.target.closest("[data-confirm-cancel]")) settle(false);
    if (event.target.closest("[data-confirm-delete]")) settle(true);
  });
  window.addEventListener("keydown", onKey, true);
  document.body.append(overlay);
  overlay.querySelector("[data-confirm-cancel]").focus();
});

const toggleId = (key, id) => {
  const rows = readIds(key).filter((row) => row !== id);
  if (rows.length === readIds(key).length) rows.push(id);
  writeIds(key, rows);
};

const AgentStudioArchives = {
  legacyIds,
  list() {
    const rows = new Map([...pendingLegacy, ...archivedRows]);
    const names = readMap(RENAME_KEY);
    return [...rows.values()].map((row) => ({ ...row, title: names[row.id] || row.title || "Agent 对话",
      pending: pendingLegacy.has(row.id), changing: changing.has(row.id) }))
      .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
  },
  status: () => ({ loading, error: archiveError }),
  migrate: (sessions, current) => legacyIds().size
    ? queueArchive(() => importLegacyArchives(sessions, current)) : sessions,
  async refresh() {
    if (loading) return;
    loading = true; archiveError = ""; notifyArchives();
    try {
      await window.AgentStudioRuntime.ensureReady();
      const revision = engineRevision;
      const current = () => revision === engineRevision;
      await queueArchive(async () => {
        if (!current()) return;
        if (legacyIds().size) await importLegacyArchives(await invokeArchive("chatList"), current);
        if (!current()) return;
        const rows = await invokeArchive("chatList", { archived: true });
        if (!current()) return;
        archivedRows.clear();
        for (const row of rows) archivedRows.set(row.id, row);
        const ids = legacyIds();
        acknowledgeLegacy(rows.filter((row) => ids.has(row.id)).map((row) => row.id));
      });
    } catch (error) { archiveError = String(error); }
    finally { loading = false; notifyArchives(); }
  },
  archive: (session) => session && changeArchive(session.id, true, session),
  restore: (id) => changeArchive(id, false),
};

const AgentStudioSessionState = {
  favorites: () => readIds(FAVORITE_KEY),
  isFavorite: (id) => readIds(FAVORITE_KEY).includes(id),
  toggleFavorite: (id) => { toggleId(FAVORITE_KEY, id); window.dispatchEvent(new CustomEvent("zettra:sessions")); },
  pins: () => readIds(PIN_KEY),
  isPinned: (id) => readIds(PIN_KEY).includes(id),
  togglePin: (id) => { toggleId(PIN_KEY, id); window.dispatchEvent(new CustomEvent("zettra:sessions")); },
  renameOf: (id) => readMap(RENAME_KEY)[id] || "",
  rename: (id, title) => {
    const map = readMap(RENAME_KEY);
    if (title && title.trim()) map[id] = title.trim(); else delete map[id];
    try { localStorage.setItem(RENAME_KEY, JSON.stringify(map)); } catch { /* rename stays session-scoped without storage */ }
    window.dispatchEvent(new CustomEvent("zettra:sessions"));
  },
  deleted: () => readIds(DELETE_KEY),
  isDeleted: (id) => readIds(DELETE_KEY).includes(id),
  restoreDeleted: (id) => {
    writeIds(DELETE_KEY, readIds(DELETE_KEY).filter((row) => row !== id));
    window.dispatchEvent(new CustomEvent("zettra:sessions"));
  },
  confirmDelete: (session) => confirmModal({
    title: `删除对话「${session?.title || "Agent 对话"}」？`,
    body: "对话与内容将从本机删除，此操作不可恢复。",
    confirmLabel: "删除",
  }),
  confirmDiscardFork: () => confirmModal({
    title: "放弃未完成的分叉？",
    body: "引擎会先核对回执。已完整保存的分叉可继续打开，确定未完成的目标将被清理。原对话保留。",
    confirmLabel: "放弃分叉",
  }),
  delete: (id) => {
    writeIds(DELETE_KEY, [...readIds(DELETE_KEY).filter((row) => row !== id), id]);
    // deletions subsume the other per-session marks
    for (const key of [FAVORITE_KEY, PIN_KEY]) writeIds(key, readIds(key).filter((row) => row !== id));
    const map = readMap(RENAME_KEY); delete map[id];
    try { localStorage.setItem(RENAME_KEY, JSON.stringify(map)); } catch { /* ignore */ }
    window.dispatchEvent(new CustomEvent("zettra:sessions"));
  },
};
window.AgentStudioArchives = AgentStudioArchives;
window.AgentStudioSessionState = AgentStudioSessionState;
