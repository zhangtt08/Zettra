# Show the first desktop reply during send acknowledgement

Status: implemented
Translation: current
[中文](2026-11-30-zettra-first-reply.zh.md)

## Abstract

Zettra used to start reading replies after the send acknowledgement. The composer now previews the submitted text and reads the conversation while the acknowledgement is pending. Before acknowledgement, only history correlated to the submitted turn can update the conversation. The reader uses a short initial polling window and keeps the existing slower polling and visibility fences. The existing engine still controls input acceptance and dispatch.
