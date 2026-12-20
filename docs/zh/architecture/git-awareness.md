[English](../../en/architecture/git-awareness.md) | 简体中文

# Git 感知：状态栏、worktree 观测与边界

> 状态：P1/P2 已实现（2026-12-11）。首期范围与关键边界见下文。

## 1. 读者与目标

面向要改 bridge 的开发者。目标：让远程用户在飞书里回答四个问题：

1. 我在哪个 Repository、Worktree、Branch？
2. 当前有哪些未提交改动？
3. 现在适不适合让 agent 继续改？
4. agent 新建的 worktree 在哪里？

首期只做「看见」，不做「替用户操作 Git」。

## 2. 第一性原理

Git 能力不是一条状态栏，而是四层控制回路：

1. **观察**：Repository、Worktree、Branch、Change Set。只读，收益最高。
2. **隔离**：Worktree、Branch。会改文件系统，必须由用户显式发起。
3. **审阅**：diff、staged/unstaged、ahead/behind。只读，但可能很大。
4. **交付**：commit、PR、CI。涉及凭据和外部副作用。

本项目首期只做第 1 层，并把第 2 层的「worktree 发现」纳入观察：agent 创建 worktree，bridge 在 Run 结束后看见它。bridge 不创建、不删除、不切换 worktree。

## 3. 范围

### 首期做

- `/status` 显示当前 Repository、Worktree、Branch、Change Set、ahead/behind。
- Run 卡显示同一份 Git Snapshot；Run 结束后刷新一次，并显示分支变化或新 worktree。
- Run 卡发现新 worktree 时提供「切换」按钮；按钮复用 `/cd` 语义，不是新命令。
- Run 结束后执行一次 `git worktree list --porcelain`，刷新 Worktree Inventory。
- 非 Git 目录不显示 Git 行；读取超时不阻塞 Run。
- 只读命令，全部经 `src/platform/spawn.ts`。

### 首期不做

- 不提供 `/wt` 命令。
- 不把「切换」按钮做成新命令；它只复用 `/cd`。
- 不创建、删除、切换 worktree。
- 不注入 prompt，不拦截 Run，不做 main 分支保护。
- 不做 diff 卡、PR 卡、CI 状态。
- 不做 `/ws` 列表注解、置顶项目卡。
- 不轮询、不使用 `fs.watch`。

## 4. 领域模型

术语定义见仓库根目录 [`CONTEXT.md`](../../../CONTEXT.md)。实现侧只使用以下四个概念：

- **Git Snapshot**：当前 Workspace 所在 Worktree 的只读快照。
- **Worktree Inventory**：当前 Repository 下所有 Worktree 的只读清单。
- **Git State**：Snapshot + Inventory + 观测时间 + 错误分类。
- **Git View**：给卡片和 `/status` 用的展示模型，不参与业务判断。

## 5. 数据形状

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

`worktreeName` 取 Worktree 目录的 basename；主 checkout 与 linked worktree 都用同一规则。`linkedWorktree` 由 `gitDir !== commonDir` 判定。

## 6. 架构

### 6.1 GitObserver

新增 `src/git/`，三个文件：

- `status.ts`：`observe(cwd)`、`inventory(repoRoot)`、缓存、单飞、超时。
- `parse.ts`：`git status --porcelain=v2 --branch` 与 `git worktree list --porcelain` 的纯解析器。
- `format.ts`：把 `GitState` 转成 `/status` 行、Run 卡行、notice 文案。

`GitObserver` 不依赖 Bridge、Router、Card；Bridge 和 Router 只消费它。

### 6.2 刷新策略

| 触发点 | Snapshot | Inventory |
|---|---|---|
| Run 开始 | 异步刷新；不阻塞 agent 启动 | 缓存为空时补一次基线 |
| Run 结束 | 刷新 | 刷新一次 |
| `/cd`、`/ws use`、`/ls` 切换 | 使缓存失效并异步刷新 | 不刷新 |
| `/status` | 刷新（带超时） | 缓存为空时补一次；否则读缓存 |
| 定时轮询 / `fs.watch` | 不做 | 不做 |

Run 开始时的 Snapshot 到达后，通过 `RunCardSession.setGitSnapshot()` 更新卡片；如果到达时 Run 已结束，丢弃，以 Run 结束时的 Snapshot 为准。

Run 结束时先刷新 Snapshot 与 Inventory，再渲染终态卡；超时则使用最后一次 Snapshot，Inventory 保留旧值。

Inventory 的「新增」判断需要一个基线：Run 开始时如果该 Repository 还没有缓存清单，异步补一次基线（不阻塞 Run）；已有缓存则直接复用。Run 结束后再扫一次，与基线对比得到新增/消失的 worktree。

### 6.3 超时、缓存与并发

- Snapshot 超时 800ms；Inventory 超时 1000ms。
- Snapshot 缓存按 cwd，TTL 5s；`/cd`、`/ws use`、Run 结束时立即失效。
- Inventory 缓存按 `commonDir`（同一仓库的多个 worktree 共享），TTL 30s；只在 Run 结束和 `/status` 冷启动时刷新。
- 同一 cwd / repoRoot 的读取做单飞，避免并发拉起多个 `git`。
- 超时或失败只记 `debug` 日志，不向用户发错误卡；`/status` 显示 `读取超时`，Run 卡省略 Git 行。

### 6.4 读取命令

```text
git -C <workspace> rev-parse --show-toplevel --absolute-git-dir --path-format=absolute --git-common-dir
git -C <workspace> -c core.fsmonitor=false --no-optional-locks status --porcelain=v2 --branch --untracked-files=normal
git -C <workspace> worktree list --porcelain
```

进行中的 Git 操作通过 `gitDir` 下的标记文件判断：`MERGE_HEAD`、`rebase-merge`、`rebase-apply`、`CHERRY_PICK_HEAD`、`REVERT_HEAD`、`BISECT_LOG`。

全部使用 `spawnProcess()`，参数数组、`windowsHide` 默认开启，不走 shell。

## 7. UI

### 7.1 `/status`

在 `src/router/actions/command-actions.ts` 的 `cmdStatus` 中增加：

```text
- git: 🌿 lark-remote@main · wt:feat-x · ±3 · ↑2↓1
- worktree: /path/to/feat-x（关联）
- worktrees: main (/path), feat-x (/path)
```

- 非 Git 目录：`- git: 非 git 目录`。
- 读取超时：`- git: 读取超时`。
- Worktree 列表最多显示 5 条，超出显示「另有 N 个」。
- `cmdStatus` 改为 async，等待 Snapshot；Inventory 读缓存。

### 7.2 Run 卡

在 `src/card/run-renderer.ts` 的 `statusRow` 之后插入一行 `notation` div：

```text
🌿 lark-remote@main · wt:feat-x · ±3 · ↑2↓1
```

- 主 checkout 省略 `wt:` 段；linked worktree 显示 `wt:<name>`。
- detached HEAD 显示 `detached:1a2b3c`；unborn branch 显示 `main(new)`。
- 进行中的操作显示 `· rebase` 等。
- 非 Git 目录或读取超时：不渲染该行。

Run 结束时的额外 notice（最多一行）：

- 分支变化：`🌿 分支: main → feat-x`。
- 新 worktree：`🧵 新 worktree: feat-x · /path`。
- 当前 worktree 消失：`⚠️ 当前 worktree 已不存在`，不自动切换 cwd。

`RunState` 增加可选 `git?: GitStateView`；`RunCardSession` 增加 `setGitSnapshot()`，只更新卡片状态，不进入 agent 事件流。

新 worktree notice 最多显示一条；多个新增时显示第一个并追加「另有 N 个」，完整清单进 `/status`。notice 只留提示；「切换到 <worktree>」按钮放在卡片底部、主操作行之后单独一行（占满卡片宽度，标签带截断后的 worktree 名），不并进 stop/Compact/新会话 那一排——手机窄屏下四个 auto 列会把文案挤成省略号。

- 按钮 payload：`{ cmd: 'git.useWorktree', path: '<absolute path>' }`。
- handler 先用当前 Repository 的 Inventory 校验 path 属于已发现的 worktree，再调用 `switchCwdAndNotify()`；不直接执行 `git` 命令。
- 路径不存在、已不在 Inventory、或不是目录时返回 toast，不切 cwd。
- 该动作是控制操作，不进串行队列；与 `/cd` 一样会清空当前 session。

### 7.3 窄屏

- Git 行是单个 `div`，用 ` · ` 分隔，不使用 `column_set` 的 auto+grow 并排短文本。
- 总宽度上限 48 个显示单位；超长先丢 ahead/behind，再丢 worktree，最后用 `truncateToDisplayWidth()` 截断。
- 分支名优先保留；仓库名可用 `truncateMiddleToDisplayWidth()` 保留尾部。

## 8. Agent 自主 worktree 流程

1. 用户在飞书里让 agent 为任务创建 worktree，例如「为这个任务开一个 feat-x worktree」。
2. agent 执行 `git worktree add`；bridge 不参与。
3. Run 结束，bridge 刷新 Worktree Inventory，发现新路径。
4. Run 终态卡显示 `🧵 新 worktree: feat-x · /path`；`/status` 的 `worktrees` 行也可见。
5. 用户点 Run 卡的「切换」按钮，或发 `/cd <path>` 切过去；两者共用 `switchCwdAndNotify()`，`/cd` 清 session 的既有语义不变。

没有 `/wt` 命令。bridge 不猜测用户想切到哪个 worktree，也不自动切换。

## 9. 配置

新增可选配置段；不写也能用默认值：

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

- `enabled: false` 时完全跳过 Git 读取，`/status` 与 Run 卡都不显示 Git 行。
- 所有字段有 Zod 默认值，不强制迁移旧配置。

## 10. 安全与性能

- 只跑只读命令；不跑 `git config`、`git checkout`、`git commit`、`git worktree add/remove`。
- `-c core.fsmonitor=false` 防止触发外部 fsmonitor hook；`--no-optional-locks` 避免写 index。
- 不读取 `.git/config`、remote URL、凭据；`upstream` 只显示分支名。
- 分支名、worktree 名、路径做控制字符清理和长度限制。
- Git 读取不阻塞 agent 启动。
- 大仓库超时直接省略，不重试、不轮询。

## 11. 测试与验收

### 单元与集成

- `parse.ts` 用 porcelain v2 fixture 覆盖：clean、staged、unstaged、untracked、conflicted、detached、unborn、ahead/behind、rename、branch 含 `/` 与中文。
- `status.ts` 用 `os.tmpdir()` 建临时 repo 覆盖：非 Git、linked worktree、主 checkout、bare、merge/rebase 进行中、超时、路径含空格。
- `format.ts` 覆盖窄屏截断与字段丢弃顺序。
- `RunCardSession` 覆盖 Snapshot 到达、终态刷新、分支变化 notice、新 worktree notice、非 Git 不渲染。
- `git.useWorktree` 覆盖合法路径、非 Inventory 路径、路径已消失、按钮回调后 session 清空。
- `cmdStatus` 覆盖 Git 行、非 Git 行、超时行、Worktree 列表上限。
- 新测试登记进 `test-classification.json`。

### 验收

1. 普通仓库里 `/status` 1 秒内显示 Repository、Branch、Worktree、Change Set、ahead/behind。
2. Run 卡显示开始与结束的 Git 状态；分支变化或新 worktree 有 notice。
3. agent 创建的 worktree 在 Run 结束后被 `/status` 看见，Run 卡出现「切换」按钮；不存在 `/wt` 命令。
4. 非 Git 目录不显示 Git 行；超时不阻塞消息与 Run。
5. bridge 不执行任何写 Git 命令。
6. 手机窄屏（320–360px）Git 行不折行、不竖排。

## 12. 分阶段

- **P1**：GitObserver + parser + `/status` + Run 卡 + 测试。
- **P2**：Run 结束 Inventory 刷新 + 新 worktree/分支变化 notice + `git.useWorktree` 切换按钮 + `/status` worktree 列表。
- **P3**（未排期）：diff 卡、PR 链接、CI 状态。

## 13. 已确认决策

1. Worktree Inventory 在 Run 结束刷新；`/status` 在缓存为空时补一次，之后读缓存。
2. 没有 `/wt` 命令；Run 卡提供「切换」按钮，复用 `/cd` 语义，会清空当前 session。
3. Run 卡与 `/status` 显示 `repo@branch`；`/status` 最多列 5 个 worktree，超出显示「另有 N 个」。
4. 首期不注入 prompt、不做 main 分支保护。
5. agent 拥有 worktree 生命周期；bridge 只读观测，不创建、不删除、不自动切换。

## 14. 实现口径

- 新 worktree notice 只显示第一条；多个新增时追加「另有 N 个」，避免卡片按钮过多。
- 首次 Run 没有 Inventory 基线时，Run 开始会异步补一次基线；这是一次额外扫描，不阻塞 Run。
- 「切换」按钮只在 Run 卡发现新 worktree 时出现，不是每张卡都有。
- 当前 worktree 消失只提示，不自动切 cwd；避免 Run 结束后目录被静默换掉。
- Snapshot 的 `gitDir` / `commonDir` 与 worktree 路径比较先做 `realpath`，避免 macOS `/var` → `/private/var` 这类符号链接导致当前 worktree 判定失败。
- Run 结束的刷新在 `finalizeRun()` 调用 `settle()` 之前完成；若终态帧已先行落地，`setGitState()` 会再补一次幂等 patch。
- `cmdStatus` 已改为 async；mock bridge 没有 GitObserver 时跳过 Git 行，保持既有测试桩兼容。
