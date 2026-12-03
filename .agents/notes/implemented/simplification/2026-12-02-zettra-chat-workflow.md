# Concentrate Zettra's conversation workflow

Status: implemented
Translation: current
[中文](2026-12-02-zettra-chat-workflow.zh.md)

## Abstract

The composer groups task actions, workspace and permissions on the left, and Agent, model and Send on the right. The workspace is selectable for a new conversation and identifies the registered workspace during a conversation. The conversation heading offers search, handoff, workspace move and archive through one menu. Pinning, renaming and other history maintenance stay in the sidebar. The model popup opens directly to searchable choices and keeps provider-supported reasoning inside the same popup.

The task menu labels collaboration as an action and the composer reflects that intent while it is active. Switching to a new or different conversation returns the composer to chat. Manual branch assignment sits inside parallel collaboration settings. The history list uses icons for pinned and favorited conversations. Removing recursive folder attachment keeps attachment handling bounded to explicit files. Projects remain available through the workspace picker.

The conversation column uses 16px reply text and a compact disclosure for tool activity. The reply retains its author label when a round has both tool calls and text. Pending handoff keeps a visible status even with the menu closed. The interaction follows the progressive disclosure used in [T3 Code's composer and conversation details](https://github.com/pingdotgg/t3code/blob/main/docs/user/thread-sidebar.md). Zettra's `@` selects a connected Agent to handle the task.

A rejected chatSend acknowledgement triggers a read-only check in the current conversation. Only the original user turn ID or a reply referencing it confirms that the input is present. If the input exists, polling resumes from that snapshot. An unknown result retains the draft when possible and provides an explicit check with expandable error details. Reconciliation leaves newer drafts alone and sends no input. A saved conversation remains readable if its Agent configuration is missing.

The local CLI excludes the cloud migration command at bundle time. The desktop still includes Flock transitively through local session storage. Public binary distribution remains subject to the corresponding-source requirements in the distribution guide.
