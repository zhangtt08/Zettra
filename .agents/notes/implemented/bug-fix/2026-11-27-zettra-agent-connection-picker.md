# Group matching Agent names in the composer

Status: implemented
Translation: current
[中文](2026-11-27-zettra-agent-connection-picker.zh.md)

## Abstract

The composer lists each display name once. A name with multiple connections opens a second level showing the sources and the current selection. The picker keeps every configuration ID and reads capabilities for the selected connection. Equal model IDs across a native ACP connection and a Magpie connection don't imply shared permissions or session ownership.

Handoff and collaboration forms qualify repeated names. Opening a submenu has no selection side effect. Back and route selection restore focus, and reselecting a current option preserves the composer draft and settings.
