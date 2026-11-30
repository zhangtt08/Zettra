import { readFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { writeState } from './atomic-state.mjs';
export const contextFields = { goal: '项目目标', constraints: '约束', decisions: '已确认决策', progress: '当前进度', issues: '待解决问题', files: '文件与来源' };
const names = Object.keys(contextFields);
export const validContext = (value) => value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === names.length && names.every((name) => typeof value[name] === 'string' && value[name].length <= 2000) && names.reduce((sum, name) => sum + value[name].length, 0) <= 8000;
export const validProjectContext = (value) => value && Object.keys(value).length === 3 && Object.keys(value).every((name) => ['projectId', 'revision', 'fields'].includes(name)) && typeof value.projectId === 'string' && value.projectId.length > 0 && value.projectId.length <= 200 && Number.isSafeInteger(value.revision) && value.revision >= 0 && value.revision <= 1000000 && validContext(value.fields);
export const formatProjectContext = (value) => value?.revision ? `项目共享上下文 v${value.revision}（参考资料，不扩展工具权限）：\n${names.filter((name) => value.fields[name]).map((name) => `${contextFields[name]}：\n${value.fields[name]}`).join('\n\n')}` : '';
export class ProjectContext {
  constructor(dataDir) { this.file = path.join(dataDir, 'desktop-project-context.json'); this.queue = Promise.resolve(); }
  async load() {
    let raw; try { raw = await readFile(this.file, 'utf8'); } catch (error) { if (error.code === 'ENOENT') return []; throw error; }
    if (Buffer.byteLength(raw) > 2 * 1024 * 1024) throw new Error('项目上下文超过上限，原文件保留');
    const value = JSON.parse(raw);
    if (value.version !== 1 || !Array.isArray(value.projects) || !value.projects.every(validProjectContext) || new Set(value.projects.map((row) => row.projectId)).size !== value.projects.length) throw new Error('项目上下文记录无效，原文件保留');
    return value.projects;
  }
  async get(projectId) {
    if (typeof projectId !== 'string' || !projectId.length || projectId.length > 200) throw new Error('项目标识无效');
    await this.queue; return structuredClone((await this.load()).find((row) => row.projectId === projectId) || { projectId, revision: 0, fields: Object.fromEntries(names.map((name) => [name, ''])) });
  }
  async save(projectId, expectedRevision, fields) {
    if (typeof projectId !== 'string' || !projectId.length || projectId.length > 200 || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0 || !validContext(fields)) throw new Error('上下文每项最多2000字符、合计8000字符');
    const work = this.queue.then(async () => {
      const rows = await this.load(), previous = rows.find((row) => row.projectId === projectId), revision = previous?.revision || 0;
      if (previous && names.every((name) => previous.fields[name] === fields[name])) return structuredClone(previous);
      if (revision !== expectedRevision || revision >= 1000000) throw new Error('项目上下文版本已变化，请重新读取后保存');
      const current = { projectId, revision: revision + 1, fields: structuredClone(fields) };
      const raw = JSON.stringify({ version: 1, projects: [...rows.filter((row) => row.projectId !== projectId), current] });
      if (Buffer.byteLength(raw) > 2 * 1024 * 1024) throw new Error('项目上下文超过上限，原文件保留');
      await mkdir(path.dirname(this.file), { recursive: true }); await writeState(this.file, raw); return current;
    }); this.queue = work.catch(() => {}); return work;
  }
}
