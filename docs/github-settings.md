# GitHub 仓库设置建议

以下项目需在仓库管理界面单独核对。提交配置文件不会自动启用分支保护或外部审查。

- main 通过 PR 合并，要求分支与主线同步且 `test`、`secrets`、`linux-probe` 通过。禁止强推和删除主分支。个人维护时避免设置本人无法满足的批准数。
- 保留 merge commit。可启用合并后自动删除工作分支。
- Actions 默认只读。只有本仓库 main 推送的发布作业申请 `contents: write`，使用该次运行的内置令牌。检查与发布均无需另设密钥。建议启用 Secret scanning 和 Push protection。
- 如启用自动代码审查，核实审查结果对应的完整提交号。无自动审查时按 [收口流程](../.agents/skills/pr-closeout/SKILL.md) 独立审查并记录原因。
