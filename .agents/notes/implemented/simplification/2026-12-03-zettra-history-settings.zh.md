# 精简 Zettra 历史与设置

Status: implemented
Translation: current
[English](2026-12-03-zettra-history-settings.md)

## 摘要

按日期分组时，一些置顶会话会排在最近的普通会话下面。侧栏现在依次显示置顶、收藏和连续的最近对话列表。每条会话只显示在优先级最高的一组。设置用单个原生对话框与横排分类，本地项目登记和已登记项目放在同一节。设置打开期间键盘焦点留在面板中，关闭后回到触发控件。

置顶和收藏继续沿用原有持久化索引。侧栏操作通过已有的会话事件更新界面。排序参考 [T3 Code 的侧栏做法](https://github.com/pingdotgg/t3code/blob/main/docs/user/thread-sidebar.md)。对话中的 Agent 指派和协作仍从同一输入框进入。
