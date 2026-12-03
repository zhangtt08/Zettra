# 整合 Zettra 输入区操作

Status: implemented
Translation: current
[English](2026-11-30-zettra-composer.md)

## 摘要

新对话和已有对话共用一个任务菜单，可添加附件、指派 Agent、发起协作、手动分配并行任务、填写任务约定或查看指令。工作区入口放在新对话标题旁。协作只占一行摘要，展开后可设置执行方式和参与者。输入 @ 可指定单个 Agent，分行输入 @ 可按顺序接力。

用户提供的 Codex 和 DeepSeek Harness 截图用于参考正文列宽和消息层次。[VS Code 对话](https://code.visualstudio.com/updates/v1_99) 用于参考输入区指派和操作入口，[OpenCode Desktop](https://github.com/anomalyco/opencode/releases) 用于参考紧凑的会话列表。工具记录仍可展开，侧栏按需显示历史搜索和刷新。删除已退出打包的日程页和提醒页源码，原生提醒和已保存记录沿用现有运行时。

浏览器测试覆盖标准和紧凑窗口下的草稿保留、键盘焦点、历史搜索以及任务菜单发起流程。测试中的 Agent 响应由夹具模拟。