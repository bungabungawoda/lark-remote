[简体中文](../../zh/architecture/git-awareness.md) | English

# Git awareness: status line, worktree observation, and boundaries

> Status: P1/P2 implemented (2026-12-11). Scope and key boundaries are below.

## 1. Audience and goals

For developers changing the bridge. The goal is to let a remote user answer four questions in Feishu:

1. Which Repository, Worktree, and Branch am I in?
2. What uncommitted changes are there?
3. Is it safe for the agent to keep editing?
4. Where is the worktree the agent just created?

The first release only makes Git state **visible**; it does not operate Git on the user's behalf.

## 2. First principles

Git support is not a status line; it is a four-layer control loop:

1. **Observe**: Repository, Worktree, Branch, Change Set. Read-only, highest value.
2. **Isolate**: Worktree, Branch. Mutates the filesystem; must be explicitly initiated by the user.
3. **Review**: diff, staged/unstaged, ahead/behind. Read-only, but potentially large.
4. **Deliver**: commit, PR, CI. Involves credentials and external side effects.

The first release only does layer 1, and folds "worktree discovery" from layer 2 into observation: the agent creates worktrees, and the bridge sees them after a Run. The bridge never creates, deletes, or switches worktrees.

## 3. Scope

### In scope

- `/status` shows the current Repository, Worktree, Branch, Change Set, and ahead/behind.
- The Run card shows the same Git Snapshot; it refreshes once at Run end and reports branch changes or new worktrees.
- When a new worktree is found, the Run card offers a "switch" button; the button reuses `/cd` semantics and is not a new command.
- After a Run, `git worktree list --porcelain` refreshes the Worktree Inventory.
- Non-Git directories show no Git line; a read timeout never blocks a Run.
- Read-only commands only, all through `src/platform/spawn.ts`.

### Out of scope

- No `/wt` command.
- The "switch" button is not a new command; it only reuses `/cd`.
- No creating, deleting, or switching worktrees.
- No prompt injection, no Run interception, no main-branch protection.
- No diff card, PR card, or CI status.
- No `/ws` list annotations or pinned project cards.
- No polling and no `fs.watch`.

## 4. Domain model

Term definitions live in the repository root [`CONTEXT.md`](../../../CONTEXT.md) (Chinese glossary). The implementation uses only four concepts:

- **Git Snapshot**: a read-only snapshot of the Worktree containing the current Workspace.
- **Worktree Inventory**: a read-only list of all Worktrees in the current Repository.
- **Git State**: Snapshot + Inventory + observation time + error classification.
- **Git View**: the display model for the card and `/status`; it never drives business decisions.

## 5. Data shapes

```ts
export interface GitSnapshot {
  cwd: string;
  repoRoot: string;
  gitDir: string;
  commonDir: string;
  linkedWorktree: boolean;
  worktreeName: string;
  branch: {
    kind: 'branch' | 'detached' | 'unborn';
    name: string;
    headShort: string;
    upstream?: string;
    ahead: number;
    behind: number;
  };
  changes: {
    staged: number;
    unstaged: number;
    untracked: number;
    conflicted: number;
  };
  operation?: 'merge' | 'rebase' | 'cherry-pick' | 'revert' | 'bisect';
  observedAt: number;
}

export interface WorktreeInfo {
  path: string;
  head?: string;
  branch?: string;
  detached: boolean;
  bare: boolean;
  locked?: string;
  prunable?: string;
  current: boolean;
}

export interface GitState {
  snapshot: GitSnapshot | null;
  worktrees: WorktreeInfo[];
  worktreesObservedAt?: number;
  error?: 'not-a-repo' | 'timeout' | 'unavailable';
}
```

`worktreeName` is the basename of the Worktree directory; the main checkout and linked worktrees use the same rule. `linkedWorktree` is `gitDir !== commonDir`.

## 6. Architecture

### 6.1 GitObserver

New `src/git/`, three files:

- `status.ts`: `observe(cwd)`, `inventory(repoRoot)`, caching, single-flight, timeouts.
- `parse.ts`: pure parsers for `git status --porcelain=v2 --branch` and `git worktree list --porcelain`.
- `format.ts`: turns `GitState` into `/status` lines, Run-card lines, and notice text.

`GitObserver` does not depend on Bridge, Router, or Card; Bridge and Router only consume it.

### 6.2 Refresh strategy

| Trigger | Snapshot | Inventory |
|---|---|---|
| Run start | Refresh asynchronously; never block agent startup | Fetch one baseline when the cache is empty |
| Run end | Refresh | Refresh once |
| `/cd`, `/ws use`, `/ls` switch | Invalidate and refresh asynchronously | Do not refresh |
| `/status` | Refresh (with timeout) | Fetch one baseline when empty; otherwise read the cache |
| Periodic polling / `fs.watch` | None | None |

After the Run-start Snapshot arrives, `RunCardSession.setGitSnapshot()` updates the card; if the Run has already ended, it is discarded and the Run-end Snapshot wins.

At Run end, refresh Snapshot and Inventory before rendering the terminal card; on timeout use the last Snapshot and keep the old Inventory.

The "new worktree" test needs a baseline: if the Repository has no cached inventory at Run start, asynchronously fetch one baseline without blocking the Run; otherwise reuse the cache. After the Run, scan again and diff against the baseline to find added or removed worktrees.

### 6.3 Timeouts, caching, and concurrency

- Snapshot timeout: 800ms; Inventory timeout: 1000ms.
- Snapshot cache is per cwd with a 5s TTL; invalidated immediately on `/cd`, `/ws use`, and Run end.
- Inventory cache is per `commonDir` (shared by all worktrees of one repository) with a 30s TTL; refreshed only at Run end and on a cold `/status`.
- Reads for the same cwd / repoRoot are single-flight to avoid spawning multiple `git` processes.
- Timeouts and failures only log at `debug`; no error card is sent. `/status` shows a read-timeout line; the Run card omits the Git line.

### 6.4 Commands

```text
git -C <workspace> rev-parse --show-toplevel --absolute-git-dir --path-format=absolute --git-common-dir
git -C <workspace> -c core.fsmonitor=false --no-optional-locks status --porcelain=v2 --branch --untracked-files=normal
git -C <workspace> worktree list --porcelain
```

In-progress Git operations are detected from marker files under `gitDir`: `MERGE_HEAD`, `rebase-merge`, `rebase-apply`, `CHERRY_PICK_HEAD`, `REVERT_HEAD`, `BISECT_LOG`.

All commands use `spawnProcess()` with an argument array; `windowsHide` is on by default and no shell is involved.

## 7. UI

The bot UI is currently Chinese-only; the examples below show the actual output.

### 7.1 `/status`

In `cmdStatus` in `src/router/actions/command-actions.ts`, add:

```text
- git: 🌿 lark-remote@main · wt:feat-x · ±3 · ↑2↓1
- worktree: /path/to/feat-x（关联）
- worktrees: main (/path), feat-x (/path)
```

- Non-Git directory: `- git: 非 git 目录` (not a Git directory).
- Read timeout: `- git: 读取超时` (read timeout).
- The worktree list shows at most 5 entries; extra entries render as `另有 N 个` (N more).
- `cmdStatus` becomes async and waits for the Snapshot; Inventory reads the cache.

### 7.2 Run card

Insert a `notation` div after `statusRow` in `src/card/run-renderer.ts`:

```text
🌿 lark-remote@main · wt:feat-x · ±3 · ↑2↓1
```

- The main checkout omits the `wt:` segment; linked worktrees show `wt:<name>`.
- Detached HEAD shows `detached:1a2b3c`; an unborn branch shows `main(new)`.
- An in-progress operation appends `· rebase` and similar.
- Non-Git directories and read timeouts render no line.

Additional Run-end notices (at most one line):

- Branch change: `🌿 分支: main → feat-x`.
- New worktree: `🧵 新 worktree: feat-x · /path`.
- Current worktree missing: `⚠️ 当前 worktree 已不存在`; cwd is not switched automatically.

`RunState` gains an optional `git?: GitStateView`; `RunCardSession` gains `setGitSnapshot()`, which only updates card state and never enters the agent event stream.

The new-worktree notice shows at most one entry; when several are new, show the first and append `另有 N 个` (N more); the full list lives in `/status`. The notice is text only; the "switch to <worktree>" button sits at the bottom of the card on its own full-width line after the main action row (with the worktree name truncated to fit). It is not packed into the stop/Compact/new-session row: four auto columns would squeeze the labels into ellipses on narrow phone screens.

- Button payload: `{ cmd: 'git.useWorktree', path: '<absolute path>' }`.
- The handler first validates the path against the current Repository's Inventory, then calls `switchCwdAndNotify()`; it never runs a `git` command itself.
- Missing paths, paths no longer in the Inventory, or non-directories return a toast without switching cwd.
- This is a control action, not part of the serial queue; like `/cd`, it clears the current session.

### 7.3 Narrow screens

- The Git line is a single `div` joined with ` · `; it does not use a `column_set` with auto+grow short text side by side.
- The total width is capped at 48 display cells; when too long, drop ahead/behind first, then the worktree, and finally truncate with `truncateToDisplayWidth()`.
- The branch name is preserved first; the repository name can use `truncateMiddleToDisplayWidth()` to keep its tail.

## 8. Agent-owned worktree flow

1. The user asks the agent in Feishu to create a worktree for a task, e.g. "open a feat-x worktree for this task".
2. The agent runs `git worktree add`; the bridge is not involved.
3. The Run ends; the bridge refreshes the Worktree Inventory and finds the new path.
4. The terminal Run card shows `🧵 新 worktree: feat-x · /path`; the `worktrees` line in `/status` also shows it.
5. The user clicks the Run card's "switch" button or sends `/cd <path>`; both use `switchCwdAndNotify()`, and `/cd` keeps its existing session-clearing semantics.

There is no `/wt` command. The bridge does not guess which worktree the user wants, and never switches automatically.

## 9. Configuration

An optional section; the defaults work without it:

```yaml
git:
  enabled: true
  statusTimeoutMs: 800
  inventoryTimeoutMs: 1000
  snapshotTtlMs: 5000
  inventoryTtlMs: 30000
  runEndBudgetMs: 1000
  maxWorktreesInStatus: 5
```

- With `enabled: false`, Git reads are skipped entirely and neither `/status` nor the Run card shows Git lines.
- Every field has a Zod default, so old configurations need no migration.

## 10. Security and performance

- Read-only commands only; never `git config`, `git checkout`, `git commit`, or `git worktree add/remove`.
- `-c core.fsmonitor=false` prevents external fsmonitor hooks; `--no-optional-locks` avoids writing the index.
- Never read `.git/config`, remote URLs, or credentials; `upstream` only shows the branch name.
- Branch names, worktree names, and paths are stripped of control characters and length-limited.
- Git reads never block agent startup.
- Large repositories time out and are omitted; no retries and no polling.

## 11. Testing and acceptance

### Unit and integration

- `parse.ts` covers porcelain v2 fixtures: clean, staged, unstaged, untracked, conflicted, detached, unborn, ahead/behind, rename, and branches containing `/` and Chinese characters.
- `status.ts` builds temporary repos under `os.tmpdir()` and covers: non-Git, linked worktree, main checkout, bare, merge/rebase in progress, timeout, and paths with spaces.
- `format.ts` covers narrow-screen truncation and the field-drop order.
- `RunCardSession` covers Snapshot arrival, terminal refresh, branch-change notices, new-worktree notices, and non-Git rendering.
- `git.useWorktree` covers valid paths, paths outside the Inventory, disappeared paths, and session clearing after the callback.
- `cmdStatus` covers Git lines, non-Git lines, timeout lines, and the worktree-list cap.
- New tests are registered in `test-classification.json`.

### Acceptance

1. In a normal repository, `/status` shows Repository, Branch, Worktree, Change Set, and ahead/behind within one second.
2. The Run card shows Git state at start and end; branch changes or new worktrees produce a notice.
3. A worktree created by the agent is visible in `/status` after the Run, and the Run card shows a "switch" button; no `/wt` command exists.
4. Non-Git directories show no Git line; timeouts never block messages or Runs.
5. The bridge never runs a writing Git command.
6. On narrow phone screens (320–360px), the Git line neither wraps nor stacks vertically.

## 12. Phases

- **P1**: GitObserver + parser + `/status` + Run card + tests.
- **P2**: Run-end Inventory refresh + new-worktree/branch-change notices + `git.useWorktree` switch button + `/status` worktree list.
- **P3** (unscheduled): diff card, PR links, CI status.

## 13. Confirmed decisions

1. Worktree Inventory refreshes at Run end; `/status` fetches one baseline when the cache is empty, then reads the cache.
2. No `/wt` command; the Run card offers a "switch" button that reuses `/cd` semantics and clears the current session.
3. The Run card and `/status` show `repo@branch`; `/status` lists at most 5 worktrees, with `另有 N 个` (N more) for extras.
4. The first release does not inject prompts and does not protect the main branch.
5. The agent owns the worktree lifecycle; the bridge only observes, never creates, deletes, or switches automatically.

## 14. Implementation notes

- The new-worktree notice shows only the first entry; when several are new, append `另有 N 个` (N more) to avoid too many card buttons.
- On the first Run with no Inventory baseline, Run start fetches one baseline asynchronously; this is one extra scan and never blocks the Run.
- The "switch" button appears only when the Run card discovers a new worktree, not on every card.
- A missing current worktree is reported without switching cwd automatically, so the directory is not silently replaced after a Run.
- Snapshot `gitDir` / `commonDir` and worktree paths are compared after `realpath`, avoiding macOS `/var` → `/private/var` symlink mismatches.
- The Run-end refresh completes before `finalizeRun()` calls `settle()`; if the terminal frame has already landed, `setGitState()` applies one more idempotent patch.
- `cmdStatus` is now async; when a mock bridge has no GitObserver, it skips the Git line to stay compatible with existing test stubs.
