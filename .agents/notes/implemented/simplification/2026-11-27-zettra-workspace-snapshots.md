# Share workspace snapshot handling

Status: implemented
Translation: current
[中文](2026-11-27-zettra-workspace-snapshots.zh.md)

## Abstract

The Agent and recent-chat snapshots use one storage implementation. The workspace reads capabilities through the same projection when starting up, applying a directory, switching Agents, opening a session and receiving a refresh. Existing browser snapshot keys and limits remain compatible. The build stages each desktop asset through one list.
