# Play the settings entrance only when opening the panel

Status: implemented
Translation: current

[中文](2026-11-19-zettra-settings-tab-fade.zh.md)

## Abstract

Selecting a settings category replayed the panel fade because tab clicks called the same entry point as opening the settings from the workspace. The entrance now runs only when the panel goes from hidden to visible. Closing cancels its timer. Switching to Projects keeps the panel mounted even when the workspace loads asynchronously.
