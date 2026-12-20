# lark-remote

飞书私聊与本地 coding agent 之间的桥接程序。本文只定义 Git 能力相关的领域术语，避免「工作区」「worktree」「分支」混用。

## Language

**Workspace**:
Agent 运行的工作目录，由 `/cd` 或 `/ws use` 设定。
_Avoid_: 项目、repo、checkout

**Repository**:
一个 Git 仓库，由共同的 `.git` 目录标识。
_Avoid_: 项目、workspace

**Worktree**:
当前 Workspace 所在的 Git 工作树；同一 Repository 下可能存在其他工作树，但 bridge 只观测当前这一个，不维护或打印全部清单。
_Avoid_: 工作区、checkout

**Branch**:
Worktree 当前检出的分支引用；detached HEAD 不是 Branch，是分离的 commit。
_Avoid_: 分支名、ref

**Change Set**:
Worktree 中尚未提交的改动，分为 staged、unstaged、untracked、conflicted 四类。
_Avoid_: diff、patch、修改

**Run**:
由一条飞书消息触发的一次 agent 执行；一个 Run 绑定一个 Workspace。
_Avoid_: 任务、session、turn

**Send Capability**:
授予由所属实例启动的一个 agent 进程树的发送入口，只允许它把该进程树可读的本地文件发送到指定聊天。它绑定聊天，不把聊天 ID 或飞书凭证交给 agent，在实例重启后继续有效，直到对应记录被删除。桥接程序不向 agent 的提示写入使用说明，由用户在需要发送时告知 agent 如何调用。
_Avoid_: token、API key

**Git Snapshot**:
某一时刻对当前 Worktree 的 Repository / Branch / Change Set 的只读观测结果。
_Avoid_: git status、状态

## Relationships

- 一个 **Run** 绑定一个 **Workspace**
- 一个 **Workspace** 通常位于一个 **Worktree** 内，Worktree 属于一个 **Repository**
- 一个 **Worktree** 检出一个 **Branch**，或处于 detached HEAD
- 一个 **Send Capability** 绑定一个聊天；拥有它的 agent 会话只能向该聊天发送文件
- 一个 **Git Snapshot** 描述当前 **Worktree** 的 **Repository** / **Branch** / **Change Set** 的只读状态

## Example dialogue

> **Dev:** "用户 `/cd` 到 `feat-x` 目录后，新的 **Run** 会用哪个 **Branch**？"
> **Domain expert:** "取决于那个 **Worktree** 当前检出的 **Branch**；bridge 不切换分支，只观测并显示当前 worktree。"

## Flagged ambiguities

- "workspace" 曾同时指 `/ws` 别名、cwd 和 Repository。本文约定：`/ws` 别名是 **Workspace** 的命名入口；**Workspace** 是目录；**Repository**、**Worktree** 与 **Branch** 是 Git 概念。
- "worktree" 在用户口语里可能只指 linked worktree。本文约定：主 checkout 和 linked worktree 都是 **Worktree**；bridge 只显示当前 Workspace 所在的那一个，不打印全部。
