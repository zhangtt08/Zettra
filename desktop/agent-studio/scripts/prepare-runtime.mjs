import { cp, mkdir, readFile, copyFile, writeFile, readdir, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { assertLocalCliComposition } from './runtime-composition.mjs';
import { zcodePermissionMetadata } from './zcode-permission-metadata.mjs';
import { assertCliRuntimeAssets } from '../../../apps/cli/scripts/cli-runtime-assets.js';

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repository = path.resolve(desktop, "../..");
const destination = path.join(desktop, "runtime-dist");
const cli = path.join(repository, "apps/electron/resources/cli");
const entry = await readFile(path.join(cli, "index.js"), "utf8");
// Do not package the published cloud CLI by accident. This source build has its
// own local composition and clears cloud endpoints in vite.config.ts.
const manifest = JSON.parse(await readFile(path.join(repository, "apps/cli/package.json"), "utf8"));
await assertLocalCliComposition(cli);
assertCliRuntimeAssets(cli);
await mkdir(destination, { recursive: true });
// Older packaging runs may have left outputs this script no longer writes; the staging
// steps below only clean cli/ and zcode-acp/, so retire known obsolete names here.
for (const obsolete of ["LODY-LICENSE"]) await rm(path.join(destination, obsolete), { force: true });
const stagedCli = path.join(destination, "cli");
if (!stagedCli.startsWith(`${destination}${path.sep}`)) throw new Error("Invalid CLI staging directory");
await rm(stagedCli, { recursive: true, force: true });
await cp(cli, stagedCli, { recursive: true, dereference: true, filter: (source) => !source.endsWith(".map") });
// The upstream CLI externalizes Tinypool. Pin the patched desktop runtime
// independently of the upstream pnpm graph; exercise real bundled workers.
const poolSource = path.join(desktop, "runtime/node_modules/tinypool");
const poolMetadata = JSON.parse(await readFile(path.join(poolSource, "package.json"), "utf8"));
if (poolMetadata.version !== "2.1.2") throw new Error("Install the locked desktop Tinypool security fix");
const poolTarget = path.resolve(destination, "cli/node_modules/tinypool");
if (!poolTarget.startsWith(`${destination}${path.sep}`) || path.basename(poolTarget) !== "tinypool") throw new Error("Invalid runtime staging directory");
await rm(poolTarget, { recursive: true, force: true });
await cp(poolSource, poolTarget, { recursive: true });
const nodeDirectory = path.join(desktop, "runtime/node_modules/node-win-x64");
await copyFile(path.join(nodeDirectory, "bin/node.exe"), path.join(destination, "node.exe"));
for (const name of ["bridge.mjs", "local-client.mjs", "daemon-control.mjs", "agent-presets.mjs", "agent-homes.mjs", "task-notices.mjs", "collaboration.mjs", "project-review.mjs", "parallel.mjs", "atomic-state.mjs", "project-context.mjs", "task-context.mjs", "task-graph.mjs", "profile-backup.mjs", "profile-activation.mjs", "profile-git.mjs", "backup-archive.mjs", "restored-workflows.mjs"]) {
  await copyFile(path.join(desktop, "runtime", name), path.join(destination, name));
}
// Only the ACP server is used: its TUI and the TUI's unrelated Agent runtimes
// are not shipped. Keep the package layout for its relative assets/imports.
const zcodeSource = path.join(desktop, "runtime/node_modules/zcode-acp-server");
const zcodeMetadata = JSON.parse(await readFile(path.join(zcodeSource, "package.json"), "utf8"));
if (zcodeMetadata.version !== "0.76.2") throw new Error("Install the locked ZCode ACP server");
const zcodeTarget = path.join(destination, "zcode-acp");
if (path.dirname(zcodeTarget) !== destination) throw new Error("Invalid ZCode staging directory");
await rm(zcodeTarget, { recursive: true, force: true });
await cp(zcodeSource, zcodeTarget, { recursive: true, filter: (file) => !file.includes(`${path.sep}node_modules${path.sep}`, zcodeSource.length) });
const permissionAdapter = path.join(zcodeTarget, 'dist/interaction/adapter.js');
await writeFile(permissionAdapter, zcodePermissionMetadata(await readFile(permissionAdapter, 'utf8'), zcodeMetadata.version));
await writeFile(path.join(zcodeTarget, 'AGENT-STUDIO-MODIFICATIONS.txt'), 'Zettra adds the engine tool-identity metadata key (_meta.lody.toolName, a persisted protocol identifier) to tool permission requests from zcode-acp-server 0.76.2. No permission options, grants or raw inputs are changed. See the source patch and pinned upstream provenance in open-source-baseline.json. Original Apache-2.0 LICENSE is retained.\n');
for (const dependency of ["@agentclientprotocol/sdk", "ws", "zod"]) {
  const source = path.join(desktop, "runtime/node_modules", dependency);
  await mkdir(path.dirname(path.join(zcodeTarget, "node_modules", dependency)), { recursive: true });
  await cp(source, path.join(zcodeTarget, "node_modules", dependency), { recursive: true });
}
await copyFile(path.join(repository, "LICENSE"), path.join(destination, "ENGINE-LICENSE"));
const nodeVersion = "24.22.1";
async function officialFile(name, url) {
  const cache = path.join(desktop, "runtime/cache", `node-${nodeVersion}-${name}`);
  try { return await readFile(cache, "utf8"); } catch (error) { if (error.code !== "ENOENT") throw error; }
  await mkdir(path.dirname(cache), { recursive: true });
  // PowerShell uses the Windows system proxy on this Windows-only build host.
  execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "$ErrorActionPreference='Stop'; Invoke-WebRequest -Uri $env:AGENT_STUDIO_DOWNLOAD_URL -OutFile $env:AGENT_STUDIO_DOWNLOAD_FILE -TimeoutSec 30"], {
    env: { ...process.env, AGENT_STUDIO_DOWNLOAD_URL: url, AGENT_STUDIO_DOWNLOAD_FILE: cache }, windowsHide: true, stdio: "inherit",
  });
  return readFile(cache, "utf8");
}
const sums = await officialFile("SHASUMS256.txt", `https://nodejs.org/dist/v${nodeVersion}/SHASUMS256.txt`);
const expected = sums.split(/\r?\n/).find((line) => line.endsWith(" win-x64/node.exe"))?.trim().split(/\s+/)[0];
const actual = createHash("sha256").update(await readFile(path.join(destination, "node.exe"))).digest("hex");
if (!expected || actual !== expected) throw new Error("Portable Node checksum does not match the official release");
await writeFile(path.join(destination, "NODE-LICENSE"), await officialFile("LICENSE", `https://raw.githubusercontent.com/nodejs/node/v${nodeVersion}/LICENSE`));
// Include the workspace package licenses as well as the staged native packages.
// This deliberately covers more packages than the tree-shaken CLI needs.
const notices = ["Zettra local engine runtime — engine and npm dependency notices\n"];
notices.push("Bundled CLI — Lody (Apache-2.0)\nUpstream: https://github.com/LodyAI/Lody\nZettra distributes a modified local build. License text: ENGINE-LICENSE\n");
notices.push(`tinypool@${poolMetadata.version} (MIT) — desktop runtime override\n${await readFile(path.join(poolSource, "LICENSE"), "utf8")}`);
async function licenses(modules) {
  for (const item of await readdir(modules, { withFileTypes: true })) {
    if (!item.isDirectory() || item.name.startsWith(".")) continue;
    const directory = path.join(modules, item.name);
    if (item.name.startsWith("@")) { await licenses(directory); continue; }
    let metadata;
    try { metadata = JSON.parse(await readFile(path.join(directory, "package.json"), "utf8")); } catch { continue; }
    notices.push(`\n--- ${metadata.name}@${metadata.version} (${metadata.license || "See package license"}) ---\n`);
    for (const file of await readdir(directory)) {
      if (/^(licen[cs]e|copying|notice)(\..*)?$/i.test(file)) {
        try { notices.push(await readFile(path.join(directory, file), "utf8")); } catch { /* directories are not license text */ }
      }
    }
  }
}
const store = path.join(repository, "node_modules/.pnpm");
for (const item of await readdir(store, { withFileTypes: true })) {
  if (!item.isDirectory() || item.name === "node_modules") continue;
  try { await licenses(path.join(store, item.name, "node_modules")); } catch (error) { if (error.code !== "ENOENT") throw error; }
}
await writeFile(path.join(destination, "THIRD-PARTY-NOTICES.txt"), notices.join("\n"));
await writeFile(path.join(destination, "build-info.json"), `${JSON.stringify({
  platform: "local", engine: manifest.version, node: nodeVersion, architecture: "windows-x64", nodeSha256: actual,
  tinypool: poolMetadata.version,
  cliSha256: createHash("sha256").update(entry).digest("hex"),
}, null, 2)}\n`);
console.log("Prepared the local-only engine runtime and portable Node.");
