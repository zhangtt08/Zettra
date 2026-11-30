import { writeState } from './atomic-state.mjs';
import { readFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";

const kinds = new Set(["completed", "failed", "permission"]);
const validString = (value, max) => typeof value === "string" && value.length > 0 && value.length <= max;
export class TaskNotices {
  constructor({ dataDir, list, read, emit, now = Date.now }) {
    this.file = path.join(dataDir, "task-notices.json");
    this.listTasks = list; this.readSession = read; this.emit = emit; this.now = now;
    this.state = { notices: [], seen: [] }; this.queue = Promise.resolve(); this.generation = 0;
  }
  async load() {
    if (!this.loaded) this.loaded = (async () => {
      let raw;
      try { raw = await readFile(this.file, "utf8"); } catch (error) { if (error.code === "ENOENT") return; throw error; }
      if (Buffer.byteLength(raw) > 1024 * 1024) throw new Error("任务提醒数据过大");
      let value;
      try { value = JSON.parse(raw); } catch { throw new Error("任务提醒数据无效"); }
      if (!Array.isArray(value.notices) || value.notices.length > 100 || !Array.isArray(value.seen) || value.seen.length > 2048
        || !value.seen.every((id) => validString(id, 512)) || !value.notices.every((row) => row && validString(row.id, 512)
          && validString(row.title, 200) && validString(row.sessionId, 100) && kinds.has(row.kind)
          && Number.isSafeInteger(row.at) && row.at >= 0 && row.at <= 8640000000000000 && typeof row.read === "boolean")) throw new Error("任务提醒数据无效");
      this.state = { notices: value.notices.map(({ id, title, sessionId, kind, at, read }) => ({ id, title, sessionId, kind, at, read })), seen: value.seen };
    })();
    return this.loaded;
  }
  snapshot() { return { notices: structuredClone(this.state.notices), unread: this.state.notices.filter((row) => !row.read).length, ...(this.failed ? { error: "任务提醒暂时不可用，请检查磁盘空间或重新打开软件" } : {}) }; }
  update(change) {
    const work = this.queue.then(async () => {
      await this.load();
      const next = structuredClone(this.state);
      const notice = change(next);
      if (notice === false) return this.snapshot();
      await mkdir(path.dirname(this.file), { recursive: true });
      await writeState(this.file, JSON.stringify(next));
      this.state = next;
      const snapshot = this.snapshot();
      this.emit({ unread: snapshot.unread, ...(notice ? { notice } : {}) });
      return snapshot;
    });
    this.queue = work.catch(() => {});
    return work;
  }
  async request(payload) {
    if (!payload || !["list", "read"].includes(payload.action) || Object.keys(payload).some((key) => !["action", "id"].includes(key))
      || (payload.id !== undefined && !validString(payload.id, 512))) throw new Error("无效的提醒请求");
    await this.load();
    if (payload.action === "list") { await this.queue; return this.snapshot(); }
    return this.update((next) => { for (const row of next.notices) if (!payload.id || row.id === payload.id) row.read = true; });
  }
  async record(id, title, sessionId, kind, generation) {
    return this.update((next) => {
      if (generation !== this.generation || next.seen.includes(id)) return false;
      next.seen = [...next.seen, id].slice(-2048);
      if (!kind) return;
      const notice = { id, title: title.slice(0, 200) || "定时任务", sessionId, kind, at: this.now(), read: false };
      next.notices = [notice, ...next.notices].slice(0, 100);
      return notice;
    });
  }
  async tick() {
    if (this.inflight) return this.inflight;
    const generation = this.generation;
    this.inflight = (async () => {
      await this.load();
      const tasks = await this.listTasks();
      let hadReadError = false;
      for (const task of tasks) {
        if (generation !== this.generation) return;
        if (task.lastSessionHistoryBackend && task.lastSessionHistoryBackend !== "roost") continue;
        const sessionId = task.lastSessionId;
        if (!validString(sessionId, 100) || this.state.seen.includes(`${sessionId}:finished`)) continue;
        let read;
        try { read = await this.readSession(sessionId); } catch { hadReadError = true; continue; }
        if (generation !== this.generation) return;
        const turns = read.turns || [];
        const user = turns.find((turn) => turn.role === "user" && turn.scheduleRun?.scheduleId === task.scheduleId);
        if (!user) continue;
        const assistant = turns.find((turn) => turn.role === "assistant" && turn.userTurnId === user.id);
        const remaining = turns.slice(turns.indexOf(user) + 1);
        const nextUser = remaining.findIndex((turn) => turn.role === "user");
        const segment = nextUser < 0 ? remaining : remaining.slice(0, nextUser);
        const failed = user.status === "failed" || segment.some((turn) => turn.items?.some((item) => item.type === "system_notice" && item.name === "chat_failed"));
        if (user.status === "canceled") { await this.record(`${sessionId}:finished`, task.title, sessionId, null, generation); continue; }
        if (failed || assistant?.finished || assistant?.endedAt) {
          await this.record(`${sessionId}:finished`, task.title, sessionId, failed ? "failed" : "completed", generation);
          continue;
        }
        for (const item of assistant?.items || []) {
          const permission = item.permissionRequest;
          if (permission?.requestId && !permission.outcome) await this.record(`${sessionId}:permission:${permission.requestId}`, task.title, sessionId, "permission", generation);
        }
      }
      if (hadReadError) throw new Error("部分任务提醒未能读取");
    })().finally(() => { this.inflight = undefined; });
    return this.inflight;
  }
  start() {
    clearTimeout(this.timer);
    const generation = ++this.generation;
    const poll = async () => {
      if (generation !== this.generation) return;
      try { await this.tick(); const failed = this.failed; this.failed = false; if (failed && generation === this.generation) this.emit({ unread: this.snapshot().unread }); }
      catch { if (generation === this.generation) { if (!this.failed) this.emit({ unread: this.snapshot().unread, error: "任务提醒暂时不可用，请检查磁盘空间或重新打开软件" }); this.failed = true; } }
      if (generation === this.generation) this.timer = setTimeout(poll, 1500);
    };
    void this.load().then(() => { if (generation === this.generation) this.emit({ unread: this.snapshot().unread }); }).catch(() => {});
    this.timer = setTimeout(poll, 1500);
  }
  async stop() { ++this.generation; clearTimeout(this.timer); await this.queue; }
}
