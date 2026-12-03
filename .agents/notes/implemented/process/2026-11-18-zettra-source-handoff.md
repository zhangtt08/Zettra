# Hand off a buildable Zettra source snapshot

Status: implemented
Translation: current

[中文](2026-11-18-zettra-source-handoff.zh.md)

## Abstract

Zettra's source handoff records the actual CLI inputs and separates keyless builds from publisher-signed builds. Current onboarding steps accompany the build. Distributing the combined runtime still requires matching Flock source.

## 2026-11-30 public repository and binary review

The [public source manifest](https://github.com/zhangtt08/Zettra/blob/main/ZETTRA-SOURCE-SNAPSHOT.json) records v1.13.68, and the [releases page](https://github.com/zhangtt08/Zettra/releases) has no published releases. The local v1.13.71 source and portable archive checksums match the delivery manifest. The newer source needs to reach the public repository and build from a clean checkout. The existing tag workflow creates a changelog. Version metadata, release title, and Windows artifacts need a Zettra release path. The contribution guide still directs contributors to the upstream repository and issue forms. [Workflow](https://github.com/zhangtt08/Zettra/blob/main/.github/workflows/release.yml) · [Contribution guide](https://github.com/zhangtt08/Zettra/blob/main/CONTRIBUTING.md)

The WASM decoded from the v1.13.71 bundled CLI exactly matches `bundler/flock_wasm_bg.wasm` in the [Flock 0.4.4 npm package](https://www.npmjs.com/package/@loro-dev/flock-wasm/v/0.4.4). Its SHA-256 is `16ca0dfb77f559cc64115fec5afcb34b50a0b13548f40acdc8f91baf708b0d3a`. The npm archive includes the license, bindings, and generated files. This review did not locate the corresponding Rust source or build scripts. Before distributing the combined runtime with this component, follow the [distribution guide](../../../../desktop/agent-studio/docs/distribution.md) to supply corresponding source and build materials, or replace the dependency and validate the rebuilt package.

The local v1.13.71 EXE has Authenticode status `NotSigned`. The standard and compact UI suites each passed 452 interactions, and the EXE passed six isolated local checks. Clean Windows x64 validation still needs to cover installation, upgrades, data retention, and real Agent execution. Automatic updates also need the publisher's HTTPS feed, a Tauri update signature, and a verified upgrade.
