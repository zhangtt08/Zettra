import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

test('renderer diagnostics keep only bounded known locations and tolerate an unavailable sink', async () => {
  const handlers = {}, calls = [];
  let failing = false;
  const window = { __TAURI__: { core: { invoke: async (command, args) => { calls.push({ command, ...args }); if (failing) throw new Error('sink unavailable'); } } } };
  runInNewContext(await readFile(new URL('../ui/diagnostics.js', import.meta.url), 'utf8'), { window, addEventListener: (name, fn) => { handlers[name] = fn; } });
  handlers.error({ filename: 'http://tauri.localhost/app.js', lineno: 123, colno: 4, message: 'PRIVATE_TRANSCRIPT' });
  handlers.unhandledrejection({ reason: { stack: 'Error: PRIVATE_TOKEN\n at fn (http://tauri.localhost/runtime-ui.js:45:6)' } });
  handlers.error({ filename: 'C:/PRIVATE_PATH/SECRET.js', lineno: -1, colno: 9000000 });
  assert.deepEqual(JSON.parse(JSON.stringify(calls[0].payload)), { kind: 'error', file: 'app.js', line: 123, column: 4 });
  assert.deepEqual(JSON.parse(JSON.stringify(calls[1].payload)), { kind: 'rejection', file: 'runtime-ui.js', line: 45, column: 6 });
  assert.deepEqual(JSON.parse(JSON.stringify(calls[2].payload)), { kind: 'error', file: 'unknown', line: 0, column: 1000000 });
  assert.doesNotMatch(JSON.stringify(calls), /PRIVATE|SECRET/);
  failing = true;
  for (let i = 0; i < 100; i++) handlers.error({});
  await Promise.resolve();
  assert.equal(calls.length, 16);
});
