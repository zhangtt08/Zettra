// Runs the source-built CLI workers with the exact staged production Tinypool.
import assert from "node:assert/strict";
import { readFile, mkdir, writeFile, mkdtemp } from "node:fs/promises";
import os from "node:os";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { createHash } from "node:crypto";
import Tinypool from "../runtime-dist/cli/node_modules/tinypool/dist/index.js";
const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cli = path.join(desktop, "runtime-dist/cli");
const hash = async file => createHash('sha256').update(await readFile(file)).digest('hex');
const runtimeSha256 = Object.fromEntries(await Promise.all(['node.exe', 'cli/diff-worker.js', 'cli/file-index-scan-worker.js', 'cli/node_modules/tinypool/package.json', 'cli/node_modules/tinypool/dist/index.js'].map(async name => [name, await hash(path.join(desktop, 'runtime-dist', name))])));
assert.equal(await hash(process.execPath), runtimeSha256['node.exe'], 'Use the staged production Node');
const directory = path.join(desktop, "runtime/state/worker-compatibility");
await mkdir(directory, { recursive: true });
// Keep the scan fixture outside this repository's ignored runtime/state tree.
const fixture = await mkdtemp(path.join(os.tmpdir(), "agent-studio-workers-"));
await writeFile(path.join(fixture, "example.txt"), "a\nb\n");
const metadata = JSON.parse(await readFile(path.join(cli, "node_modules/tinypool/package.json"), "utf8"));
assert.equal(metadata.version, "2.1.2");
const checks = [];
for (const runtime of ["worker_threads", "child_process"]) {
  const diff = new Tinypool({ filename: path.join(cli, "diff-worker.js"), runtime, minThreads: 0, maxThreads: 1 });
  const scan = new Tinypool({ filename: path.join(cli, "file-index-scan-worker.js"), runtime, minThreads: 0, maxThreads: 1 });
  try {
    assert.deepEqual(await diff.run({ kind: "line-count", oldText: "a\n", newText: "a\nb\n" }), { kind: "line-count", lineCounts: [1, 0] });
    assert.deepEqual(await diff.run({ kind: "turn-evidence", oldText: "a\n", newText: "a\nb\n", absolutePath: path.join(fixture, "example.txt") }), { kind: "turn-evidence", lineCounts: [1, 0], newIsCurrent: true });
    const result = await scan.run({ kind: "scan", directoryAbsolutePath: fixture, directoryWorkspacePath: "", maxRawTextBytes: 1024 * 1024, entryBudget: 100, recursive: true });
    assert.equal(result.kind, "scan");
    assert.ok(result.entries.some(([name]) => name.endsWith("example.txt")));
    const signal = AbortSignal.abort();
    await assert.rejects(diff.run({ kind: "line-count", oldText: null, newText: "cancelled" }, { signal }));
    checks.push(`${runtime}: diff counts, disk evidence, file index and cancellation`);
  } finally { await Promise.all([diff.destroy(), scan.destroy()]); }
}
for (const [name, expected] of Object.entries(runtimeSha256)) assert.equal(await hash(path.join(desktop, 'runtime-dist', name)), expected);
const report = { ok: true, syntheticOnly: true, realModelCalls: false, tinypool: metadata.version, checks, runtimeSha256, workerPoolsDestroyed: true, testedAt: new Date().toISOString() };
await writeFile(path.join(directory, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report));
