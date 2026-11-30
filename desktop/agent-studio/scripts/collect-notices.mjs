import { execFileSync } from "node:child_process";
import {
  copyFile,
  mkdir,
  readFile,
  readdir,
  writeFile,
} from "node:fs/promises";
import path from "node:path";

export async function collectNotices(root, dist, uiNotices = "") {
  const host = execFileSync("rustc", ["-vV"], { encoding: "utf8" })
    .split(/\r?\n/)
    .find((line) => line.startsWith("host: "))
    ?.slice(6);
  const target =
    process.env.TAURI_ENV_TARGET_TRIPLE ??
    process.env.CARGO_BUILD_TARGET ??
    host;
  if (!target)
    throw new Error(
      "Could not determine the Rust target for dependency notices.",
    );
  const metadata = JSON.parse(
    execFileSync(
      "cargo",
      [
        "metadata",
        "--manifest-path",
        path.join(root, "src-tauri/Cargo.toml"),
        "--format-version",
        "1",
        "--filter-platform",
        target,
        "--locked",
      ],
      { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
    ),
  );
  const nodes = new Map(metadata.resolve.nodes.map((node) => [node.id, node]));
  const included = new Set();
  function visit(id) {
    if (included.has(id)) return;
    included.add(id);
    for (const dependency of nodes.get(id)?.dependencies ?? [])
      visit(dependency);
  }
  visit(metadata.resolve.root);
  const packages = metadata.packages
    .filter((pkg) => included.has(pkg.id) && pkg.id !== metadata.resolve.root)
    .sort((a, b) =>
      `${a.name}@${a.version}`.localeCompare(`${b.name}@${b.version}`),
    );
  const sections = [
    "Zettra — third-party source notices\nGenerated from the locked Windows Rust dependency graph, including build dependencies.\n",
  ];
  for (const pkg of packages) {
    const directory = path.dirname(pkg.manifest_path);
    const files = (await readdir(directory, { withFileTypes: true }))
      .filter(
        (entry) =>
          entry.isFile() &&
          /^(license|copying|notice)([._-]|$)/i.test(entry.name),
      )
      .map((entry) => entry.name);
    if (pkg.license_file && !files.includes(pkg.license_file))
      files.push(pkg.license_file);
    const texts = await Promise.all(
      files
        .sort()
        .map(
          async (file) =>
          `--- ${path.basename(file)} ---\n${await readFile(path.resolve(directory, file), "utf8")}`,
        ),
    );
    sections.push(
      `\n${"=".repeat(72)}\n${pkg.name} ${pkg.version}\nLicense: ${pkg.license ?? "see included license"}\nSource: ${pkg.repository ?? `https://crates.io/crates/${pkg.name}/${pkg.version}`}\n\n${texts.join("\n\n")}\n`,
    );
  }
  sections.push(uiNotices);
  const destination = path.join(dist, "notices");
  await mkdir(destination, { recursive: true });
  await writeFile(
    path.join(destination, "THIRD-PARTY-NOTICES.txt"),
    sections.join("\n"),
  );
  await copyFile(
    path.resolve(root, "../../LICENSE"),
    path.join(destination, "LICENSE"),
  );
}
