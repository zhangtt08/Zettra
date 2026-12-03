# Check GitHub for new Zettra releases

Status: implemented
Translation: current
[中文](2026-11-30-zettra-github-updates.zh.md)

## Abstract

Zettra's updater previously needed a configured HTTPS endpoint. The desktop now checks the public GitHub repository for stable releases when a custom source is absent, compares versions, and shows a desktop notification and a sidebar entry. A GitHub release can be opened for its notes. A matching signed update manifest makes the existing in-app installation path available, including verification and the runtime idle gate.

Automatic notices are deduplicated by version. Saving the automatic-check preference retains the configured update source. The UI harness uses synthetic release events, and Rust tests cover stable version selection and manifest discovery. Existing distribution requirements still apply when publishing an installer.
