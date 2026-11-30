import { readFile } from 'node:fs/promises';
import path from 'node:path';

export async function assertLocalCliComposition(cli) {
  const entry = await readFile(path.join(cli, 'index.js'), 'utf8');
  const linked = [...entry.matchAll(/from\s+"(\.\/chunks\/[\w@.+-]+\.js)"/g)].map((match) => match[1]);
  const chunks = await Promise.all([...new Set(linked)].map((file) => readFile(path.join(cli, file), 'utf8')));
  // Rollup may move this selector to a shared chunk when adding a standalone entry.
  if (!/function getCliPlatformKind\(\)\s*\{\s*return resolvePlatformKind\("local"\);\s*\}/.test([entry, ...chunks].join('\n'))) {
    throw new Error('Build the local source CLI before preparing the desktop runtime');
  }
}
