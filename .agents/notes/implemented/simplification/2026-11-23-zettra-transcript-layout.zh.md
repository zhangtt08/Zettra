# 打磨 Zettra 对话排版

Status: implemented
Translation: current
[English](2026-11-23-zettra-transcript-layout.md)

## 摘要

紧凑窗口中，密集的文字、工具状态和长命令标题会争夺阅读注意力。标题、对话和输入区共用 704 px 栏宽上限，回复采用 15.5 px 正文及 1.78 倍行距，当前操作单独一行，各状态独立呈现。展开记录时，长路径换行，状态保留独立列。折叠、权限确认和滚动沿用[对话阅读面约定](2026-11-20-zettra-conversation-reading.zh.md)。

Markdown 链接保留下划线，超宽内容在对话栏内滚动，错误正文用易读的文字和细状态边线。预览及回归使用合成对话，v1.13.56 压测继续读取原有资源。
