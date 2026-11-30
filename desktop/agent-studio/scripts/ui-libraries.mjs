import { readFile, readdir, copyFile, mkdir, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";

export async function stageUiLibraries(root, dist) {
  const baseline = JSON.parse(await readFile(path.join(root, 'open-source-baseline.json'), 'utf8'));
  await mkdir(path.join(dist, 'vendor'), { recursive: true });
  const notices = [], manifest = [];
  for (const library of baseline.libraries) {
    const base = path.join(root, 'node_modules', library.name);
    const pkg = JSON.parse(await readFile(path.join(base, 'package.json'), 'utf8'));
    if (pkg.version !== library.version) throw new Error(`Unreviewed UI dependency: ${library.name}@${pkg.version}`);
    const target = path.join(dist, 'vendor', `${library.name}.js`);
    await copyFile(path.join(base, library.module), target);
    const licenses = (await readdir(base)).filter((name) => /^(license|copying|notice)([._-]|$)/i.test(name));
    if (!licenses.length) throw new Error(`Missing license: ${library.name}`);
    notices.push(`\n${library.name} ${pkg.version}\nSource: ${library.repository}/tree/${library.commit}\n`);
    for (const name of licenses) notices.push(await readFile(path.join(base, name), 'utf8'));
    manifest.push({ name: library.name, version: pkg.version, commit: library.commit, sha256: createHash('sha256').update(await readFile(target)).digest('hex') });
  }
  notices.push('\nClipboard fallback adapted from NextChat app/utils.ts, commit 1d3dc331512929a4b1d3e82354e72acce33b5c7a.\n' + await readFile(path.join(root, 'third-party/NextChat-LICENSE.txt'), 'utf8'));
  await writeFile(path.join(dist, 'vendor/manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  return notices.join('\n');
}
