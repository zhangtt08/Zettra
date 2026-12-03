import { readFile } from 'node:fs/promises';

const root = new URL('../', import.meta.url);
const stableTag = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

const tag = process.argv[2];
if (!stableTag.test(tag || '')) {
  throw new Error('Expected a stable Zettra tag such as v1.13.77.');
}

const expected = tag.slice(1);
const [desktop, lock, tauri] = await Promise.all(
  ['package.json', 'package-lock.json', 'src-tauri/tauri.conf.json']
    .map(async (file) => JSON.parse(await readFile(new URL(file, root), 'utf8'))),
);
for (const [field, value] of Object.entries({
  'package.json version': desktop.version,
  'package-lock.json version': lock.version,
  'package-lock.json root package version': lock.packages?.['']?.version,
  'tauri.conf.json version': tauri.version,
})) {
  if (value !== expected) throw new Error(`${field} must match the release tag ${tag}.`);
}
console.log(`Zettra desktop release metadata matches ${tag}.`);
