# Zettra sourced shared context

Status: implemented
Translation: current

[中文](2026-11-10-zettra-sourced-context.zh.md)

## Abstract

Desktop continuations attach evidence from persisted visible turns. An automatic Agent switch or workspace move seals a versioned snapshot with workspace, project, conversation, segment, Agent configuration, input and reply identities. The next prompt contains selected excerpts. Parallel dependency and reviewer prompts cite the saved producing replies and their frozen project or result tree.

## Ownership and bounds

- The desktop owner reads exact persisted turn boundaries. The most recent confirmed handoff starts a sharing scope. Earlier history stays visible to the user. An editable handoff suggestion uses the current segment, and the existing explicit confirmation controls the actual text sent.
- Selection is deterministic and extractive. It favors recent user and assistant turns, ranks other turns by lexical relevance to the next input and clips at Unicode boundaries. The inline budget is 24,000 bytes and up to twelve entries. The digest-bound snapshot has an 8 MiB ceiling. Unmarked legacy snapshots retain their old prompt format, and inherited legacy text has no invented source identifiers.
- Historical text is quoted data. Tool summaries grant no execution authority. Accepted retries use the saved prompt even if the snapshot later becomes unreadable. A fresh input checks the digest before dispatch.
