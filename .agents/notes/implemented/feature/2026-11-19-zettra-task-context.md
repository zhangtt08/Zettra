# Conversation agreements and context preview

- Desktop host owns revisioned notes per conversation. The CLI inserts them before the normal request, alongside existing project context. The stored user-visible input does not include the note.
- The relay freezes its agreement when created. Already-accepted turns keep the prepared prompt even when an agreement changes, and an initial draft retry never replaces a newer agreement.
- For a selected different Agent, the preview reads the same historical selection without dispatch. The first turn can include up to 24,000 bytes of sourced excerpts. Later turns use up to 6,000 bytes and keep the full source snapshot available.
- Verify with the compact Chromium harness and the local owner plus synthetic ACP context-graph suite.
