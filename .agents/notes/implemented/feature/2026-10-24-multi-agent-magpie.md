# Drive any builtin agent and import Magpie per target

Status: implemented
Translation: current

[中文](2026-10-24-multi-agent-magpie.zh.md)

## Abstract

The desktop client was written for Codex alone: ownership checks, session filters
and the config lookup all named `codex`. DeepSeek Harness (agent type
`deepseek`) is a first-class builtin in Lody, and the Magpie runtime already
prepares Claude, Codex, Pi, DSH, Kimi, Grok and Bub, so the restriction was in
this client, not in the engine. The client now accepts any local builtin provider
and pins the agent through the config the caller chose; `addMagpieProvider` takes
a target list and creates one provider row per agent with `magpieGatewayUrl`; the
import dialog preselects DSH and Codex and lists the rest. Against the running
gateway DSH probed `authRequired: false` with 105 models and answered a real turn
with "OK", recording its route-encoded model id on the turn.

## Evidence

- Import `{ agents: ["deepseek", "codex"] }` created
  `DeepSeek Harness（Magpie）` and `Codex（Magpie）`, 105 gateway models each.
- DSH capability probe: `authRequired: false`, 105 models, 3 permission modes.
- DSH real turn: reply `OK`; the assistant turn's `modelInfo.modelId` is the
  requested `dsh-route:<base64 route+model>` value.
- The earlier Codex Magpie checks still hold (`magpie-verification.json`).

## Decisions

- `supported` in the catalog is now "the engine can launch this builtin", not
  "this build was tested with it". The honest gate moved to the capability probe
  and the per-turn result, which the UI already renders — a provider without
  credentials says so instead of being hidden.
- Ownership no longer filters on `agentType`; a session is pinned by the config
  id its turn was sent with, and `send` still refuses to change agent or cwd on
  an existing conversation.
- DSH reports model ids as `dsh-route:<base64 JSON [route, model]>`; the picker
  decodes the last segment for display and keeps the raw id as the value, so the
  agent still receives exactly what it advertised.
- Import is per target because Magpie supplies different launch material per
  agent (env for Codex/DSH/Claude/Bub, generated config files for Kimi/Grok/Pi).

## Limits

- Only DSH and Codex were exercised against a live gateway. Claude, Pi, Kimi,
  Grok and Bub rows can be created, but their adapters were not run in this round.
- DSH needs its npx-managed package; the first probe may need network or a warm
  npm cache.
- Reasoning/permission pickers per agent are still absent from the UI; DSH
  advertises three permission modes that the composer does not offer.
- The packaged 0.3.4 window was launch-checked while the user's 0.3.3 instance
  held the engine sockets, so no live engine run was repeated against the new
  package; protocol evidence comes from the isolated runs above and UI behaviour
  from the stub harness (25 assertions).
