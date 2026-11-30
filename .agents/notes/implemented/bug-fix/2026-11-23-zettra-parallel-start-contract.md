# Restore the parallel task start contract

Status: implemented
Translation: current
[中文](2026-11-23-zettra-parallel-start-contract.zh.md)

## Abstract

The manual and automatic parallel forms sent fields the engine rejected. Automatic planning also failed to register its handoff callback. Manual forms now send only execution fields and automatic forms use the existing collaboration planner. The resulting parallel task is bound to the collaboration ID and original planning input so a repeated handoff can recognize the accepted record. A completed plan has a direct entry to its parallel task.

The bridge integration tests cover missing reviewer information, isolated branches, the selected model, review, exact-tree export and restart. An accepted tree requires explicit confirmation before export. The tool verifies synthetic ACP peers independently of live provider acceptance.
