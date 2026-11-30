import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, unlink, symlink, readFile, copyFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { CLI_RUNTIME_ASSETS, assertCliRuntimeAssets } from './cli-runtime-assets.js';
async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'studio-cli-assets-'));
  await mkdir(path.join(root, 'deepseek-agent-presets'));
  for (const name of CLI_RUNTIME_ASSETS)
    await writeFile(
      path.join(root, name),
      name.endsWith('.wasm')
        ? Buffer.from([0, 97, 115, 109, 1, 0, 0, 0])
        : 'synthetic required asset'
    );
  return root;
}
test('a complete provider/runtime asset set passes real file verification', async () => {
  const root = await fixture();
  assert.doesNotThrow(() => assertCliRuntimeAssets(root));
});
test('each missing preset, adapter or compression module prevents a runnable bundle', async () => {
  for (const name of CLI_RUNTIME_ASSETS) {
    const root = await fixture();
    await unlink(path.join(root, name));
    assert.throws(
      () => assertCliRuntimeAssets(root),
      (error) => error.message.includes(name)
    );
  }
});
test('empty provider data and corrupt compression bytes are rejected', async () => {
  const root = await fixture();
  await writeFile(path.join(root, 'deepseek-agent-presets/standard.yml'), '');
  assert.throws(() => assertCliRuntimeAssets(root), /standard.yml/);
  await writeFile(path.join(root, 'deepseek-agent-presets/standard.yml'), 'synthetic');
  await writeFile(path.join(root, 'zstd.wasm'), 'not wasm');
  assert.throws(() => assertCliRuntimeAssets(root), /valid WebAssembly/);
});
test('linked preset directories are not followed into another tree', async () => {
  const root = await fixture(),
    other = await fixture();
  for (const name of ['standard', 'ptc', 'minimal', 'cordis'])
    await unlink(path.join(root, 'deepseek-agent-presets', name + '.yml'));
  const { rmdir } = await import('node:fs/promises');
  await rmdir(path.join(root, 'deepseek-agent-presets'));
  await symlink(
    path.join(other, 'deepseek-agent-presets'),
    path.join(root, 'deepseek-agent-presets'),
    process.platform === 'win32' ? 'junction' : 'dir'
  );
  assert.throws(() => assertCliRuntimeAssets(root), /deepseek-agent-presets/);
});

const repository = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
async function partialRepository() {
  const root = await mkdtemp(path.join(tmpdir(), 'studio-cli-assets-stage-'));
  await writeFile(path.join(root, 'package.json'), '{"type":"module"}');
  for (const folder of [
    'apps/cli/dist',
    'apps/cli/scripts',
    'apps/electron/resources/cli',
    'apps/electron/scripts',
    'desktop/agent-studio/scripts',
    'desktop/agent-studio/runtime-dist/cli',
  ])
    await mkdir(path.join(root, folder), { recursive: true });
  await writeFile(path.join(root, 'apps/cli/package.json'), '{"name":"lody","version":"0.104.0"}');
  await copyFile(
    path.join(repository, 'apps/cli/scripts/cli-runtime-assets.js'),
    path.join(root, 'apps/cli/scripts/cli-runtime-assets.js')
  );
  return root;
}
test('embedded synchronization rejects partial bundles before replacing the existing CLI', async () => {
  const root = await partialRepository(),
    script = path.join(root, 'apps/electron/scripts/sync-cli-dist.mjs'),
    marker = path.join(root, 'apps/electron/resources/cli/preserved.txt');
  await copyFile(path.join(repository, 'apps/electron/scripts/sync-cli-dist.mjs'), script);
  await writeFile(path.join(root, 'apps/cli/dist/index.js'), 'synthetic CLI entry');
  await writeFile(marker, 'PRESERVED_EMBEDDED_CLI');
  await writeFile(
    path.join(root, 'apps/electron/scripts/cli-native-deps.mjs'),
    [
      'installEmbeddedNodePtyBinding',
      'installEmbeddedKeyringBinding',
      'installEmbeddedRoostBinding',
      'installEmbeddedSqliteBinding',
      'stageCliRuntimePackages',
    ]
      .map(
        (name) =>
          'export function ' + name + '(){throw Error("native staging must not be reached")}'
      )
      .join('\n')
  );
  await assert.rejects(
    promisify(execFile)(process.execPath, [script], { windowsHide: true }),
    /CLI runtime assets missing/
  );
  assert.equal(await readFile(marker, 'utf8'), 'PRESERVED_EMBEDDED_CLI');
});
test('native preparation rejects partial embedded assets before replacing a staged runtime', async () => {
  const root = await partialRepository(),
    script = path.join(root, 'desktop/agent-studio/scripts/prepare-runtime.mjs'),
    marker = path.join(root, 'desktop/agent-studio/runtime-dist/cli/preserved.txt');
  for (const name of [
    'prepare-runtime.mjs',
    'runtime-composition.mjs',
    'zcode-permission-metadata.mjs',
  ])
    await copyFile(
      path.join(repository, 'desktop/agent-studio/scripts', name),
      path.join(root, 'desktop/agent-studio/scripts', name)
    );
  await writeFile(
    path.join(root, 'apps/electron/resources/cli/index.js'),
    'function getCliPlatformKind() { return resolvePlatformKind("local"); }'
  );
  await writeFile(marker, 'PRESERVED_STAGED_RUNTIME');
  await assert.rejects(
    promisify(execFile)(process.execPath, [script], { windowsHide: true }),
    /CLI runtime assets missing/
  );
  assert.equal(await readFile(marker, 'utf8'), 'PRESERVED_STAGED_RUNTIME');
});
