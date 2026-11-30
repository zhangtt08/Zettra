# Agent Studio: continuous conversation UI proposal

Status: proposed
Translation: current

[中文](2026-10-24-agent-studio-ui.zh.md)

## Abstract

The requested desktop experience keeps one conversation visible while selecting different Agents and models, and should eventually release inactive Agent processes. A standalone interactive UI proposal follows the supplied soft white, coral and lilac reference, adding project management and selectors without changing Lody's production runtime. Source inspection confirms existing model switching, history recovery, Agent collaboration and Magpie infrastructure, but does not establish cross-Agent native-context transfer or immediate teardown on switching. The prototype preserves visible messages and drafts only; runtime integration and its lifecycle guarantees remain proposed.

## Scope and design

The [preview](../../../../design/agent-studio/README.md) uses a stable navigation column, a welcome/conversation center and recent conversations on the right. Project, Agent and model choices sit in the composer. It omits the reference image's decorative outer margins. A warm four-petal mark and restrained coral accents carry the visual identity; rounded cards and quiet borders follow the reference. Responsive breakpoints collapse the history column and then use a navigation drawer.

The preview has no external dependencies and no network access beyond its own assets. It stores synthetic examples and browser-authored UI data in a dedicated localStorage key. It never reads native Agent profiles or credentials, invokes models, starts or terminates processes, or enables scheduled execution. Magpie models are visibly marked examples. Keeping it independent allows visual review without modifying the large existing renderer or misrepresenting unfinished execution behavior.

## Source evidence

Audit baseline: Lody commit `725f843fbc8adc5f6e76403465b650debd596311`.

| Concern             | Existing behavior and integration seam                                                                                                                                                                                                                                                                                                    |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Model changes       | `apps/cli/src/session/acp-session-config-applier.ts`, around lines 146–166, applies `unstable_setSessionModel` to the current ACP session. Adapter capability still governs support.                                                                                                                                                      |
| Agent changes       | `apps/cli/src/session/session-execution-service.ts`, around 5692–5705, rejects mismatched agent types with `agent_type_mismatch`; resume retains the original `agentConfigId`. The general same-conversation provider swap is additional work.                                                                                            |
| History recovery    | The same service, around 5730 and 5887, selects the original native session and has replay fallback. `packages/shared/src/replay-prompt-builder.ts` defaults to 100,000 characters and may omit tool output/thinking and truncate; replay is not lossless native-state migration.                                                         |
| Agent collaboration | `apps/cli/src/mcp/lody-mcp-server.ts` registers history tools; `apps/cli/src/mcp/session-history-handler.ts` provides bounded reads across independent sessions. This is distinct from replacing the executing Agent.                                                                                                                     |
| Resource release    | `apps/cli/src/lib/session-gc-manager.ts` defaults to a 20-minute idle timeout and one-minute sweeps with active/background-work exemptions. `apps/cli/src/session/session.ts` owns an existing termination entry. Immediate release on switching is not the current policy.                                                               |
| Magpie              | `apps/cli/src/agent/magpie-runtime.ts` validates `/api/hello` and `/v1/models`, then prepares provider-specific runtimes and catalogs. The [import contract](../../../../specs/magpie-provider-import.md) requires local desktop confirmation, isolated profiles, fixed loopback mappings and no hot reload guarantee for running Agents. |
| Projects            | `apps/cli/src/commands/project.ts` provides project operations; session execution resolves project work directories. Production UI should consume existing project capabilities.                                                                                                                                                          |

## Proposed execution integration

Keep the outer conversation ID and authoritative history stable, with a replaceable Agent-native execution instance below it. A future switch must persist the handoff input, finish or cancel in-flight work under explicit policy, stop the owned old instance, confirm release, then start the chosen compatible Agent/model and supply bounded handoff material. Failure must retain the conversation and report which instance is still owned. Neither a model selector nor a UI status indicator proves process termination or complete context fidelity.

Use the existing model-configuration applier and Magpie import/runtime preparation rather than a second model gateway. Refresh the catalog explicitly and respect adapter compatibility; do not assume every model works with every Agent. The prototype filters example choices but does not validate actual adapter capabilities. Production components should follow `packages/components` StyleX, i18n and `@lody/ui` contracts, preserving existing submission, attachment and history ownership.

## Validation and limits

Syntax checks pass for the preview JavaScript and server. Browser verification covers opening the UI, selecting an Agent and model, creating a conversation, switching Agent/model while preserving messages and an unsent draft, reloading that state, creating a project and opening project management. Desktop and narrow/mobile layouts are inspected separately; these checks exercise the prototype, not Lody's native runtime.

The root package-manager command attempted dependency preparation and encountered uninitialized ACP workspace submodules. A direct read-only docs check ran and reported 117 repository errors and 40 warnings, including missing submodule source links; none named the new note or preview. The available Node 24.19.0 is also below this checkout's declared 24.x runtime floor. Full Electron build, native Agent execution, real model switching, Magpie connectivity and process shutdown are not validated by this UI-only change. No production guarantees or Spec approval are asserted, and no upstream PR was created.
