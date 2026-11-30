# Hide Magpie connections without models

Status: implemented
Translation: current
[中文](2026-11-27-zettra-hide-empty-magpie.zh.md)

## Abstract

A configured Magpie binding is selectable only after it yields models. A native ACP connection can still use its own default. The composer, handoff and collaboration forms share this eligibility rule. If a selected gateway loses its catalog while drafting, the composer prefers the matching native Agent. Existing conversations retain their configuration ID and show the unavailable model state.

Background discovery still checks hidden gateway configurations. A successful probe can make the connection selectable, and an older directory response cannot overwrite newer evidence that it has no usable models.
