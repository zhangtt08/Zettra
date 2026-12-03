# Agent Studio workspace reference

The desktop uses local Windows fonts and Zettra's mark. The native Agent and Magpie catalogs supply the user-visible models and capabilities.

Visual previews in the delivery folder use synthetic history. Runtime and package checks use the actual built executable; previews alone do not establish engine or Agent availability.

## Desktop typography and surfaces

The heading, messages, and composer share a column capped at 44 rem. The composer shows the workspace, permissions, Agent, and model in both views. Searchable model choices open directly, with provider-supported reasoning in the same popup. The reply uses 16 px type at 1.75 line spacing. User-message timestamps and copy actions sit below the bubble. The latest-message button appears on scrolling back.

Each assistant turn groups tool records in an expandable summary. When a reply has text, the Agent name sits above that text. Active and failed work get separate status labels. Expanded records give the title and status separate columns. Permission requests stay in the conversation flow. Code and wide tables scroll within the reading column.

Pinned and favorite conversations form collapsible groups above recent conversations. A pinned favorite appears once. Recent conversations use a continuous list with quiet timestamps, and active conversations use a small readable status indicator. Settings uses a single modal with categories across the top and a scrollable detail area. Closing it restores the invoking control.

Paper gray is the light canvas and cool graphite is the dark canvas. Slight changes in tone distinguish the sidebar, reading area and forms. Use muted green for focus, selection and the primary action on the light theme. Use muted gray-green for focus and a light primary action on graphite. The empty composer uses a quieter send control. Use a thin border on the composer and a subdued shadow on floating surfaces.

Relay steps show the Agent and phase at a glance. Full assignments use an expandable row with 14 px text and generous line spacing. An interruption uses neutral text and a thin semantic accent, with any immediate action visible next to the other task controls.

The home composer focuses the draft and labels Send. The plus menu opens attachment, assignment, and collaboration actions. The workspace picker links to workspace management. An empty Agent catalog offers a connection action. Use @ to choose an available Agent. A single assignment routes the message and line-leading assignments in the same draft form an ordered relay.

In the composer, relay starts with one collapsed summary showing its execution mode and participant count. Expanded settings group the execution mode and participant checkboxes. Each selected Agent's model control sits with that Agent.

Design references include the local Agent screenshots, T3 Code's pinned and recent thread hierarchy, and OpenCode's tool disclosure. [T3 Code sidebar](https://github.com/pingdotgg/t3code/blob/main/docs/user/thread-sidebar.md) · [OpenCode session UI](https://github.com/anomalyco/opencode/blob/v1.1.4/packages/ui/src/components/session-turn.tsx)
