# Clarify desktop typography, actions, and theme startup

Status: implemented
Translation: current

[中文](2026-11-19-zettra-desktop-polish.zh.md)

## Abstract

The workspace gave conversation text and secondary controls similar weight, and the new-chat permission picker floated apart from the other composer controls. The home view, conversation, and settings now use distinct type sizes and consistent selection and action colors. New-chat permissions sit alongside Agent and model settings, and translated effort labels preserve the original native values. A fresh WebView with no saved renderer theme adopts the native preference.

The original mark and motto stay visible. The browser harness covers picker visibility, native effort values, and theme startup with fresh storage. See the [prior layout pass](2026-11-19-zettra-workspace-layout.md) for the shared reading column.

The new-chat permission control renders its default value in the initial HTML. With no declared choices it stays visible as a disabled control. The capability response enables the same control in place. The browser harness checks the cold label, disabled menu, and matching width after discovery.
