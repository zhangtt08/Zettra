import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { access, mkdir, open, rename, rm } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { homedir } from "node:os";
import path from "node:path";

const exec = promisify(execFile);
export const QODER_ARTIFACT = Object.freeze({
  version: "1.1.78",
  url: "https://static.qoder.com.cn/qoder-cli-cn/releases/1.1.78/qoderclicn-windows-x64-legacy.zip",
  sha256: "c4296978a2c1da19e09371d37b1e3d69810719f99c4644bd11088231f294ba22",
  binarySha256: "aa3c799d4d4c4731478b8807fb3d76ef8742993c1bd9815c27097f5b5bfe24a1",
});
const exists = async (file) => { try { await access(file); return true; } catch (error) { if (["ENOENT", "EACCES"].includes(error.code)) return false; throw error; } };
const firstFile = async (files) => { for (const file of files.filter(Boolean)) if (await exists(file)) return file; return null; };

export async function sha256(file) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}
export async function assertAmd64Executable(file) {
  const handle = await open(file, "r");
  try {
    const header = Buffer.alloc(64);
    if ((await handle.read(header, 0, 64, 0)).bytesRead !== 64 || header.toString("ascii", 0, 2) !== "MZ") throw new Error("不是有效的 Windows 程序");
    const pe = Buffer.alloc(6);
    if ((await handle.read(pe, 0, 6, header.readUInt32LE(60))).bytesRead !== 6 || pe.toString("ascii", 0, 4) !== "PE\0\0" || pe.readUInt16LE(4) !== 0x8664) throw new Error("Agent 程序不是 Windows x64 版本，请选择与电脑匹配的 CLI");
  } finally { await handle.close(); }
}

async function installedZcode() {
  if (process.env.AGENT_STUDIO_NATIVE_HOME) {
    return firstFile([path.join(process.env.AGENT_STUDIO_NATIVE_HOME, 'Programs/ZCode/resources/glm/zcode.cjs')]);
  }
  const common = process.env.LOCALAPPDATA ? [path.join(process.env.LOCALAPPDATA, "Programs/ZCode/resources/glm/zcode.cjs")] : [];
  if (process.platform === "win32") {
    const result = await exec("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
      "Get-ItemProperty -Path 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*' -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -like 'ZCode*' } | ForEach-Object { $_.DisplayIcon }"], { windowsHide: true, timeout: 10000 });
    for (const icon of result.stdout.trim().split(/\r?\n/).filter(Boolean)) common.unshift(path.join(path.dirname(icon.replace(/,\d+$/, "").replace(/^"|"$/g, "")), "resources/glm/zcode.cjs"));
  }
  return firstFile(common);
}
export async function desktopAgentPresets({ dataDir, installedOnly = false }) {
  const zcode = await installedZcode().catch(() => null);
  const qoder = await firstFile([
    path.join(process.env.AGENT_STUDIO_NATIVE_HOME || homedir(), ".qoder-cn/bin/qoderclicn/qoderclicn.exe"),
    ...(installedOnly ? [] : [path.join(dataDir, "agent-binaries/agent-studio-qoder", QODER_ARTIFACT.version, "qoderclicn.exe")]),
  ]);
  return [
    { id: "zcode", name: "ZCode", executable: zcode, detail: zcode ? "复用已安装的 ZCode" : "请选择 ZCode 的 resources/glm/zcode.cjs" },
    { id: "deepseek", name: "DeepSeek Harness", detail: "使用内置已有适配器，按需准备运行时" },
    { id: "codex", name: "Codex", detail: "使用本机账号或 Magpie 配置" },
    { id: "qoder", name: "Qoder CN", executable: qoder, detail: qoder ? "复用 Qoder CN CLI" : "首次连接下载官方 CLI；不修改系统 PATH 或登录配置" },
  ];
}

export async function registerDiscoveredAgents(author, presets, { dataDir, runtimeDir }) {
  const saved = await author.catalog();
  const configs = new Set(), added = [];
  for (const row of presets) {
    if (row.id === 'codex' ? !author.hasInstalledCodex() : !row.executable) continue;
    try {
      const config = await preferredAgentConfig({ preset: row.id, executable: row.executable || undefined }, { dataDir, runtimeDir });
      const existing = saved.find((agent) => agent.supported && !agent.viaMagpie && agent.agentType === config.agentType && agent.cliType === config.cliType);
      if (existing) configs.add(existing.id);
      else {
        const registered = await author.registerAgent(config);
        configs.add(registered.id);
        if (!registered.reused) added.push(registered.id);
      }
    } catch { /* A missing or incompatible installation must not suppress the other Agents. */ }
  }
  for (const agent of saved) {
    if (agent.supported && (agent.viaMagpie || agent.fetchedAt)) configs.add(agent.id);
  }
  return { configs: [...configs], added };
}

async function prepareQoder(dataDir) {
  const directory = path.join(dataDir, "agent-binaries/agent-studio-qoder", QODER_ARTIFACT.version);
  const binary = path.join(directory, "qoderclicn.exe");
  if (await exists(binary) && await sha256(binary) === QODER_ARTIFACT.binarySha256) { await assertAmd64Executable(binary); return binary; }
  await mkdir(directory, { recursive: true });
  const archive = path.join(directory, `${randomUUID()}.zip`), temporary = `${archive}.exe`;
  try {
    const env = { ...process.env, AGENT_STUDIO_DOWNLOAD_URL: QODER_ARTIFACT.url, AGENT_STUDIO_ARCHIVE: archive, AGENT_STUDIO_EXTRACTED: temporary };
    await exec("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
      "$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; Invoke-WebRequest -Uri $env:AGENT_STUDIO_DOWNLOAD_URL -OutFile $env:AGENT_STUDIO_ARCHIVE -TimeoutSec 120"], { env, windowsHide: true, timeout: 130000 });
    if (await sha256(archive) !== QODER_ARTIFACT.sha256) throw new Error("Qoder 官方下载 SHA256 不匹配，已拒绝执行");
    await exec("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
      "$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.IO.Compression.FileSystem; $zip=[IO.Compression.ZipFile]::OpenRead($env:AGENT_STUDIO_ARCHIVE); try { $entry=$zip.GetEntry('qoderclicn.exe'); if(!$entry) { throw 'Missing Qoder CLI' }; [IO.Compression.ZipFileExtensions]::ExtractToFile($entry,$env:AGENT_STUDIO_EXTRACTED,$false) } finally { $zip.Dispose() }"], { env, windowsHide: true, timeout: 30000 });
    if (await sha256(temporary) !== QODER_ARTIFACT.binarySha256) throw new Error("Qoder CLI 校验失败");
    await assertAmd64Executable(temporary);
    await rename(temporary, binary);
    return binary;
  } finally { await Promise.all([rm(archive, { force: true }), rm(temporary, { force: true })]); }
}

export async function preferredAgentConfig({ preset, executable }, { dataDir, runtimeDir }) {
  if (["codex", "deepseek"].includes(preset)) {
    if (executable) {
      if (preset !== "codex") throw new Error("这个 Agent 使用原生适配器，自定义程序请使用 ACP 扩展入口");
      if (!path.isAbsolute(executable) || !/\.exe$/i.test(executable)) throw new Error("请选择 Codex CLI 的绝对 .exe 程序路径");
      await assertAmd64Executable(executable);
    }
    return { cliType: "builtin", agentType: preset, name: preset === "codex" ? "Codex" : "DeepSeek Harness", env: {},
      ...(executable ? { runtimeOverrides: { codexPath: executable } } : {}) };
  }
  if (preset === "zcode") {
    const entry = executable || await installedZcode();
    if (!entry || !path.isAbsolute(entry) || !await exists(entry)) throw new Error("没有找到 ZCode CLI，请选择安装目录下的 resources/glm/zcode.cjs");
    const bridge = path.join(runtimeDir, "zcode-acp/dist/index.js");
    if (!await exists(bridge)) throw new Error("本包缺少 ZCode ACP 桥接，请重新生成运行时");
    return { cliType: "custom", agentType: "zcode", name: "ZCode", customAcp: { command: path.join(runtimeDir, "node.exe"), args: [bridge] },
      env: { ZCODE_BIN: entry, ZCODE_NODE: path.join(runtimeDir, "node.exe"), ZCODE_ACP_RUNTIME: "node", ZCODE_ACP_MODE: "build", ZCODE_ACP_REMOTE: "0" } };
  }
  if (preset === "qoder") {
    let entry = executable || (await desktopAgentPresets({ dataDir })).find((agent) => agent.id === "qoder").executable;
    if (!entry || (!executable && entry === path.join(dataDir, "agent-binaries/agent-studio-qoder", QODER_ARTIFACT.version, "qoderclicn.exe"))) entry = await prepareQoder(dataDir);
    if (!path.isAbsolute(entry)) throw new Error("请选择 Qoder CN CLI 的绝对路径");
    await assertAmd64Executable(entry);
    return { cliType: "custom", agentType: "qoder-cn", name: "Qoder CN", customAcp: { command: entry, args: ["--acp"] }, env: {} };
  }
  throw new Error("未知的常用 Agent；其他程序请从扩展入口提供 ACP 配置");
}
