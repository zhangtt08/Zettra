# Assign Agents from the conversation composer

Status: implemented
Translation: current
[中文](2026-11-30-zettra-agent-mentions.zh.md)

## Abstract

Zettra required users to change composer modes or configure a relay when assigning work to an Agent. The composer now resolves line-leading Agent mentions against its current connections. A single mention routes the message through the existing chat path, and consecutive assignments become ordered manual relay steps. Advanced collaboration actions share the composer’s plus menu. The interaction harness checks routing and draft preservation with synthetic connections.

## Interaction

The [OpenCode prompt input](https://github.com/anomalyco/opencode/blob/v1.1.4/packages/app/src/components/prompt-input.tsx) illustrates Agent suggestions as typed choices. Zettra uses its existing Agent picker labels and connection IDs for the same selection model. Explicit connection labels resolve repeated names. An unrecognized, unavailable, or ambiguous assignment keeps the draft available for correction.

A draft starting with a mention invokes assignment. Subsequent line-leading mentions start the next step, and each step can have multiline instructions. Inline mentions and fenced code remain text. Use an escaped leading mention for literal text. Relay, parallel tasks, task agreements, attachments, and slash commands are accessible through the plus menu.
