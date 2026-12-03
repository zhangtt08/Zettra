# Route Zettra version tags to read-only validation

Status: implemented
Translation: current
[中文](2026-12-02-zettra-release-tag-routing.zh.md)

## Abstract

The inherited tag workflow could open a version-sync PR and create an upstream-branded changelog release in the Zettra repository. The upstream publishing job now runs only in its original repository. Zettra tags instead check the desktop manifest, npm lock and Tauri version from the tagged commit with read-only permissions. The publisher retains ownership of creating the official release after installer acceptance.

The local checker reads the same metadata as the workflow. Its acceptance covers the current tag, unstable and malformed tags, and divergence in each of the four version fields. The GitHub workflow needs a tag in the public repository for hosted verification.
