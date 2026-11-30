# Agent Studio workspace reference

The desktop uses local Windows fonts and Zettra's mark. The native Agent and Magpie catalogs supply the user-visible models and capabilities.

Visual previews in the delivery folder use synthetic history. Runtime and package checks use the actual built executable; previews alone do not establish engine or Agent availability.

## Desktop typography and surfaces

The home mark and task heading sit above the composer. The workspace control stays at the top of the pane and shows the assigned workspace in an existing conversation. New-conversation permissions belong with the Agent and model controls. Use a 16 px input with bounded automatic growth, 15 px reply text with 1.72 line spacing, and 24 px settings page titles. Use Segoe UI and Microsoft YaHei UI for the conversation. The sticky conversation title scales from 18 to 22 px. The workspace and composer align within a 760 px cap, with a narrower reading measure for replies. User-message timestamps and copy actions sit below the compact bubble.

Each assistant turn groups tool records in an expandable summary. The Agent name shares that line when tools are present. Active and failed work get separate status labels. The current operation uses its own line, and expanded records give the title and status separate columns. Permission requests stay in the conversation flow. Code and wide tables scroll within the reading column.

Paper gray is the light canvas and cool graphite is the dark canvas. Slight changes in tone distinguish the sidebar, reading area and forms. Use muted green for focus, selection and the primary action on the light theme. Use muted gray-green for focus and a light primary action on graphite. The empty composer uses a quieter send control. Use a thin border on the composer and a subdued shadow on floating surfaces.

Relay steps show the Agent and phase at a glance. Full assignments use an expandable row with 14 px text and generous line spacing. An interruption uses neutral text and a thin semantic accent, with any immediate action visible next to the other task controls.

The composer opens in conversation mode and keeps collaboration actions in the plus menu. Use @ to choose an available Agent. A single assignment routes the message and line-leading assignments in the same draft form an ordered relay.

In the composer, relay starts with one collapsed summary showing its execution mode and participant count. Expanded settings group the execution mode and participant checkboxes. Each selected Agent's model control sits with that Agent.

Design references include the local DeepSeek Harness conversation screenshot, Codex's desktop workflow, OpenCode's tool disclosure, and Qoder's visible work status. [Codex app](https://openai.com/index/introducing-the-codex-app/) · [OpenCode session UI](https://github.com/anomalyco/opencode/blob/v1.1.4/packages/ui/src/components/session-turn.tsx) · [Qoder Agent mode](https://docs.qoder.com/user-guide/chat/agent)
