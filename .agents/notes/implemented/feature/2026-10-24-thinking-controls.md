# Carry thinking intensity with the turn

Status: implemented
Translation: current

[中文](2026-10-24-thinking-controls.zh.md)

## Abstract

The window could pick a model but not how hard it should think. Every builtin
agent already advertises that: a `reasoning_effort` (or `thought_level`) config
option, and — for models that publish it — a per-model ladder. The client now
returns those declarations and a turn can carry `configOptionValues`, so the
composer renders a thinking-intensity select whose choices follow the selected
model, plus any declared thinking/fast toggle. Verified against the Magpie Codex
provider: 94 models declare ladders, `auto/deepseek-v4.1-flash` offers
`["low","high"]`, and a turn sent with `reasoning_effort=high` made the engine
call `setSessionConfigOption(reasoning_effort=high)` and record
`lodyThoughtLevel: "High"` on the reply.

## Evidence

- Capability probe: `effortOption: reasoning_effort`, 94 models with ladders,
  target model ladder `["low","high"]`.
- Engine log: `applyAcpSessionRunConfig ... configOptions=1`,
  `setSessionConfigOption called (configId=reasoning_effort value=high)`,
  `ACP session config option set: reasoning_effort=high`.
- Assistant turn: `modelInfo._meta.lodyThoughtLevel = "High"`, reply `OK`.
- UI harness (28 assertions) proves the picker lists the model's ladder, that a
  boolean toggle appears when declared, and that the choice travels as
  `settings.reasoning_effort`.

## Decisions

- The choices come from the provider's declaration, never a hard-coded list:
  `declaredModelControls[model].effortValues` first, then
  `modelReasoningEfforts[model]`, and only when neither exists the option's own
  list (which describes the probed model).
- The option id is resolved from `category === 'thought_level'` or the
  `reasoning_effort` id, with the builtin default as fallback, so adapters that
  rename it still work.
- Settings are sent per turn as ACP `configOptionValues`; the engine validates
  them against the model actually selected and surfaces an `agent_warning` when
  the agent refuses part of it. The UI does not cache "applied" state.
- Switching provider resets the selection and the declarations; switching model
  re-derives the ladder.

## Limits

- Only reasoning effort was verified live. Permission mode (DSH advertises three)
  and plan mode are declared but have no picker yet.
- DSH declares `reasoning_effort` without a per-model ladder in the probe, so its
  picker falls back to the option's own list; that list belongs to the probed
  model.
- A silently ignored option would only surface as an agent warning; nothing marks
  the picker as unapplied.
