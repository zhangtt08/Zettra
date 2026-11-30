# Prioritize the current Agent's models on startup

Status: implemented
Translation: current
[中文](2026-11-26-zettra-startup-model-sync.zh.md)

## Abstract

The desktop renders the last successful local catalog immediately. As soon as the runtime is ready, it checks the selected native Agent before waiting for the full directory or installed-Agent discovery. The rest of discovery runs in the background. A late directory response can update Agent metadata, but its older capability rows can't replace newer native models, permissions, or reasoning controls.

On a first launch, the composer shows that it is reading the models until the directory or a probe can report them. The native background warm-up respects an explicit stop and checks window visibility.
