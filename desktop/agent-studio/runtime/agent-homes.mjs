import { mkdir, lstat, link, rename, rm, symlink, realpath, readFile, unlink } from 'node:fs/promises';
import { homedir, platform, userInfo } from 'node:os';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { writeState } from './atomic-state.mjs';

async function fileInfo(file) {
  try { return await lstat(file, { bigint: true }); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}
const fileIdentity = (info) => `${info.dev}:${info.ino}`;

// Link only configuration/authentication; history directories are always private.
export async function prepareAgentHomes(dataDir, isolatedNativeHome) {
  const nativeHome = isolatedNativeHome || homedir();
  const root = path.resolve(dataDir, 'desktop-agent-homes');
  await mkdir(root, { recursive: true });
  const record = path.join(root, 'linked-settings.json');
  const previous = await readFile(record, 'utf8').then(JSON.parse, (error) => {
    if (error.code !== 'ENOENT') throw error;
    return {};
  });
  const current = {};
  const bindings = {
    codex: ['config.toml', 'auth.json', 'AGENTS.md', 'skills', 'rules', 'plugins'],
    'qoder-cn': ['.auth', '.models', 'settings.json', 'mcp-router.json', 'skills', 'agents', 'plugins'],
    zcode: ['v2/config.json', 'v2/credentials.json', 'v2/provider_config.json', 'v2/setting.json', 'cli/config.json', 'cli/plugins', 'skills', 'agents'],
  };
  for (const [agent, entries] of Object.entries(bindings)) {
    const home = agent === 'zcode' ? path.join(root, agent, '.zcode') : path.join(root, agent);
    await mkdir(home, { recursive: true });
    const configuredHome = agent === 'codex' ? process.env.CODEX_HOME : agent === 'zcode' ? process.env.ZCODE_HOME : undefined;
    const sourceHome = !isolatedNativeHome && configuredHome && path.isAbsolute(configuredHome)
      ? configuredHome : path.join(nativeHome, '.' + agent);
    for (const entry of entries) {
      const source = path.join(sourceHome, entry);
      const target = path.join(home, entry);
      const key = agent + '/' + entry;
      const info = await fileInfo(source);
      if (!info) {
        const old = previous?.[key] ? await fileInfo(target) : undefined;
        if (old?.isFile() && fileIdentity(old) === previous[key]) await unlink(target);
        continue;
      }
      await mkdir(path.dirname(target), { recursive: true });
      if (info.isDirectory()) {
        try { await symlink(source, target, process.platform === 'win32' ? 'junction' : 'dir'); }
        catch (error) {
          if (error.code !== 'EEXIST' || await realpath(target) !== await realpath(source)) throw error;
        }
      } else if (info.isFile()) {
        const identity = fileIdentity(info);
        const old = await fileInfo(target);
        if (!old?.isFile() || fileIdentity(old) !== identity) {
          const temporary = target + '.' + randomUUID() + '.tmp';
          try { await link(source, temporary); await rename(temporary, target); }
          finally { await rm(temporary, { force: true }); }
        }
        const linked = await fileInfo(target);
        if (linked?.isFile()) current[key] = fileIdentity(linked);
      } else throw new Error('原生配置必须是普通文件或目录，请检查 Agent 配置路径');
    }
  }
  if (JSON.stringify(current) !== JSON.stringify(previous)) await writeState(record, JSON.stringify(current));
  const codex = path.join(root, 'codex');
  const config = JSON.parse(process.env.CODEX_CONFIG || '{}');
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('Codex 配置格式无效');
  // Changing the child home must not change the key of the linked native credential store.
  const credentialSecret = process.env.ZCODE_CREDENTIAL_SECRET?.trim() || `zcode-credential-fallback:${platform()}:${nativeHome}:${userInfo().username}`;
  return { CODEX_HOME: codex, CODEX_CONFIG: JSON.stringify({ ...config, sqlite_home: codex }), ZCODE_HOME: path.join(root, 'zcode', '.zcode'), ZCODE_DATA_BASE_DIR: path.join(root, 'zcode'), ZCODE_CREDENTIAL_SECRET: credentialSecret, LODY_DESKTOP_ISOLATED_HISTORY: '1' };
}
