import { mkdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { writeState } from './atomic-state.mjs';

export const validTaskContext = (text) => typeof text === 'string' && text.length <= 2000;

export class TaskContext {
  constructor(dataDir) {
    this.directory = path.join(dataDir, 'desktop-task-context');
    this.queue = Promise.resolve();
  }

  file(sessionId) {
    if (typeof sessionId !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u.test(sessionId)) {
      throw new Error('对话标识无效');
    }
    return path.join(this.directory, sessionId + '.json');
  }

  async load(sessionId) {
    let raw;
    try { raw = await readFile(this.file(sessionId), 'utf8'); }
    catch (error) {
      if (error.code === 'ENOENT') return { revision: 0, text: '' };
      throw error;
    }
    if (Buffer.byteLength(raw) > 16384) throw new Error('任务约定文件过大');
    const value = JSON.parse(raw);
    if (!Number.isSafeInteger(value?.revision) || value.revision < 1 || !validTaskContext(value.text)) {
      throw new Error('任务约定文件无效');
    }
    return value;
  }

  async get(sessionId) {
    await this.queue;
    return this.load(sessionId);
  }

  save(sessionId, expectedRevision, text, seed = false) {
    if (!validTaskContext(text) || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
      throw new Error('任务约定最多 2000 字符');
    }
    const work = this.queue.then(async () => {
      const previous = await this.load(sessionId);
      if (previous.revision && (seed || previous.text === text)) return previous;
      if (previous.revision !== expectedRevision || previous.revision >= Number.MAX_SAFE_INTEGER) {
        throw new Error('任务约定已更新，请重新打开后保存');
      }
      const current = { revision: previous.revision + 1, text };
      await mkdir(this.directory, { recursive: true });
      await writeState(this.file(sessionId), JSON.stringify(current));
      return current;
    });
    this.queue = work.catch(() => {});
    return work;
  }

  remove(sessionId) {
    const work = this.queue.then(() => rm(this.file(sessionId), { force: true }));
    this.queue = work.catch(() => {});
    return work;
  }
}
