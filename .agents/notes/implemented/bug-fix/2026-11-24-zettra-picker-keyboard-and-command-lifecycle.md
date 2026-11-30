# Keep picker focus and dismiss pending command results

Status: implemented
Translation: current
[中文](2026-11-24-zettra-picker-keyboard-and-command-lifecycle.zh.md)

## Abstract

Model and reasoning pickers support keyboard navigation and returning to the previous panel. Model search matches both the displayed label and execution ID. Refresh keeps the search and focused option where it still exists. A native command lookup may update the visible palette only while the same opening and Agent are current. Engine or capability changes invalidate the old request and its cache entry.
