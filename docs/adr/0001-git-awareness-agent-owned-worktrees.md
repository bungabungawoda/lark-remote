# Git awareness is read-only; worktrees are agent-owned

Status: accepted

## Context

lark-remote needs Git awareness so a remote user can see which Repository, Worktree, and Branch a Run is touching. The bridge could either own worktree lifecycle (`/wt new|remove`) or observe worktrees created by the agent.

## Decision

The bridge is read-only for Git state. It never runs `git worktree add/remove`, `git checkout`, `git commit`, or any command that mutates the working tree. It observes the current Workspace and, after a Run finishes, refreshes the Worktree Inventory for that Repository.

Worktree creation, switching, and cleanup are done by the user through normal chat with the agent, or by the agent itself. The user switches the bridge to a Worktree with the existing `/cd` command or a Run-card button that reuses `/cd` semantics; there is no `/wt` command in the first release.

## Consequences

- The bridge cannot guarantee worktree cleanup; stale worktrees remain the user's or agent's responsibility.
- Worktrees created during a Run are visible only after the Run ends.
- The Run-card switch button is a UI shortcut for `/cd`, not a new command; it inherits `/cd`'s session reset.
- Git status is a display concern; it does not change prompts, permissions, or run gating.
- The read-only boundary keeps the bridge out of credential and repository-mutation paths.

## Considered Options

- Bridge-owned worktree lifecycle: rejected because it makes the bridge mutate the filesystem and requires naming, cleanup, and conflict policy.
- Agent-owned worktrees with bridge display: chosen; Git remains the source of truth.
