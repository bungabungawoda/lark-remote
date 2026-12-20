[English](../../en/architecture/git-awareness.md) | 简体中文

# Git 感知：状态栏与边界

> 状态：只读 Git 观测已实现（Repository / Branch / Change Set 条目与行数 / ahead-behind / 当前 worktree）。

## 1. 读者与目标

面向要改 bridge 的开发者。目标：让远程用户在飞书里回答三个问题：

1. 我在哪个 Repository、Worktree、Branch？
2. 当前有哪些未提交改动？
3. 现在适不适合让 agent 继续改？

只做只读观测，不替用户操作 Git。

## 2. 第一性原理

Git 能力不是一条状态栏，而是四层控制回路：

1. **观察**：Repository、Branch、Change Set。只读，收益最高。
2. **隔离**：工作目录、Branch。会改文件系统，必须由用户显式发起。
3. **审阅**：diff、staged/unstaged、ahead/behind。只读，但可能很大。
4. **交付**：commit、PR、CI。涉及凭据和外部副作用。

本项目只做第 1 层观察：bridge 不创建、不删除、不切换分支，也不改变工作目录；只观测当前 Workspace 所在 worktree。

## 3. 范围

### 已实现

- `/status` 显示当前 Repository、Branch、Change Set、ahead/behind；关联 worktree 同时显示当前 worktree 名称与路径。
- Run 卡显示同一份当前 worktree 的 Git Snapshot；Run 结束刷新一次，分支变化时显示一行 notice。
- 无未跟踪、冲突或二进制变更时，展示已跟踪文件相对 `HEAD` 的最终增删行数。
- 非 Git 目录不显示 Git 行；读取超时不阻塞 Run。
- 只读命令，全部经 `src/platform/spawn.ts`。

### 不做

- 不执行任何写 Git 状态的命令（不切换分支、不暂存、不提交）。
- 不做 diff 卡、PR 卡、CI 状态。
- 不注入 prompt，不拦截 Run，不做 main 分支保护。
- 不轮询，不使用 `fs.watch`。

## 4. 领域模型

术语定义见仓库根目录 [`CONTEXT.md`](../../../CONTEXT.md)。实现侧只使用以下三个概念：

- **Git Snapshot**：当前 Workspace 所在 Worktree 的 Repository / Branch / Change Set 的只读快照。
- **Git State**：Snapshot + 错误分类。
- **Git View**：给卡片和 `/status` 用的展示模型，不参与业务判断。

## 5. 数据形状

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

`linkedWorktree` 表示当前 Workspace 是否位于关联 worktree（`gitDir` 与 `commonDir` 不同）。`gitDir` / `commonDir` 用于定位 `.git` 与进行中的操作标记；不枚举仓库内其他 worktree。

`lineChanges` 只在工作树改动可完整统计时存在：已跟踪文件、无未跟踪文件、无冲突、无二进制记录，且 diff 命令成功。它比较 `HEAD` 与当前工作树的最终内容，staged 与 unstaged 不重复计数；不完整时字段缺席，展示层回退到 `±N`。

## 6. 架构

### 6.1 GitObserver

实现位于 `src/git/`：

- `status.ts`：`observe(cwd)`、`state(cwd)`、`beginRun(cwd)`、`endRun(tracker)`、缓存、单飞、超时。
- `parse.ts`：`git status --porcelain=v2 --branch`、`git diff --numstat -z` 与 `git rev-parse` 的纯解析器，以及路径规范化与标签清理。
- `format.ts`：把 `GitState` 转成 `/status` 行、Run 卡行与 notice 文案。

`GitObserver` 不依赖 Bridge、Router、Card；Bridge 和 Router 只消费它。

### 6.2 刷新策略

| 触发点 | Snapshot |
|---|---|
| Run 开始 | 后台 `observe(cwd)`；不阻塞 agent 启动 |
| Run 结束 | 等起始观测完成，使该 cwd 缓存失效后强制刷新；总预算 `runEndBudgetMs` |
| `/cd`、`/ws use`、`/ls` 切换 | 使目标 cwd 缓存失效 |
| `/status` | 读缓存；缺失或过期时重新观测 |
| 定时轮询 / `fs.watch` | 不做 |

Run 开始的 Snapshot 到达后，通过 `RunCardSession.setGitState({ snapshot })` 更新卡片；如果到达时 Run 已结束则丢弃，以 Run 结束时的 Snapshot 为准。

Run 结束时先刷新 Snapshot，再调用 `cardSession.setGitState(toGitStateView(end, start))` 并收尾终态卡。起止 Snapshot 都存在且分支标签不同时，附一行 notice：`分支: <start> → <end>`。刷新超时时沿用起始 Snapshot，并记录 `timeout` 错误。

### 6.3 超时、缓存与并发

- 每条 git 读取命令超时 800ms；Run 结束刷新预算 1000ms。
- `status` 与 `diff --numstat` 并行读取；diff 超时、失败或出现不可统计记录时只省略 `lineChanges`，不影响仓库、分支、状态条目和 `±N` 回退。
- Snapshot 缓存按解析后的 cwd 保存，TTL 5s；`/cd`、`/ws use` 与 Run 结束会失效对应缓存。
- 同一 cwd 的读取做单飞，避免并发拉起多个 `git`。
- Run 结束预算用尽时终止该 cwd 下在途的只读 `git` 子进程，避免 Windows 上子进程占用临时目录导致 `EBUSY`。
- 失败只记 `debug` 日志，不向用户发错误卡；`/status` 显示可读的一行，Run 卡在没有 Snapshot 时省略 Git 行。

### 6.4 读取命令

```text
git -C <workspace> rev-parse --show-toplevel --absolute-git-dir --path-format=absolute --git-common-dir
git -C <workspace> -c core.fsmonitor=false --no-optional-locks status --porcelain=v2 --branch --untracked-files=normal
git -C <workspace> -c core.fsmonitor=false --no-optional-locks diff --no-ext-diff --no-textconv --numstat -z -M HEAD
```

diff 命令只读；`--no-ext-diff --no-textconv` 禁止外部 diff 程序；`-M` 识别重命名，避免纯重命名被算成整文件删除和新增。

进行中的 Git 操作通过 `gitDir` 下的标记文件判断：`MERGE_HEAD`、`rebase-merge`、`rebase-apply`、`CHERRY_PICK_HEAD`、`REVERT_HEAD`、`BISECT_LOG`。

全部使用 `spawnProcess()`，参数数组、`windowsHide` 默认开启，不走 shell。

## 7. UI

### 7.1 `/status`

`src/router/actions/command-actions.ts` 的 `cmdStatus` 异步等待 `GitObserver.state(cwd)`，输出：

```text
- git: lark-remote@main · wt:feat-x · +12 -3 · ↑2↓1
- worktree: `/path/to/feat-x`（关联）
```

- `repo@branch`：仓库名与当前分支；detached HEAD 显示 `detached:<short>`，未提交分支显示 `main(new)`。
- `wt:<name>` 与 `- worktree: <path>`：只在当前 Workspace 位于关联 worktree 时显示；只打印当前 worktree，不列出其他 worktree。
- `+A -D`：已跟踪文件相对 `HEAD` 的最终新增、删除行数；staged 与 unstaged 合并计算，重命名按实际增删计数。
- 存在未跟踪、冲突、二进制、unborn 分支或 diff 不可用时，回退为 `±N`：staged、unstaged、untracked、conflicted 四类改动总数。
- `↑N↓M`：相对 upstream 的 ahead / behind；没有 upstream 时省略。
- 进行中的 merge / rebase / cherry-pick / revert / bisect 追加操作名。
- 非 Git 目录显示 `- git: 非 git 目录`；读取超时显示 `- git: 读取超时`；读取不可用显示 `- git: 不可用`。

### 7.2 Run 卡

在 `src/card/run-renderer.ts` 的 `statusRow` 之后插入一行 `notation` div：

```text
lark-remote@main · wt:feat-x · +12 -3 · ↑2↓1
```

- detached HEAD / unborn / 进行中操作的显示规则与 `/status` 相同。
- 当前 Workspace 位于关联 worktree 时显示当前 `wt:<name>`。
- 非 Git 目录或没有 Snapshot 时不渲染 Git 行。
- 分支变化 notice：`分支: main → feat/x`。

`RunState` 使用可选 `git?: GitStateView`；`RunCardSession.setGitState()` 只更新卡片状态，不进入 agent 事件流。

### 7.3 窄屏

- Git 行是单个 `div`，用 ` · ` 分隔，不使用 `column_set` 的 auto+grow 并排短文本。
- Run 卡 Git 行宽度上限 48 个显示单位；`/status` 行上限 72。
- 超长时先丢 ahead/behind，再丢当前 `wt:`，最后对 `repo@branch` 做中间省略，优先保留分支尾部和仓库尾部。
- 最终再用 `truncateToDisplayWidth()` 兜底，保证手机窄屏不折行、不竖排。

## 8. 配置

`git` 段有 Zod 默认值，不写也能用：

```yaml
git:
  enabled: true
  statusTimeoutMs: 800
  snapshotTtlMs: 5000
  runEndBudgetMs: 1000
```

- `enabled: false` 时完全跳过 Git 读取，`/status` 与 Run 卡都不显示 Git 行。
- 所有字段都有默认值，旧配置无需迁移。

## 9. 安全与性能

- 只跑只读命令；不跑 `git config`、`git checkout`、`git commit` 或任何写 Git 状态的命令。
- `-c core.fsmonitor=false` 防止触发外部 fsmonitor hook；`--no-optional-locks` 避免写 index。
- 不读取 `.git/config`、remote URL、凭据；`upstream` 只显示分支名。
- 分支名做控制字符清理和长度限制。
- Git 读取不阻塞 agent 启动。
- 大仓库超时直接降级，不重试、不轮询。

## 10. 测试与验收

### 单元与集成

- `src/git/parse.test.ts` 覆盖 porcelain v2、`numstat -z` 的普通/重命名/二进制记录、空输出，以及 `rev-parse` 三行输出。
- `src/git/status.test.ts` 用 `os.tmpdir()` 建临时仓库，覆盖非 Git、分支与改动、staged+unstaged 最终 diff、二进制/冲突/unborn 降级、当前关联 worktree 识别和 Run 结束刷新。
- `src/git/format.test.ts` 覆盖行数替换、零行回退、`repo@branch`、当前 worktree 段、窄屏预算、`/status` 行、分支变化 notice 与刷新失败回退起始 Snapshot。
- `src/card/git-row.test.ts` 覆盖 Run 卡行数替换、窄屏预算、分支变化 notice 与无 Snapshot 时省略 Git 行。
- `src/bridge/git-awareness.test.ts` 覆盖 Run 卡 Git 行与 Run 结束分支变化 notice，且不改变工作目录。
- `src/router/actions/git-status.test.ts` 覆盖 `/status` 的仓库/分支行与非 Git 行。
- 新测试登记进 `test-classification.json`。

### 验收

1. 普通仓库里 `/status` 显示 Repository、Branch、Change Set、ahead/behind。
2. 可完整统计时显示 `+A -D`，其余情况回退 `±N`，不把不可统计变化显示成零行。
3. Run 卡显示 Git 状态；Run 结束时分支变化显示 notice。
4. 非 Git 目录不显示 Git 行；读取超时不阻塞消息与 Run。
5. bridge 不执行任何写 Git 状态的命令。
6. 手机窄屏（320–360px）Git 行不折行、不竖排。

## 11. 阶段与决策

- **已实现**：GitObserver + parser + format + `/status` + Run 卡 + 最终 diff 行数 + 分支变化 notice + 测试。
- **未排期**：diff 卡、PR 链接、CI 状态。

已确认决策：

1. Git 观测只读；bridge 不执行写 Git 状态的命令。
2. Run 结束时刷新一次 Snapshot；起止分支不同才显示 notice。
3. 不做定时轮询，不使用 `fs.watch`。
4. 非 Git 目录不显示 Git 行；读取超时不阻塞消息与 Run。
5. 窄屏下 Git 行保持单行，不折行、不竖排。

实现口径：

- `cmdStatus` 已是 async；mock bridge 没有 GitObserver 时跳过 Git 行，保持既有测试桩兼容。
- Run 结束刷新在 `finalizeRun()` 调用 `settle()` 之前完成；若终态帧已先行落地，`setGitState()` 再补一次幂等 patch。
- 路径比较先做 `realpath`，避免 macOS `/var` → `/private/var` 这类符号链接导致缓存或进程匹配失败。
