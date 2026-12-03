# Update shipped Windows runtime dependencies

Status: implemented
Translation: current
[中文](2026-12-02-zettra-windows-runtime-update.zh.md)

## Abstract

The Windows CLI and desktop runtime lock the patched cross-spawn and ws releases. The CLI also updates undici 6 and the tar archive extractor. Exact version exceptions admit these reviewed releases while the normal minimum release age still applies elsewhere.

A clean PATH reproduced DeepSeek Harness registration followed by a missing npx program. The desktop now reports that prerequisite next to the Agent connection. A portable npm experiment was dropped after the public package audit exposed additional advisories.

The ACP, managed Agent and preview unpackers use tar 8's stream input. DeepSeek Harness configuration writes retry transient Windows file-sharing conflicts with a bounded atomic rename.

The source archive exposed a fresh-build dependency on generated ACP core files. The CLI preparation script now builds the ACP core workspace before its consumers, including in a checkout installed without lifecycle scripts.

On Windows, DeepSeek Harness now checks standard Node.js installation directories when the inherited absolute PATH entries do not provide an npx launcher. The CLI and desktop session launches share the same lookup. Standalone Node.js with npm is still the prerequisite. Existing broken PATH launchers retain their explicit failure, and relative paths and the workspace are excluded from this lookup.
