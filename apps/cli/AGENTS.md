# CLI Agent Guidelines

`CLAUDE.md` is a symlink to this file. Edit `AGENTS.md` only.
Root rules apply. [CLI overview](../../.agents/docs/cli-overview.md); scopes:
`src/{agent,commands,session,mcp,orchestration,preview,lib}`.

## Build and packaging

- CLI SSR uses native Node 22 TLA, never browser TLA transforms.
  Validate at `NODE_OPTIONS=--max-old-space-size=2048`, not a raised heap.
  Use per-package chunks, transitive assignment and CJS helper chunks.
  Keep maps and no app code in vendor chunks.

- The public CLI defaults to the local platform, discovers no deployment dotenv files, and must
  never initialize telemetry in local mode even if PostHog env vars are set.
- Dev and production layouts match: `index.js` with flat `claude-acp.js`,
  `codex-acp.js`, `lody-mcp-http-host.js` and `*-worker.js` siblings; owners resolve
  children beside `import.meta.url`. Keep absolute npm externals, `splitting: true`
  and the no-hoisting assertion.
- Import the CLI's own `version` from `@/pkg`, never a relative `../package.json`; the package
  `name` is `lody` in every composition.
- Optional desktop provenance comes from the compiled constant in `utils/desktop-build.ts`,
  never runtime env vars. File/hybrid log init records it at debug level.
- Keep `prepare:acp-adapters` before dev/Vite. Embed full `pnpm build` output with preset/WASM copies and checks; `build:bundle` is incomplete.
- Keep the [Node security floors](../../.agents/notes/implemented/bug-fix/2026-10-22-node-security-runtime-floor.md)
  aligned across engines/preinstall/CLI. `sqlite-runtime-support.ts` stays first.
  Electron skips only the version floor.
- Read [apps/electron/AGENTS.md](../electron/AGENTS.md) — embedded packaging, native deps/ABI,
  child runtime env, and the three places the Node pin moves together — before changing runtime
  deps, bundle externals, or spawning `process.execPath` with a filtered environment.

## State paths

- State roots use `getLodyDataDir()`/`ensureLodyDataDir()`, never `~/.lody`: honor
  `LODY_DATA_DIR` and OSS `.lody-oss`. Create the directory before git or an ACP cwd uses it.
  Derived host paths retain their stored separator; shape decides, never `process.platform`,
  because `dotlodyPath` crosses machines and alternate spellings do not match
  ([note](../../.agents/notes/implemented/bug-fix/2026-09-14-lody-data-dir-path-root.md)).

## Coding rules

- Prefer Effect v4 for new/refactored CLI code; follow the [Effect guide](../../.agents/docs/cli-effect-ts.md).
- Processes use `@lody/shared/node/process` (wiring: `src/platform/process-options`);
  [rules](../../packages/shared/src/node/AGENTS.md), enforced by `check:cli-process-boundary`.
- Strict tsconfig, no `any` or non-null assertions, Zod at every foreign boundary:
  context/cli-type-safety.md.
- After a remote prompt arrives, only correctness-critical setup may block before ACP
  `agent.prompt`; never await notifications, analytics, or UI summaries
  (context/cli-prompt-hot-path.md).
- Startup order/timing traces: context/cli-startup.md.
- The daemon file log always keeps `debug`, so a per-token or per-tick `logger.debug` evicts the 20 MB
  rotation window. Move it to `logger.trace` (`LODY_LOG_TRACE=1`) only if its subsystem's failures
  stay diagnosable without it; keep failing/slow branches at `debug`
  ([note](../../.agents/notes/implemented/architecture/2026-09-16-daemon-log-volume.md)).
- File logs use `createFileTransport`; a raw `DailyRotateFile` makes a full disk crash the daemon.
- A sync confirmation that fails on timeout waits ≥ `SYNC_CONFIRMATION_TIMEOUT_MS` (30s); waits
  that continue on timeout may be shorter.
- Read context/local-agent-ownership.md before changing local ports/sockets, daemon PID state,
  Electron/daemon startup, Supervisor retries, or Worker shutdown; health probes are observation
  only and never authorize PID killing.
- Read context/terminal-output-lifecycle.md before changing ACP terminal notification handling or
  history compaction.

## Cross-entry agent contracts

Before changing MCP tools or their callers, read
[src/mcp/AGENTS.md](src/mcp/AGENTS.md) for Session acceptance, reply bounds, and
execution/consent rules. These rules also bind CLI callers outside that directory.

- Child Sessions are one level deep. An independent Session created inside another persists exact
  provenance in `openedBySessionId`, plus `openedByRootSessionId` when the opener is a child Tab;
  never rewrite the exact opener to the root or treat either as `parentSessionId`.
- INVARIANT: reasoning effort and fast mode are per MODEL. Apply mode, then model, then dependent
  options, for both top-level and config-option selections. A probe's `configOptions` describe only
  its current model. Validate effort against the TARGET model using
  `getModelEffortChoices` (the stored per-model declaration first, then
  `modelReasoningEfforts`) and skip the resulting `validatedConfigIds` in
  `validateTurnConfigOptionValues`; dispatch what cannot be checked offline as requested. Keep
  runtime rejections in debug diagnostics. Codex/Claude effort, Fast and Plan rejections stay hidden;
  model rejections always emit `agent_warning` in the GUI. Claude Fable
  models omit Fast, so `fast=false` is skipped as a no-op while `fast=true` is dispatched.
- INVARIANT: `SessionManager` publishes `exit`/`terminated` only for `Session` instances a caller
  received. `MessageHandler` treats them as "the live turn's agent died" and finalizes the turn, so
  a `createAgent` failure detaches the instance BEFORE its cleanup `terminate`; otherwise a
  recovery such as the resume-to-replay fallback loses every update of the replacement agent
  ([note](../../.agents/notes/implemented/bug-fix/2026-09-11-failed-session-create-lifecycle-events.md)).
- `lody feedback` and MCP `lody_feedback` submit only caller-provided suggestion text and CLI
  version, platform, and architecture — never cwd, paths, hostname, environment, logs, prompts,
  history, or file contents. Keep obvious-secret rejection in the CLI and the hosted API boundary.

- Desktop switching/release/maintenance preserve private input ownership and the Host lease; follow [desktop rules](../../desktop/agent-studio/AGENTS.md).

## Agents, GitHub, and PR status

- Checkout branch observations belong to `session/workspace-git-service.ts`, independent of
  GitHub/PR support. Publish to the workspace owner, serialize probe plus write, and keep
  startup/file snapshot observation off the prompt/RPC critical path.

- ACP authentication rules: [src/agent/AGENTS.md](src/agent/AGENTS.md). A capability refresh after
  login proves credentials became usable and must finish inside the renderer's 300-second deadline.
- Agent `gh` auth for GitHub repo sessions is set up in `src/session/session-manager.ts`; the
  host-side credential-broker INVARIANT is in [worktree](src/session/worktree/AGENTS.md).
- Built-in provider auto-registration (`src/lib/lody.ts`) must wait for initial meta sync and a
  confirmed `syncMachineFlockDoc()` before `hasAgentConfig`/`createAgentConfig`, or a stale local
  doc creates duplicate configs; unconfirmed sync keeps a deferred backoff retry.
- `DEEPSEEK_BASE_URL` is a capability-bearing launch input: digest its exact value into the
  DeepSeek capability source version and thread the Agent config environment through every
  probe/session source-version derivation, so two endpoint catalogs never share a cache identity.
  Never put the API key or a derivative of it in that cache key.
- Pi extension scanning runs only the pinned runtime's read-only listing entry under a frozen
  default or saved-profile environment — never caller-supplied launch fields. Selections
  require the pinned extension-aware runtime (`piExtensionsProtocolVersion`), not a fallback.
- `src/lib/pr-poller/` compensates for the hosted GitHub webhook fan-out. Spec:
  `specs/pr-status-reconciler.md`; invariants: [pr-poller](src/lib/pr-poller/AGENTS.md).

- Automatically handed-off desktop segments retain their bounded inbound snapshot on each new input; accepted IDs keep their frozen prompt.
