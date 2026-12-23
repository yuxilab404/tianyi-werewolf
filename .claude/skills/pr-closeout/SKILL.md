---
name: pr-closeout
description: 当任务提到 PR、合并或"收口"时使用。先区分无实际 PR 工作、只读检查/讨论与已授权收口；只在用户明确授权合并、收口或交付到主分支时持续到合并，不负责找新需求或扩大设计。
argument-hint: "[PR 或分支，可选]"
---

# PR Closeout（Claude Code 入口）

本 skill 的正文维护在 [`../../../.agents/skills/pr-closeout/SKILL.md`](../../../.agents/skills/pr-closeout/SKILL.md)。请完整读取并执行该文件。

> `.agents/skills/` 是各家 agent 共用的正文；`.claude/skills/` 只负责让 Claude Code 自动发现，不复制正文。修改时先改正文，再同步本文件的 description。
