import { mkdir, readFile, writeFile, copyFile, unlink } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { stageUiLibraries } from "./ui-libraries.mjs";
import { collectNotices } from "./collect-notices.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const dist = path.join(root, "dist");

await mkdir(dist, { recursive: true });
// Stage the production desktop UI; the earlier design prototype remains separate.
let html = await readFile(path.join(root, "ui", "app.html"), "utf8");
html = html.replace(
  '<html lang="zh-CN">',
  '<html lang="zh-CN" class="desktop-app">',
);
html = html.replace(
  '<link rel="stylesheet" href="./studio.css" />',
  '<link rel="stylesheet" href="./studio.css" />\n<link rel="stylesheet" href="./desktop.css" />',
);
html = html.replace(
  '<script type="module" src="./app.js"></script>',
  '<script type="module" src="./app.js"></script>\n<script type="module" src="./desktop.js"></script>',
);
html = html.replace('<body>', `<body>
    <div class="window-titlebar" aria-label="窗口栏">
      <div class="window-drag-area" data-tauri-drag-region></div>
      <div class="window-controls">
        <button id="window-minimize" aria-label="最小化" title="最小化"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8h10"/></svg></button>
        <button id="window-maximize" aria-label="最大化" title="最大化"><svg viewBox="0 0 16 16" aria-hidden="true"><rect x="3.5" y="3.5" width="9" height="9"/></svg></button>
        <button id="window-close" aria-label="关闭窗口" title="关闭窗口"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m3 3 10 10M3 13 13 3"/></svg></button>
      </div>
    </div>`);
await writeFile(path.join(dist, "index.html"), html);
for (const retired of ["schedules-ui.js", "notices-ui.js"]) {
  await unlink(path.join(dist, retired)).catch((error) => { if (error.code !== "ENOENT") throw error; });
}

const desktopAssets = [
  "app.css", "studio.css", "desktop.css", "app.js", "desktop.js",
  "runtime-ui.js", "runtime-messages.js", "workspace-snapshots.js", "diagnostics.js",
  "archives-ui.js", "commands-ui.js", "agent-mentions.js", "collaboration-ui.js", "review-ui.js", "parallel-ui.js", "project-context-ui.js",
  "message-renderer.js", "attachments-ui.js", "picker-menus.js", "agent-display.js",
  "notice.html", "notice.css", "notice.js", "zettra-mark.png", "zettra-wordmark.png",
];
await Promise.all(desktopAssets.map((file) => copyFile(path.join(root, "ui", file), path.join(dist, file))));
const uiNotices = await stageUiLibraries(root, dist);
await collectNotices(root, dist, uiNotices);
console.log("Prepared the Zettra chat UI for Tauri.");
