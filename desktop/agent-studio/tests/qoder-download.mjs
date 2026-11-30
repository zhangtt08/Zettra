// Opt-in real provisioning; downloads only the explicitly requested Qoder CLI.
import assert from "node:assert/strict";
import { mkdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { preferredAgentConfig, QODER_ARTIFACT, sha256 } from "../runtime/agent-presets.mjs";

const reports = path.resolve("runtime/state/qoder-download-check");
const dataDir = path.join(reports, "cache"), runtimeDir = path.resolve("runtime-dist");
await mkdir(reports, { recursive: true });
const config = await preferredAgentConfig({ preset: "qoder" }, { dataDir, runtimeDir });
assert.ok(config.customAcp.command.startsWith(`${dataDir}${path.sep}`));
assert.equal(await sha256(config.customAcp.command), QODER_ARTIFACT.binarySha256);
const before = await stat(config.customAcp.command);
const again = await preferredAgentConfig({ preset: "qoder" }, { dataDir, runtimeDir });
assert.equal(again.customAcp.command, config.customAcp.command);
assert.equal((await stat(again.customAcp.command)).mtimeMs, before.mtimeMs);
const report = { ok: true, version: QODER_ARTIFACT.version, sha256: QODER_ARTIFACT.binarySha256, checks: ["official archive and extracted AMD64 executable pass pinned checksums", "reconnecting reuses the validated local cache without a reinstall"] };
await writeFile(path.join(reports, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report));
