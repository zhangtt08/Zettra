# Zettra 版本标签执行只读校验

Status: implemented
Translation: current
[English](2026-12-02-zettra-release-tag-routing.md)

## 摘要

继承的标签工作流会在 Zettra 仓库创建版本同步 PR 和上游品牌的发布说明。现在该发布任务只在上游仓库运行。Zettra 标签以只读权限读取标签提交上的桌面清单、npm 锁文件和 Tauri 版本。发布方在安装包验收后创建正式 Release。

本地校验命令和工作流读取相同的版本元数据。回归覆盖当前标签、预发行与格式错误的标签，以及四项版本字段分别不一致。GitHub 托管验证需要公开仓库中存在相应标签。
