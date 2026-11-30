# 设置分类切换不重播入口动画

Status: implemented
Translation: current

[English](2026-11-19-zettra-settings-tab-fade.md)

## 摘要

设置分类点击共用打开设置的入口，导致切换时重播整块面板的淡入。现在淡入只在面板从隐藏变为可见时播放，关闭时取消清理计时。切到工作区并异步加载资料时仍沿用同一面板。
