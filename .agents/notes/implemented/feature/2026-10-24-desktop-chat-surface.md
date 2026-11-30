# Ship the desktop chat surface

Status: implemented
Translation: current

[中文](2026-10-24-desktop-chat-surface.zh.md)

## Abstract

The desktop window still rendered the design prototype, so a verified chat
protocol had no way to reach a user. The desktop app now owns its page
(`ui/app.html` + `app.js`) and shares only `studio.css` with the prototype, which
keeps its demo for browser previews. The page lists real sessions, renders turns
with a streaming caret, asks the user to answer tool permissions, and can stop a
turn; the engine dialog from v0.2 stays as the only start/stop/project entry.
`chatReady` now means a real catalog plus a successful capability probe, and the
native smoke invariant was corrected: reading `status` at launch may warm the
command bridge, but the engine daemon still must not start before the user asks.
Verified by a stubbed-invoke DOM harness (14 checks) and the real WebView2 smoke
run (12 checks); a chat turn driven through the window is still unverified.

## Why a separate page

`design/agent-studio/studio.js` is a 855-line demo with its own localStorage
state, seeds and submit handlers. Hooking real data into it would mean either
fighting its render loop or branching every function. The desktop page reuses the
prototype's classes and tokens, so the look stays the same while the logic is
real. The prototype stays untouched and keeps previewing without an engine.

## Decisions

- One in-flight read per turn: `chatRead` polls every 700ms only while a turn is
  running, and stops on `finished`/`endedAt`, on failure, or when the user opens
  another session. No request is sent while the poll is idle.
- A failed or unknown send is never retried automatically; the error text says to
  refresh the conversation and check the original input.
- The permission card lists exactly the options the engine offered and marks the
  one-shot grant as primary. The UI never chooses an option for the user and
  never answers a request it did not render.
- `chatReady` is computed from evidence (`chatCatalog` non-empty, then
  `chatRefresh` without `authRequired` and with models), reset on start/stop.
  Previously `status` returned `true` as soon as the sockets were healthy.
- Launch reads `status` so a restarted UI shows the real engine state. That warms
  the bridge process; the engine stays stopped. The native smoke assertion changed
  from "no runtime process" to "at most the bridge, and the engine reports
  stopped" — the old wording described the v0.2 UI, not the product invariant.

## Evidence

- `desktop/agent-studio/tests/ui-harness/` serves the built page with a stubbed
  `invoke` and drives it in headless Chrome: session list, history, streaming
  caret, permission card + chosen option, project attached to the next turn, stop
  naming the active session (14 assertions, report `ok: true`).
- `tests/native-smoke.js` (`PHASE=runtime`) passes 12 checks in the real WebView2:
  shared UI rendered, decorations off, three window controls, drag region only
  bridge warm, engine stopped, honest `chatReady`, job membership, Chinese-path
  project, job drained on stop, restart, no JS errors.
- The bridge protocol behind those clicks is the same one
  `chat-integration.mjs` exercises against the real engine.

## Follow-up (0.3.1)

The first shipped window exposed every turn affordance except the agent itself, and
carried stop as a second button beside send. The composer now has three pickers —
Agent, project, model — and one button that is send while idle and stop while a
turn runs. `chatCatalog` lists every builtin provider with a `supported` flag;
only Codex is wired end to end, so the picker shows the others as
"尚未接入" and refuses to select them. An open conversation locks the Agent picker
because the client still refuses to change agent or cwd on an existing session.
The stub harness grew to 19 assertions for these paths; the native smoke run was
re-run and passed 12/12 (one earlier run timed out at the start transition and did
not reproduce, which is why the check now reports the page state on failure).

## Limits

- No automated run drives a real model turn through the window; the UI↔bridge
  seam is covered by the stub harness and the bridge↔engine seam by the acceptance
  script.
- Only the latest 40 turns are read; there is no earlier-page control yet.
- The project picker resets on restart, and an existing conversation cannot change
  its project or model from the UI (the client refuses both by design).
- Stop is verified as a bridge call and in the harness; cancelling a live model
  turn remains the open part of phase C.
