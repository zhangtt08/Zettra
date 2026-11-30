# Zettra explicit Agent handoff and recovery

Status: implemented
Translation: current

[中文](2026-11-10-zettra-explicit-handoff.zh.md)

## Abstract

An idle conversation offers a deliberate handoff with a user-reviewed summary. The desktop conversation index reserves the target and freezes the approved input before the owner creates the target session. After interruption, the conversation exposes the original handoff for an explicit retry. Abandonment requires the history owner to establish that the prepared target has no input receipt.

## Ownership and validation

- The source history boundary, target Agent, model, input ID and summary form one request digest. The conversation index records the reservation before target creation and the mapping before dispatch. The ordinary input owner confirms delivery using the same input ID. Once accepted or abandoned, the index retains a digest and drops the duplicate summary.
- The root conversation and project provide the visible identity. A reserved or abandoned target stays out of workspace listings. Deleting the root also removes its verified mapped target documents. Ordinary sends and backup creation require an unfinished handoff to be resolved first.
- The desktop dialog uses the current history boundary, preserves the composer draft and presents a read-only summary on recovery. Active collaboration owners retain control of their assigned conversations.
