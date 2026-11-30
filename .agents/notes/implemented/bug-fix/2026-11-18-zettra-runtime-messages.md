# Keep runtime diagnostics out of Zettra product messages

Status: implemented
Translation: current

[中文](2026-11-18-zettra-runtime-messages.zh.md)

## Abstract

Connection and Agent failures could relay raw named-pipe errors into chat and settings. Zettra now projects technical failures into actionable messages at the UI boundary. The settings disclosure shows the latest diagnostic category and attribution and opens the bundled license files.

## Implementation

The shared presenter covers rejected commands, returned status fields, collaboration snapshots and failed chat turns. It keeps only a diagnostic category, operation and component. Conversation text, protocol names, permissions and runtime bytes stay intact. The UI harness injects a named-pipe failure and checks the two surfaces, retry and support disclosure.
