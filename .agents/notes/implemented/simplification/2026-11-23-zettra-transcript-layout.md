# Refine the Zettra transcript layout

Status: implemented
Translation: current
[中文](2026-11-23-zettra-transcript-layout.zh.md)

## Abstract

Dense text, tool status labels, and long command titles competed with the reply in a small window. The conversation now shares a 704 px reading column with the title and composer, uses 15.5 px reply text with 1.78 line spacing, and gives the active operation and each status a separate slot. Expanded records reserve a column for status while long paths wrap. The existing disclosure, approval, and scrolling behavior carries forward from the [reading surface decision](2026-11-20-zettra-conversation-reading.md).

Markdown links keep visible underlines, wide blocks scroll within the transcript, and failure notices use readable body text with a thin semantic border. Preview and regression runs use generated conversation history, and the v1.13.56 soak continues against its original assets.
