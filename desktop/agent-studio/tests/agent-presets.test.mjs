import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, readdir, realpath, rename, unlink, rm } from "node:fs/promises";
import path from "node:path";
import { platform, userInfo } from 'node:os';
import { createHash, createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { assertAmd64Executable, preferredAgentConfig, sha256 } from "../runtime/agent-presets.mjs";
import { prepareAgentHomes } from '../runtime/agent-homes.mjs';
await mkdir(path.resolve("runtime/state"), { recursive: true });

test('private homes share selected settings and auth without linking any conversation store', async () => {
  const root = await mkdtemp(path.resolve('runtime/state/homes-unit-'));
  try {
    const native = path.join(root, 'native'); const data = path.join(root, 'owned');
    for (const dir of ['.codex/skills', '.codex/sessions', '.qoder-cn/.auth', '.qoder-cn/projects', '.zcode/cli/rollout']) await mkdir(path.join(native, dir), { recursive: true });
    await writeFile(path.join(native, '.codex/config.toml'), 'model = "fixture"');
    await writeFile(path.join(native, '.codex/auth.json'), '{"fixture":true}');
    await writeFile(path.join(native, '.codex/sessions/native.jsonl'), 'NATIVE_HISTORY');
    const env = await prepareAgentHomes(data, native);
    const nativeSecret = process.env.ZCODE_CREDENTIAL_SECRET?.trim() || `zcode-credential-fallback:${platform()}:${native}:${userInfo().username}`;
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', createHash('sha256').update(nativeSecret).digest(), iv);
    const ciphertext = Buffer.concat([cipher.update('SYNTHETIC_AUTH'), cipher.final()]);
    const decipher = createDecipheriv('aes-256-gcm', createHash('sha256').update(env.ZCODE_CREDENTIAL_SECRET).digest(), iv);
    decipher.setAuthTag(cipher.getAuthTag());
    assert.equal(Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString(), 'SYNTHETIC_AUTH');
    await prepareAgentHomes(data, native);
    assert.equal(await readFile(path.join(env.CODEX_HOME, 'config.toml'), 'utf8'), 'model = "fixture"');
    const configPath = path.join(native, '.codex/config.toml');
    await writeFile(configPath + '.new', 'model = "new-account-model"');
    await rename(configPath + '.new', configPath);
    await prepareAgentHomes(data, native);
    assert.equal(await readFile(path.join(env.CODEX_HOME, 'config.toml'), 'utf8'), 'model = "new-account-model"');
    await unlink(configPath);
    await prepareAgentHomes(data, native);
    await assert.rejects(readFile(path.join(env.CODEX_HOME, 'config.toml')), { code: 'ENOENT' });
    assert.equal(await realpath(path.join(env.CODEX_HOME, 'skills')), await realpath(path.join(native, '.codex/skills')));
    assert.equal(await realpath(path.join(data, 'desktop-agent-homes/qoder-cn/.auth')), await realpath(path.join(native, '.qoder-cn/.auth')));
    assert.ok(!(await readdir(env.CODEX_HOME)).includes('sessions'));
    assert.ok(!(await readdir(path.join(data, 'desktop-agent-homes/qoder-cn'))).includes('projects'));
    await mkdir(path.join(env.CODEX_HOME, 'sessions'));
    await writeFile(path.join(env.CODEX_HOME, 'sessions/app.jsonl'), 'APP_HISTORY');
    assert.deepEqual(await readdir(path.join(native, '.codex/sessions')), ['native.jsonl']);
    assert.equal(await readFile(path.join(native, '.codex/sessions/native.jsonl'), 'utf8'), 'NATIVE_HISTORY');
    assert.equal(env.LODY_DESKTOP_ISOLATED_HISTORY, '1');
    assert.equal(JSON.parse(env.CODEX_CONFIG).sqlite_home, env.CODEX_HOME);
    assert.equal(path.basename(env.ZCODE_HOME), '.zcode');
    assert.equal(path.dirname(env.ZCODE_HOME), env.ZCODE_DATA_BASE_DIR);
    await mkdir(path.join(env.ZCODE_HOME, 'cli/rollout'), { recursive: true });
    await writeFile(path.join(env.ZCODE_HOME, 'cli/rollout/app.jsonl'), 'APP_HISTORY');
    assert.deepEqual(await readdir(path.join(native, '.zcode/cli/rollout')), []);
  } finally { assert.ok(root.startsWith(path.resolve('runtime/state') + path.sep)); await rm(root, { recursive: true, force: true }); }
});

test("native CLI admission rejects wrong-architecture or truncated PE files", async () => {
  const root = await mkdtemp(path.resolve("runtime/state/preset-unit-"));
  try {
    const file = path.join(root, "agent.exe");
    const pe = Buffer.alloc(128);
    pe.write("MZ"); pe.writeUInt32LE(64, 60); pe.write("PE\0\0", 64); pe.writeUInt16LE(0xaa64, 68);
    await writeFile(file, pe);
    await assert.rejects(assertAmd64Executable(file), /x64/);
    pe.writeUInt16LE(0x8664, 68); await writeFile(file, pe);
    await assertAmd64Executable(file);
    await writeFile(file, pe.subarray(0, 65)); await assert.rejects(assertAmd64Executable(file), /x64/);
    await writeFile(file, "abc");
    assert.equal(await sha256(file), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    await assert.rejects(assertAmd64Executable(file), /有效/);
  } finally { assert.ok(root.startsWith(`${path.resolve("runtime/state")}${path.sep}`)); await rm(root, { recursive: true, force: true }); }
});

test("presets reuse the existing backend and a manual default without shell quoting", async () => {
  const root = await mkdtemp(path.resolve("runtime/state/preset-unit-"));
  try {
    const runtimeDir = path.join(root, "运行 时");
    await mkdir(path.join(runtimeDir, "zcode-acp/dist"), { recursive: true });
    await writeFile(path.join(runtimeDir, "zcode-acp/dist/index.js"), "// fixture");
    const entry = path.join(root, "原程序 zcode.cjs"); await writeFile(entry, "// fixture");
    const config = await preferredAgentConfig({ preset: "zcode", executable: entry }, { dataDir: root, runtimeDir });
    assert.equal(config.env.ZCODE_BIN, entry);
    assert.equal(config.customAcp.command, path.join(runtimeDir, "node.exe"));
    assert.deepEqual(config.customAcp.args, [path.join(runtimeDir, "zcode-acp/dist/index.js")]);
    assert.equal(config.env.ZCODE_ACP_MODE, "build");
    assert.equal(config.env.ZCODE_ACP_REMOTE, "0");
    assert.equal((await preferredAgentConfig({ preset: "deepseek" }, { dataDir: root, runtimeDir })).agentType, "deepseek");
    await assert.rejects(preferredAgentConfig({ preset: "codex", executable: entry }, { dataDir: root, runtimeDir }), /程序路径/);
    const codex = path.join(root, '自定义 codex.exe');
    const binary = Buffer.alloc(80);
    binary.write('MZ'); binary.writeUInt32LE(64, 60); binary.write('PE\0\0', 64); binary.writeUInt16LE(0x8664, 68);
    await writeFile(codex, binary);
    assert.deepEqual((await preferredAgentConfig({ preset: 'codex', executable: codex }, { dataDir: root, runtimeDir })).runtimeOverrides, { codexPath: codex });
    await assert.rejects(preferredAgentConfig({ preset: "pi" }, { dataDir: root, runtimeDir }), /未知/);
  } finally { assert.ok(root.startsWith(`${path.resolve("runtime/state")}${path.sep}`)); await rm(root, { recursive: true, force: true }); }
});
