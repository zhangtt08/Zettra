# Start a task directly from the Zettra composer

Status: implemented
Translation: current
[中文](2026-11-30-zettra-first-task.zh.md)

## Abstract

On the Zettra home screen, choosing an Agent, starting collaboration, or attaching a file required discovering the plus menu. The home composer now focuses the draft field, labels the send button, and exposes those three actions beneath it. A workspace menu links to workspace management, and an empty Agent catalog offers a direct link to Agent settings. The existing operations still own dispatch and persistence.

The shortcuts leave the draft editable until explicit send. They disappear once a chat starts or the user enters relay setup. The rendered UI regression covers draft preservation, the empty catalog and recovery, and access to the workspace and Agent settings. The [Agent mention decision](2026-11-30-zettra-agent-mentions.md) defines assignment syntax and ordered steps.
