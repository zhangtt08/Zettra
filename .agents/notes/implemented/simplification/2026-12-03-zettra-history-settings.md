# Simplify Zettra history and settings

Status: implemented
Translation: current
[中文](2026-12-03-zettra-history-settings.zh.md)

## Abstract

Date sections kept some pinned conversations below recent ordinary items. The sidebar now presents pinned conversations, then favorites, then a flat recent list. A session appears in its highest group only. Settings uses one native modal with horizontal categories and keeps project entry and the saved list together. The browser confines keyboard focus while settings is open, and dismissal restores the invoking control.

Saved pin and favorite IDs still use the existing persistence. Sidebar actions invalidate the rendered list through their shared event. The visible priority is informed by [T3 Code's sidebar](https://github.com/pingdotgg/t3code/blob/main/docs/user/thread-sidebar.md). The main conversation keeps direct Agent assignment and the composer keeps collaboration entry.
