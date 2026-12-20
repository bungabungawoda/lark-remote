[简体中文](../../zh/architecture/git-awareness.md) | English

# Git awareness: status line and boundaries

> Status: read-only Git observation is implemented (Repository / Branch / Change Set entries and line changes / ahead-behind / current worktree).

## 1. Audience and goals

For developers changing the bridge. The goal is to let a remote user answer three questions in Feishu:

1. Which Repository, Worktree, and Branch am I in?
2. What uncommitted changes are there?
3. Is it safe for the agent to keep editing?

The bridge only observes Git; it does not operate Git on the user's behalf.

## 2. First principles

Git support is not a status line; it is a four-layer control loop:

1. **Observe**: Repository, Branch, Change Set. Read-only, highest value.
2. **Isolate**: working directory, Branch. Mutates the filesystem; must be explicitly initiated by the user.
3. **Review**: diff, staged/unstaged, ahead/behind. Read-only, but potentially large.
4. **Deliver**: commit, PR, CI. Involves credentials and external side effects.

The bridge only implements layer 1: it never creates, deletes, or switches branches, and never changes the working directory. It observes only the current Workspace's worktree.

## 3. Scope

### In scope

- `/status` shows the current Repository, Branch, Change Set, and ahead/behind; in a linked worktree it also shows the current worktree name and path.
- The Run card shows the same Git Snapshot for the current worktree; it refreshes once at Run end and shows a one-line notice when the branch changes.
- When there are no untracked, conflicted, or binary changes, show final added/deleted line counts for tracked files against `HEAD`.
- Non-Git directories show no Git line; a read timeout never blocks a Run.
- Read-only commands only, all through `src/platform/spawn.ts`.

### Out of scope

- No command that writes Git state (no branch switching, staging, or committing).
- No diff card, PR card, or CI status.
- No prompt injection, no Run interception, no main-branch protection.
- No polling and no `fs.watch`.

## 4. Domain model

Term definitions live in the repository root [`CONTEXT.md`](../../../CONTEXT.md). The implementation uses three concepts:

- **Git Snapshot**: a read-only snapshot of the Repository / Branch / Change Set for the current Workspace's worktree.
- **Git State**: Snapshot plus error classification.
- **Git View**: the display model for the card and `/status`; it never drives business decisions.

## 5. Data shapes

```ts
export interface GitSnapshot {
  worktreeRoot: string;
  gitDir: string;
  commonDir: string;
  linkedWorktree: boolean;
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
  lineChanges?: {
    additions: number;
    deletions: number;
  };
  operation?: 'merge' | 'rebase' | 'cherry-pick' | 'revert' | 'bisect';
  observedAt: number;
}

export interface GitState {
  snapshot: GitSnapshot | null;
  error?: 'not-a-repo' | 'timeout' | 'unavailable';
}

export interface GitStateView {
  snapshot: GitSnapshot | null;
  notice?: string;
}
```

`linkedWorktree` indicates whether the current Workspace is in a linked worktree (`gitDir` differs from `commonDir`). `gitDir` / `commonDir` locate `.git` and in-progress operation markers; the bridge does not enumerate other worktrees in the repository.

`lineChanges` is present only when the working-tree changes can be counted completely: tracked files only, no untracked files, no conflicts, no binary records, and a successful diff command. It compares `HEAD` with the final working tree, does not double-count staged and unstaged overlays, and is absent otherwise so the UI falls back to `±N`.

## 6. Architecture

### 6.1 GitObserver

Implementation lives in `src/git/`:

- `status.ts`: `observe(cwd)`, `state(cwd)`, `beginRun(cwd)`, `endRun(tracker)`, caching, single-flight, timeouts.
- `parse.ts`: pure parsers for `git status --porcelain=v2 --branch`, `git diff --numstat -z`, and `git rev-parse`, plus path canonicalization and label sanitization.
- `format.ts`: turns `GitState` into `/status` lines, the Run-card line, and notice text.

`GitObserver` does not depend on Bridge, Router, or Card; Bridge and Router only consume it.

### 6.2 Refresh strategy

| Trigger | Snapshot |
|---|---|
| Run start | Background `observe(cwd)`; never blocks agent startup |
| Run end | Wait for the start observation, invalidate that cwd cache, then force refresh within `runEndBudgetMs` |
| `/cd`, `/ws use`, `/ls` switch | Invalidate the target cwd cache |
| `/status` | Read cache; refresh on miss or expiry |
| Periodic polling / `fs.watch` | None |

When the Run-start Snapshot arrives, `RunCardSession.setGitState({ snapshot })` updates the card; if the Run has already ended, it is discarded and the Run-end Snapshot wins.

At Run end, refresh the Snapshot, then call `cardSession.setGitState(toGitStateView(end, start))` before settling the terminal card. When both start and end snapshots exist and their branch labels differ, add one notice line: `分支: <start> → <end>`. On timeout, reuse the start Snapshot and record a `timeout` error.

### 6.3 Timeouts, caching, and concurrency

- Each git read command times out at 800ms; Run-end refresh budget: 1000ms.
- `status` and `diff --numstat` run in parallel; a diff timeout, failure, or uncountable record omits only `lineChanges` and preserves repository, branch, change counts, and the `±N` fallback.
- Snapshot cache is keyed by resolved cwd with a 5s TTL; `/cd`, `/ws use`, and Run end invalidate the relevant cache entry.
- Reads for the same cwd are single-flight to avoid spawning multiple `git` processes.
- When the Run-end budget expires, in-flight read-only `git` processes for that cwd are killed so Windows does not keep temporary directories busy with `EBUSY`.
- Failures only log at `debug`; no error card is sent. `/status` shows a readable line; the Run card omits the Git line when no Snapshot is available.

### 6.4 Commands

```text
git -C <workspace> rev-parse --show-toplevel --absolute-git-dir --path-format=absolute --git-common-dir
git -C <workspace> -c core.fsmonitor=false --no-optional-locks status --porcelain=v2 --branch --untracked-files=normal
git -C <workspace> -c core.fsmonitor=false --no-optional-locks diff --no-ext-diff --no-textconv --numstat -z -M HEAD
```

The diff command is read-only; `--no-ext-diff --no-textconv` prevents external diff programs; `-M` recognizes renames so a pure rename is not counted as a full deletion and addition.

In-progress Git operations are detected from marker files under `gitDir`: `MERGE_HEAD`, `rebase-merge`, `rebase-apply`, `CHERRY_PICK_HEAD`, `REVERT_HEAD`, `BISECT_LOG`.

All commands use `spawnProcess()` with an argument array; `windowsHide` is on by default and no shell is involved.

## 7. UI

### 7.1 `/status`

`cmdStatus` in `src/router/actions/command-actions.ts` awaits `GitObserver.state(cwd)` and renders:

```text
- git: lark-remote@main · wt:feat-x · +12 -3 · ↑2↓1
- worktree: `/path/to/feat-x`（关联）
```

- `repo@branch`: repository name and current branch; detached HEAD shows `detached:<short>`, and an unborn branch shows `main(new)`.
- `wt:<name>` and `- worktree: <path>`: shown only when the current Workspace is in a linked worktree; only the current worktree is printed, never other worktrees.
- `+A -D`: final added and deleted line counts for tracked files against `HEAD`; staged and unstaged changes are combined, and renames count actual edits.
- When untracked files, conflicts, binary changes, an unborn branch, or an unavailable diff prevent complete counts, fall back to `±N`: the total staged, unstaged, untracked, and conflicted changes.
- `↑N↓M`: ahead / behind relative to upstream; omitted when there is no upstream.
- In-progress merge / rebase / cherry-pick / revert / bisect appends the operation name.
- Non-Git directory: `- git: 非 git 目录`; timeout: `- git: 读取超时`; unavailable: `- git: 不可用`.

### 7.2 Run card

Insert a `notation` div after `statusRow` in `src/card/run-renderer.ts`:

```text
lark-remote@main · wt:feat-x · +12 -3 · ↑2↓1
```

- Detached HEAD, unborn branches, and in-progress operations follow the same rules as `/status`.
- When the current Workspace is in a linked worktree, the card shows the current `wt:<name>`.
- Non-Git directories or a missing Snapshot render no Git line.
- Branch-change notice: `分支: main → feat/x`.

`RunState` uses optional `git?: GitStateView`; `RunCardSession.setGitState()` only updates card state and never enters the agent event stream.

### 7.3 Narrow screens

- The Git line is a single `div` joined with ` · `; it does not use a `column_set` with auto+grow short text side by side.
- The Run-card Git line is capped at 48 display cells; the `/status` line at 72.
- When too long, drop ahead/behind first, then the current `wt:`, and finally middle-truncate `repo@branch`, preserving the tail of both repository and branch.
- A final `truncateToDisplayWidth()` fallback guarantees no wrapping or vertical stacking on narrow phone screens.

## 8. Configuration

The `git` section has Zod defaults and works when omitted:

```yaml
git:
  enabled: true
  statusTimeoutMs: 800
  snapshotTtlMs: 5000
  runEndBudgetMs: 1000
```

- With `enabled: false`, Git reads are skipped entirely and neither `/status` nor the Run card shows Git lines.
- Every field has a default, so old configurations need no migration.

## 9. Security and performance

- Read-only commands only; never `git config`, `git checkout`, `git commit`, or any command that writes Git state.
- `-c core.fsmonitor=false` prevents external fsmonitor hooks; `--no-optional-locks` avoids writing the index.
- Never read `.git/config`, remote URLs, or credentials; `upstream` only shows the branch name.
- Branch names are stripped of control characters and length-limited.
- Git reads never block agent startup.
- Large repositories degrade on timeout; no retries and no polling.

## 10. Testing and acceptance

### Unit and integration

- `src/git/parse.test.ts` covers porcelain v2, `numstat -z` regular/rename/binary records, empty output, and three-line `rev-parse` output.
- `src/git/status.test.ts` builds temporary repos under `os.tmpdir()` and covers non-Git, branch and changes, the final staged+unstaged diff, binary/conflict/unborn fallback, current linked-worktree detection, and branch refresh at Run end.
- `src/git/format.test.ts` covers line-count replacement, zero-line fallback, `repo@branch`, the current worktree segment, narrow-screen budget, `/status` lines, branch-change notice, and start-Snapshot fallback when refresh fails.
- `src/card/git-row.test.ts` covers line-count replacement in the Run card, narrow-screen budget, branch-change notice, and omission without a Snapshot.
- `src/bridge/git-awareness.test.ts` covers the Run-card Git line and branch-change notice at Run end while keeping the working directory unchanged.
- `src/router/actions/git-status.test.ts` covers repository/branch and non-Git lines in `/status`.
- New tests are registered in `test-classification.json`.

### Acceptance

1. In a normal repository, `/status` shows Repository, Branch, Change Set, and ahead/behind.
2. When counts are complete, show `+A -D`; otherwise fall back to `±N` instead of showing uncountable changes as zero.
3. The Run card shows Git state; a branch change at Run end shows a notice.
4. Non-Git directories show no Git line; read timeouts never block messages or Runs.
5. The bridge never runs a command that writes Git state.
6. On narrow phone screens (320–360px), the Git line neither wraps nor stacks vertically.

## 11. Phases and decisions

- **Implemented**: GitObserver + parser + format + `/status` + Run card + final diff line counts + branch-change notice + tests.
- **Unscheduled**: diff card, PR links, CI status.

Confirmed decisions:

1. Git observation is read-only; the bridge never writes Git state.
2. The Snapshot refreshes once at Run end; a notice appears only when the start and end branches differ.
3. No periodic polling and no `fs.watch`.
4. Non-Git directories show no Git line; read timeouts never block messages or Runs.
5. On narrow screens, the Git line stays on one line without wrapping or stacking.

Implementation notes:

- `cmdStatus` is async; when a mock bridge has no GitObserver, it skips the Git line to stay compatible with existing test stubs.
- The Run-end refresh completes before `finalizeRun()` calls `settle()`; if the terminal frame has already landed, `setGitState()` applies one more idempotent patch.
- Path comparisons run `realpath` first, avoiding macOS `/var` → `/private/var` symlink mismatches in cache and process matching.
