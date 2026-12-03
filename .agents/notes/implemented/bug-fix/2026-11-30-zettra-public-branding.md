# Put desktop branding and upstream notices in their own surfaces

Status: implemented
Translation: current
[中文](2026-11-30-zettra-public-branding.zh.md)

## Abstract

The desktop support panel and source ZIP landing page still presented the bundled CLI's name as product copy. The landing pages now introduce Zettra, and the support panel shows an incident reference and a neutral service label. Users can open the desktop and runtime license folders from that panel. Upstream provenance lives in the distribution guide and the shipped runtime notices.

The existing diagnostic classification and identifier deduplication still distinguish service failures. The UI harness verifies that opening diagnostics retains the incident code and that both license actions are reachable. The source and portable archives retain the Apache license and original third-party notices.
