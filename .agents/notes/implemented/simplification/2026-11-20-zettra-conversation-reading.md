# Improve the Zettra conversation reading surface

Status: implemented
Translation: current
[中文](2026-11-20-zettra-conversation-reading.zh.md)

## Abstract

Individual tool lines and in-bubble metadata made the transcript dense and pushed replies out of compact windows. The conversation now aligns the heading, transcript, and composer in a capped column, moves message actions below the bubble, and groups tool calls per assistant turn. Running and failed tools remain visible in the summary, and approval controls remain in the main flow. Updates within the same conversation preserve an open tool group and its keyboard focus.

The renderer tests use synthetic history for tool status changes, long paths, copy feedback, and approval visibility. Layout checks cover a narrow pane with long code and wide tables.
