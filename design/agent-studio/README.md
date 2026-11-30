# Agent Studio UI preview

This is the first visual proposal for a Lody desktop redesign. It follows the supplied soft, minimal three-column reference without its outer background margins. It is an independent, dependency-free prototype inside the Lody checkout; the production Electron renderer and runtime remain unchanged.

The [Tauri desktop shell](../../desktop/agent-studio/README.md) now packages these shared assets with native integrated window controls. The browser preview below remains useful for visual iteration; neither entry connects the real Agent runtime yet.

Run from the repository root:

```powershell
node design/agent-studio/serve.mjs
```

Open [the local preview](http://127.0.0.1:4317). The server binds only to loopback and serves four allowlisted UI assets. The prototype makes no model, cloud or Magpie requests.

The preview includes the welcome page, a continuous chat surface, project creation/editing, recent conversation search, bookmarks, Agent and compatible example-model selection, context inspection, preference controls and schedule drafts. Messages, selection, project metadata and drafts persist in this browser. Attachments display filenames only and are not uploaded. Model replies and active processes are not simulated as real execution; notices distinguish examples from the future runtime integration.

Design tokens: canvas `#FDFCFC`, white `#FFFFFF`, ink `#161A23`, coral `#FF967E`, peach `#FFF0EB`, lilac `#A999DF`. Chinese display typography uses Microsoft YaHei UI / PingFang SC, with Segoe UI for the UI body. The four-petal warm/lilac mark is the central signature. Layout adapts from desktop three columns to a compact two-column shell and a mobile navigation drawer.

The source audit, integration seams and validation limits are recorded in the [bilingual design note](../../.agents/notes/proposed/feature/2026-10-24-agent-studio-ui.zh.md). The prototype's browser storage is separate from real Lody data. Production integration should use the existing StyleX tokens, i18n, `@lody/ui` controls and real session/project capabilities rather than copying this standalone stylesheet into the renderer.
