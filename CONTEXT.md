# lark-remote

飞书私聊与本地 coding agent 之间的桥接程序。本文只定义 Git 能力相关的领域术语，避免「工作区」「worktree」「分支」混用。

## Language

**Workspace**:
Agent 运行的工作目录，由 `/cd` 或 `/ws use` 设定。
_Avoid_: 项目、repo、checkout

**Repository**:
一个 Git 仓库，由共同的 `.git` 目录标识；一个 Repository 可以有多个 Worktree。
_Avoid_: 项目、workspace

**Worktree**:
Repository 的一个工作树，拥有独立目录、HEAD、index 和检出的 Branch；主 checkout 与 linked worktree 都算 Worktree。
_Avoid_: 目录、workspace、checkout

**Branch**:
Worktree 当前检出的分支引用；detached HEAD 不是 Branch，是分离的 commit。
_Avoid_: 分支名、ref

**Change Set**:
Worktree 中尚未提交的改动，分为 staged、unstaged、untracked、conflicted 四类。
_Avoid_: diff、patch、修改

**Run**:
由一条飞书消息触发的一次 agent 执行；一个 Run 绑定一个 Workspace。
_Avoid_: 任务、session、turn

**Git Snapshot**:
某一时刻对 Repository / Worktree / Branch / Change Set 的只读观测结果。
_Avoid_: git status、状态

**Worktree Inventory**:
Repository 下所有 Worktree 的只读清单，来自 `git worktree list --porcelain`。
_Avoid_: worktree 列表、worktree 状态

## Relationships

- 一个 **Repository** 包含一个或多个 **Worktree**
- 一个 **Worktree** 检出一个 **Branch**，或处于 detached HEAD
- 一个 **Run** 绑定一个 **Workspace**；Workspace 通常位于一个 **Worktree** 内
- 一个 **Git Snapshot** 描述一个 **Worktree** 的当前状态
- 一个 **Worktree Inventory** 描述一个 **Repository** 的全部 **Worktree**

## Example dialogue

> **Dev:** "用户 `/cd` 到 `feat-x` 目录后，新的 **Run** 会用哪个 **Branch**？"
> **Domain expert:** "取决于那个 **Worktree** 当前检出的 **Branch**；bridge 不切换分支，只观测并显示。"

## Flagged ambiguities

- "workspace" 曾同时指 `/ws` 别名、cwd、Repository 和 Worktree。本文约定：`/ws` 别名是 **Workspace** 的命名入口；**Workspace** 是目录；**Repository** 与 **Worktree** 是 Git 概念。
- "worktree" 在用户口语里可能只指 linked worktree。本文约定：主 checkout 和 linked worktree 都是 **Worktree**，需要区分时写「主 checkout」或「linked worktree」。
