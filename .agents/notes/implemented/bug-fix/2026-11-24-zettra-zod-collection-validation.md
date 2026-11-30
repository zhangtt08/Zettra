# Use the fixed Zod validation runtime

Status: implemented
Translation: current
[中文](2026-11-24-zettra-zod-collection-validation.zh.md)

## Abstract

Build Zettra with Zod 4.6.7 in the CLI and desktop runtime dependency graphs. This keeps peers on one schema implementation and removes the older pinned version affected by the memory exhaustion advisory. Preserve the other pinned versions in the workspace lock and use both package managers' frozen install paths for verification.

[Advisory](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5)
