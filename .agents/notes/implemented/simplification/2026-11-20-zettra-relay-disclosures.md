# Collapse relay assignments and interruption details

Status: implemented
Translation: current
[中文](2026-11-20-zettra-relay-disclosures.zh.md)

## Abstract

The relay view now shows the step order, assigned Agent, and phase in each row. The complete assignment and its eligible edit action open with the native disclosure control. Failed steps retain a short visible summary and a separate retry button, with the original reason available on demand. Disclosure state and summary focus survive updates to the same run.

The renderer harness covers expanding long paths, editing queued assignments, and preserving disclosure and focus during a progress update. Execution rules and stored assignments use the existing runtime contract.
