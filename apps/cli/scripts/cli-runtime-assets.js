import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const CLI_RUNTIME_ASSETS = [
  'deepseek-acp.js',
  ...['standard', 'ptc', 'minimal', 'cordis'].map(
    (name) => 'deepseek-agent-presets/' + name + '.yml'
  ),
  'zstd.wasm',
];

/** Runnable bundles need provider data and compression WASM, not only JS entries. */
export function assertCliRuntimeAssets(directory) {
  const presetDirectory = path.join(directory, 'deepseek-agent-presets');
  let presetDirectoryValid = false;
  try {
    const stat = fs.lstatSync(presetDirectory);
    presetDirectoryValid = stat.isDirectory() && !stat.isSymbolicLink();
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const invalid = CLI_RUNTIME_ASSETS.filter((file) => {
    if (file.startsWith('deepseek-agent-presets/') && !presetDirectoryValid) return true;
    try {
      const stat = fs.lstatSync(path.join(directory, file));
      return !stat.isFile() || stat.isSymbolicLink() || stat.size === 0;
    } catch (error) {
      if (error.code === 'ENOENT') return true;
      throw error;
    }
  });
  if (invalid.length)
    throw Error(
      'CLI runtime assets missing or invalid: ' +
        invalid.join(', ') +
        '. Run the complete CLI build before embedding.'
    );
  if (!WebAssembly.validate(fs.readFileSync(path.join(directory, 'zstd.wasm'))))
    throw Error('CLI runtime asset zstd.wasm is not a valid WebAssembly module');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  assertCliRuntimeAssets(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../dist'));
  console.log('CLI provider presets and compression WASM verified.');
}
