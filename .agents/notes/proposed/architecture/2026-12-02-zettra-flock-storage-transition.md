# Evaluate replacing the Zettra local catalog store

Status: proposed
Translation: current
[简体中文](2026-12-02-zettra-flock-storage-transition.zh.md)

## Abstract

The current Windows package uses Flock WASM 0.4.4 for local catalog data. The npm release contains generated files, and this review found no matching implementation and build revision. The MIT Flock TypeScript entry lacks the binary persistence API used by `loro-repo`. A synthetic rehearsal moved catalog records through JSON and one conversation through a Loro snapshot into a separate SQLite file. Application integration and historical profile migration are pending.

## Proposed boundary

The [Loro design](https://loro.dev/blog/crdt-is-not-enough) uses Flock to replicate document metadata. Zettra can retain metadata-only listing and lazy loading in a single-machine store. [T3 Code's SQLite design](https://github.com/pingdotgg/t3code/blob/main/docs/internals/01_architecture.md) demonstrates a transaction boundary for persisted receipts and state. The small proof uses SQLite for the destination catalog while retaining Loro document snapshots for the conversation body.

Read closed or consistently snapshotted legacy data via a staged working copy. Opening the legacy SQLite fixture with `LoroRepo` changed physical bytes even during extraction. Keep its original digest and existing workflow recovery guarantees. Compare persisted IDs, metadata, opaque fields, tombstones, conversation history, active and pending inputs, and resumable task states before enabling writes. Preserve backup rollback and reject shared, corrupt or unknown data by the existing recovery rules. Build and verify the public app without Flock WASM after the real read and write paths are converted.

## Isolated runtime result

The [runtime experiment](../../../../desktop/agent-studio/tests/flock-runtime-experiment.mjs) replaces the binding in a copy of the pinned v1.13.79 runtime with MIT Flock 4.5.2 and an explicitly versioned JSON snapshot. Chat, restart, parallel delivery, and an authenticated v1.13.79 backup passed with synthetic agents. The migration variant uses the original reader only during private restore preparation. It verifies the original archive digest, converted snapshots, external worktree mappings, and rollback on an invalid row.

For 10,000 synthetic sessions, 30,000 catalog rows produced a 2,767,255-byte replacement snapshot versus 197,888 bytes for the existing encoding. Median open time was 2.66 seconds for the replacement. The existing format opens metadata lazily. Keep the validated conversion path and evaluate indexed catalog reads before making a production storage decision. These timings measure the snapshot primitive, with no disk I/O or provider traffic.

A separate SQLite fixture uses an index to open and return the latest 100 of 10,000 synthetic sessions in a median 0.65 ms on this host with a warm filesystem cache. It exercises a single query with a smaller read scope. Application-level history paging, writes, and recovery still require integration tests.

## Source build with compressed snapshots

The optional Vite mode `zettra-flock-trial` resolves the replacement before bundling and checks the exact MIT binding and repository snapshot codec. The assembled trial copies platform assets and the desktop bridge from the known Windows runtime. The normal build retains its dependency graph and snapshot format. The trial's gzip snapshot, marked `ZFL2`, reads the earlier trial JSON format and rejects unconverted legacy bytes. An authenticated staging fixture converts the old format with its original reader and verifies reopened values and both clocks.

The rebuilt runtime passed the synthetic conversation, parallel worktree and v1.13.80 restore scenarios. Checks covered same-profile restoration, a separate profile with explicit project mappings and rollback. SQLite tests verified rollback on a malformed delta and idempotent conversion of a legacy binary snapshot. Compression reduces snapshot size. Eager Flock reconstruction still dominates a cold read, so the production decision remains open. The experiment reuses the existing backup schema tag inside isolated fixtures. A shipping format must declare compatibility explicitly so prior releases reject unrecognized snapshots before preparation.

