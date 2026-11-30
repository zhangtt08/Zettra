// Opt-in native isolation: run the shipped idle suite on its own private profile and prove the daily profile is untouched.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, readFile, writeFile, readdir, stat, utimes } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { request, socketPaths } from '../runtime/local-client.mjs';
import { createOwnedTemporaryDirectory } from '../runtime/backup-archive.mjs';

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [executable, reportPath] = process.argv.slice(2);
assert.ok(executable && reportPath, 'usage: native-isolation.mjs <agent-studio.exe> <report.json>');
const suiteReportPath = path.join(path.dirname(reportPath), 'idle-suite-report.json');
const local = process.env.LOCALAPPDATA;
const daily = path.join(local, 'local.agentstudio.desktop');
const privateProfile = path.join(local, 'local.agentstudio.desktop.idle.verification');
const privateData = path.join(privateProfile, 'engine');
const dailyData = path.join(daily, 'engine');
const watched = ['workspace-catalog.json', 'desktop-parallel.json', 'last-shutdown.json', 'local-identity.json', 'machine-id', 'run/daemon.json', 'schedules.sqlite', 'roost-history.sqlite3', 'pr-poller-state.sqlite3'];

async function walk(root) {
  const rows = [];
  async function visit(prefix) {
    for (const entry of await readdir(path.join(root, prefix), { withFileTypes: true }).catch(() => [])) {
      const relative = prefix ? prefix + '/' + entry.name : entry.name;
      if (entry.isDirectory()) await visit(relative);
      else if (entry.isFile()) {
        const info = await stat(path.join(root, relative));
        rows.push(relative + '|' + info.size + '|' + Number(info.mtimeMs).toFixed(2));
      }
    }
  }
  await visit('');
  return rows.sort();
}
const readOrAbsent = async (file) => {
  try { return createHash('sha256').update(await readFile(file)).digest('hex'); }
  catch (error) { if (error.code === 'ENOENT') return 'absent'; throw error; }
};
async function snapshot(dataDir, webViewDir) {
  const rows = {};
  for (const name of watched) rows[name] = await readOrAbsent(path.join(dataDir, name));
  const engine = await walk(dataDir);
  rows.dailyTreeDigest = createHash('sha256').update(engine.join(String.fromCharCode(10))).digest('hex');
  rows.dailyFileCount = engine.length;
  const web = await walk(webViewDir);
  rows.webViewTreeDigest = createHash('sha256').update(web.join(String.fromCharCode(10))).digest('hex');
  rows.webViewFileCount = web.length;
  return rows;
}
const dailyHealth = async () => { try { return await request(socketPaths(dailyData).probe, '/healthz', undefined, 800); } catch { return undefined; } };

// The snapshot must be able to fail: prove the same instrument notices a same-size rewrite, an mtime-only touch and a new file.
async function instrumentSelfCheck() {
  const temporary = await createOwnedTemporaryDirectory(os.tmpdir(), 'agent-studio-profile-');
  const scratch = temporary.root;
  const web = path.join(scratch, 'EBWebView');
  await mkdir(web, { recursive: true });
  const target = path.join(scratch, 'workspace-catalog.json');
  const sibling = path.join(scratch, 'sub.txt');
  await writeFile(target, 'AAAA');
  await writeFile(sibling, '1111');
  const empty = await snapshot(scratch, web);
  // The two real snapshots are minutes apart; a same-size rewrite is only observable once the file system has
  // committed a later timestamp. Settle past the timestamp granularity instead of proving the digest inside one tick.
  await delay(1500);
  await writeFile(target, 'BBBB');
  const afterRewrite = await snapshot(scratch, web);
  const later = new Date(Date.now() + 5000);
  await utimes(sibling, later, later);
  const afterTouch = await snapshot(scratch, web);
  await writeFile(path.join(scratch, 'new.txt'), 'C');
  const afterAdd = await snapshot(scratch, web);
  await temporary.cleanup();
  return {
    emptyProfileCounted: empty.dailyFileCount,
    webViewCounted: empty.webViewFileCount,
    sameSizeRewriteDetected: afterRewrite.dailyTreeDigest !== empty.dailyTreeDigest,
    mtimeOnlyChangeDetected: afterTouch.dailyTreeDigest !== afterRewrite.dailyTreeDigest,
    fileAddedDetected: afterAdd.dailyTreeDigest !== afterTouch.dailyTreeDigest,
    watchedHashChangeDetected: afterRewrite['workspace-catalog.json'] !== empty['workspace-catalog.json'],
  };
}
const probe = await instrumentSelfCheck();
assert.equal(probe.emptyProfileCounted, 2, 'the isolation probe saw the wrong engine file count');
assert.equal(probe.webViewCounted, 0, 'the isolation probe saw files in an empty WebView directory');
assert.equal(probe.sameSizeRewriteDetected, true, 'the daily snapshot cannot see a same-size rewrite');
assert.equal(probe.mtimeOnlyChangeDetected, true, 'the daily snapshot cannot see an mtime-only change');
assert.equal(probe.fileAddedDetected, true, 'the daily snapshot cannot see a new file');
assert.equal(probe.watchedHashChangeDetected, true, 'the watched state hashes are inert');

const before = await snapshot(dailyData, path.join(daily, 'EBWebView'));
assert.ok(before.dailyFileCount > 100, 'the daily profile snapshot is empty, so immutability would be vacuous');
assert.ok(watched.filter((name) => before[name] !== 'absent').length >= 6, 'too few daily state files are present to compare');
assert.equal(await dailyHealth(), undefined, 'the daily engine must already be stopped before isolation verification');
// Sample the daily sockets for the whole native run so "never started" is measured, not inferred from two endpoints.
let dailyEngineSightings = 0, dailyProbes = 0;
const sampler = setInterval(() => { dailyProbes += 1; dailyHealth().then((value) => { if (value) dailyEngineSightings += 1; }); }, 1000);
await mkdir(path.dirname(suiteReportPath), { recursive: true });
const child = spawn(path.join(desktop, 'runtime-dist', 'node.exe'), [path.join(desktop, 'tests', 'idle-native-integration.mjs'), executable, suiteReportPath], { cwd: desktop, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
let stderr = '';
child.stderr.on('data', (chunk) => { stderr += chunk; });
const [code] = await once(child, 'exit');
clearInterval(sampler);
await delay(1200);
assert.equal(code, 0, 'the shipped idle suite must pass on the private profile: ' + stderr.slice(-800));
assert.equal(dailyEngineSightings, 0, 'the daily profile engine sockets answered during the native run');

const suite = JSON.parse(await readFile(suiteReportPath, 'utf8'));
assert.equal(suite.ok, true);
assert.equal(suite.verificationOnly, true);
const executableSha256 = createHash('sha256').update(await readFile(executable)).digest('hex');
assert.equal(suite.data, privateData, 'the idle suite used a profile other than the private verification profile');
assert.equal(suite.exeSha256, executableSha256, 'the idle suite hashed a different executable than the shipped candidate');
assert.ok(Array.isArray(suite.checks) && suite.checks.length >= 6, 'the idle suite must contribute its own lifecycle assertions');
const after = await snapshot(dailyData, path.join(daily, 'EBWebView'));

const dailyCatalog = JSON.parse(await readFile(path.join(dailyData, 'workspace-catalog.json'), 'utf8'));
const privateEngineFiles = await readdir(privateData);
for (const owned of ['machine-id', 'local-identity.json', 'workspace-catalog.json']) assert.ok(privateEngineFiles.includes(owned), 'the private profile must own its own ' + owned);
const privateCatalog = JSON.parse(await readFile(path.join(privateData, 'workspace-catalog.json'), 'utf8'));
const dailyIds = new Set((dailyCatalog.workspaces ?? []).map((row) => row.workspaceId));
const sharedIds = (privateCatalog.workspaces ?? []).map((row) => row.workspaceId).filter((id) => dailyIds.has(id));
const dailyMachineId = await readFile(path.join(dailyData, 'machine-id'), 'utf8');
const privateMachineId = await readFile(path.join(privateData, 'machine-id'), 'utf8');

const report = {
  ok: true,
  syntheticOnly: true, executable, executableSha256,
  dailyProfile: daily, privateProfile, privateData,
  dailySuiteExitCode: code,
  dailyFileCount: after.dailyFileCount, webViewFileCount: after.webViewFileCount,
  privateEngineFileCount: privateEngineFiles.length,
  privateProjectCount: (privateCatalog.workspaces ?? []).length,
  dailyProjectCount: (dailyCatalog.workspaces ?? []).length,
  dailyUnchanged: JSON.stringify(after) === JSON.stringify(before),
  instrumentSelfCheck: probe,
  dailyTreeDigest: after.dailyTreeDigest, dailyTreeDigestBefore: before.dailyTreeDigest,
  webViewTreeDigest: after.webViewTreeDigest, webViewTreeDigestBefore: before.webViewTreeDigest,
  dailyStateHashes: Object.fromEntries(watched.map((name) => [name, after[name]])),
  dailyStateHashesBefore: Object.fromEntries(watched.map((name) => [name, before[name]])),
  dailyEngineSightingsDuringRun: dailyEngineSightings,
  dailyProbesDuringRun: dailyProbes,
  sharedWorkspaceIds: sharedIds,
  machineIdDiffers: dailyMachineId !== privateMachineId,
  checks: [
    'the shipped binary writes only inside its own private verification profile (' + privateData + ')',
    'every daily engine file and the WebView2 tree keep identical path, size and mtime before and after the native run',
    'the ' + watched.length + ' daily state files keep identical SHA-256 content digests before and after the native run',
    'none of the ' + dailyProbes + ' daily engine socket probes sampled during the native run answered',
    'the private profile owns a distinct machine id and admits no daily workspace id',
    'the private catalog holds only the synthetic idle-suite project (' + (privateCatalog.workspaces ?? []).length + ') while the daily profile keeps its own ' + (dailyCatalog.workspaces ?? []).length + ' project(s)',
    'the snapshot instrument was falsified first on a scratch profile: a same-size rewrite, an mtime-only touch and a new file each moved the digest',
  ],
  limits: ['The daily profile is only read and hashed; no daily session, chat history, project or credential is opened, copied or written.',
    'One private profile and one synthetic project on one machine account; it is not a multi-user or network isolation proof.',
    'Reuses the shipped idle suite assertions for cold start, real hidden-window release, wake and confirmed process exit.'],
  testedAt: new Date().toISOString(),
};
report.ok = report.dailyUnchanged && report.dailyEngineSightingsDuringRun === 0 && report.sharedWorkspaceIds.length === 0 && report.machineIdDiffers && suite.exeSha256 === executableSha256;
assert.ok(report.dailyUnchanged, 'the daily profile changed during the native run');
assert.ok(report.machineIdDiffers, 'the private profile reused the daily machine id');
assert.equal(report.sharedWorkspaceIds.length, 0, 'the private profile adopted a daily workspace');
await mkdir(path.dirname(reportPath), { recursive: true });
await writeFile(reportPath, JSON.stringify({ ...report, suiteReport: suiteReportPath, suiteChecks: suite.checks, suiteSamples: suite.samples?.length ?? 0 }, null, 2) + '\n');
await mkdir(path.join(desktop, 'runtime/state/native-isolation'), { recursive: true });
await writeFile(path.join(desktop, 'runtime/state/native-isolation/report.json'), JSON.stringify({ ...report, suiteReport: suiteReportPath, suiteChecks: suite.checks, suiteSamples: suite.samples?.length ?? 0 }, null, 2) + '\n');
console.log(JSON.stringify(report));
