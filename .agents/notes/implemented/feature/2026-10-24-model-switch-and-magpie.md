# Switch models per turn and import a local Magpie provider

Status: implemented
Translation: current

[中文](2026-10-24-model-switch-and-magpie.zh.md)

## Abstract

Same-agent model switching needed no new engine path: a user turn already carries
`inputConfig.modelId`, and the engine applies it through
`applyAcpSessionRunConfig` before prompting, persisting the agent-confirmed
result on the turn. What was missing was a usable surface — one model in the
picker, no filter for large catalogs, and no sign of which model served a reply.
At the same time the builtin Codex lost its credentials: CC Switch wrote a
`[model_providers.custom]` block but no `model_provider` selector, and this Codex
build ignores `experimental_bearer_token`, so the ACP probe answers
"Authentication required". The desktop now imports the user's local Magpie
gateway as an ordinary Codex provider: one row with `magpieGatewayUrl`, and the
engine fetches the gateway's catalog, writes a Codex model catalog and launches
with the public `magpie-lody` token. Against the running gateway this produced
105 models, `authRequired: false`, a real "OK" reply from
`auto/deepseek-v4.1-flash`, and a second turn that switched to
`auto/gpt-6.1-sol` and surfaced the provider's own entitlement error.

## Decisions

- Import is a provider write, not a new execution path:
  `upsertMachineAgentConfig(repo, workspaceId, { cliType: 'builtin', agentType:
  'codex', magpieGatewayUrl })`. The gateway is normalised by
  `normalizeMagpieGateway` (loopback only) and read through `readMagpieModels`,
  which checks `/api/hello` before trusting `/v1/models`.
- The Agent picker lists every builtin provider with `supported` and `viaMagpie`.
  A Magpie provider is preferred at startup because it carries its own
  credentials; the builtin Codex row stays listed and still needs OpenAI auth.
- Model choice is per turn and visible: the assistant label uses the turn's
  `modelInfo`, so a switch is verifiable after the fact rather than inferred from
  the picker. Catalogs over twelve entries get a filter box.
- Model-dependent options are left to the engine: `applyAcpSessionRunConfig`
  re-validates reasoning/fast against the selected model and records an
  `agent_warning` when the agent refuses part of it. The UI does not offer those
  pickers yet, and does not pretend the selection always applies.

## Evidence

- `chatMagpie` against `http://127.0.0.1:3425`: 105 models, provider row created.
- `chatRefresh` on that provider: `authRequired: false`, 105 models.
- Turn 1 (`auto/deepseek-v4.1-flash`): reply `OK`, turn `modelInfo.modelId`
  equal to the requested model.
- Turn 2 (`auto/gpt-6.1-sol`): the turn records the requested model and the
  provider rejects it — "model [gpt-6.1-sol] is not allowed for user type
  [personal_free_user]" — shown verbatim by the failure renderer.

## Limits

- A listed model is not an entitled model. The gateway returns 105 entries for
  this account, and at least one is rejected upstream; the UI cannot predict that.
- Only the Codex target is imported here. The engine already knows how to prepare
  Claude, Pi, DSH, Kimi and Grok Magpie runtimes, but this dialog creates a Codex
  provider only.
- Reasoning/fast pickers per model are not implemented; rejections appear as
  agent warnings in history, and the UI does not render them yet.
- The builtin Codex remains unauthenticated on this machine; the 4-check
  `chat-integration.json` predates the loss of that OpenAI login and was not
  re-run against Magpie.
