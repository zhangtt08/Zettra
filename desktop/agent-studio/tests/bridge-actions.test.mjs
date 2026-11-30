// Lock the two-sided action contract between the Rust host and the Node bridge.
// The WebView can only reach bridge actions through runtime_request's allowlist, so
// a name added on one side without the other surfaces at runtime as an opaque
// rejection. This parse keeps the lists in lockstep without a shared module.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const desktop = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

function bridgeActions(source) {
  const match = source.match(/const actions = new Map\(Object\.entries\(\{([^}]*)\}\)\)/);
  assert.ok(match, 'bridge.mjs must declare a module-level actions map');
  return new Set(match[1].split(',').map((name) => name.trim()).filter(Boolean));
}

function hostAllowlist(source) {
  const line = source.split('\n').find((row) => row.includes('].contains(&action.as_str())'));
  assert.ok(line, 'runtime.rs must declare the runtime_request allowlist on a single line');
  return new Set([...line.matchAll(/"([A-Za-z]+)"/g)].map((row) => row[1]));
}

test('the desktop host allowlist forwards exactly the bridge action surface', async () => {
  const bridge = bridgeActions(await readFile(path.join(desktop, 'runtime', 'bridge.mjs'), 'utf8'));
  const host = hostAllowlist(await readFile(path.join(desktop, 'src-tauri', 'src', 'runtime.rs'), 'utf8'));
  // Intentional asymmetry: idleStop is resolved natively through the idleStatus
  // exchange and never forwarded; every other host action must exist in the bridge.
  host.delete('idleStop');
  bridge.delete('idleStatus');
  assert.deepEqual([...host].sort(), [...bridge].sort());
});
test('shipped settings and collaboration calls are admitted by the native host', async () => {
  const host = hostAllowlist(await readFile(path.join(desktop, 'src-tauri/src/runtime.rs'), 'utf8'));
  const observed = new Set();
  for (const [file, alias] of [
    ['app.js', 'bridge'], ['archives-ui.js', 'invokeArchive'], ['runtime-ui.js', 'request'],
    ['collaboration-ui.js', 'bridge'], ['parallel-ui.js', 'bridge'],
    ['commands-ui.js', 'runtimeRequest'], ['project-context-ui.js', 'runtimeRequest'], ['review-ui.js', 'runtimeRequest'],
  ]) {
    const source = await readFile(path.join(desktop, 'ui', file), 'utf8');
    const matches = [...source.matchAll(/invoke\(["']runtime_request["'],\s*\{\s*action:\s*["']([A-Za-z]+)["']/g)];
    if (alias) matches.push(...source.matchAll(new RegExp(`\\b${alias}\\(["']([A-Za-z]+)["']`, 'g')));
    assert.ok(matches.length, `No admitted action calls inspected in ${file}`);
    for (const [, action] of matches) {
      assert.ok(host.has(action), `${file} calls the unavailable engine action ${action}`);
      observed.add(action);
    }
  }
  for (const action of ['chatSend', 'chatDelete', 'chatArchive', 'chatContextPreview', 'taskContext', 'collaboration', 'parallel', 'projectReview']) {
    assert.ok(observed.has(action), `Missing representative UI action coverage for ${action}`);
  }
});
