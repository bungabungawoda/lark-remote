/** GitObserver：只读观测 + 缓存 + 单飞 + 超时。不依赖 Bridge / Router / Card。 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnProcess } from '../platform/spawn.js';
import { getLogger } from '../logger/index.js';
import type { GitConfig } from '../config/index.js';
import {
  canonicalGitPath,
  parseRevParse,
  parseStatusV2,
  parseWorktreeList,
  sameGitPath,
  type GitError,
  type GitSnapshot,
  type GitState,
  type WorktreeInfo,
} from './parse.js';

export interface ObserveOutcome {
  snapshot: GitSnapshot | null;
  error?: GitError;
}

export interface GitRunTracker {
  readonly cwd: string;
  /** 后台预热：观测起始 Snapshot + Inventory 基线，不阻塞 Run。 */
  readonly primePromise: Promise<void>;
  startSnapshot?: GitSnapshot;
  startWorktrees?: WorktreeInfo[];
  baselinePaths?: Set<string>;
}

export interface GitRunEnd {
  state: GitState;
  newWorktrees: WorktreeInfo[];
  currentWorktreeMissing: boolean;
}

interface GitExecResult {
  stdout: string;
  stderr: string;
  code: number | null;
  timedOut: boolean;
  spawnError?: Error;
}

interface CacheEntry<T> {
  value: T;
  at: number;
}

const OPERATION_MARKERS: ReadonlyArray<readonly [string, GitSnapshot['operation']]> = [
  ['MERGE_HEAD', 'merge'],
  ['rebase-merge', 'rebase'],
  ['rebase-apply', 'rebase'],
  ['CHERRY_PICK_HEAD', 'cherry-pick'],
  ['REVERT_HEAD', 'revert'],
  ['BISECT_LOG', 'bisect'],
];

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(undefined), ms);
    timer.unref?.();
    void promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(undefined);
      },
    );
  });
}

export class GitObserver {
  private opts: GitConfig;
  private readonly snapshots = new Map<string, CacheEntry<ObserveOutcome>>();
  private readonly inventories = new Map<string, CacheEntry<WorktreeInfo[]>>();
  private readonly flights = new Map<string, Promise<unknown>>();
  /** 在途 git 子进程：Run 结束预算用尽时按 cwd 终止，避免临时目录被占用（Windows EBUSY）。 */
  private readonly liveProcesses = new Set<{
    child: ReturnType<typeof spawnProcess>;
    cwd: string;
    closed: Promise<void>;
  }>();

  constructor(opts: GitConfig) {
    this.opts = opts;
  }

  get enabled(): boolean {
    return this.opts.enabled;
  }

  setConfig(opts: GitConfig): void {
    this.opts = opts;
  }

  /** cwd 切换后让该目录的 Snapshot 缓存失效（下一次观测重新读取）。 */
  invalidate(cwd?: string): void {
    if (cwd === undefined) {
      this.snapshots.clear();
      return;
    }
    this.snapshots.delete(path.resolve(cwd));
  }

  /** 终止某个 cwd 下仍在运行的 git 子进程（只读命令，随时可杀），并等它们真正退出。 */
  private async killInFlight(cwd: string): Promise<void> {
    const target = canonicalGitPath(cwd);
    const closing = [...this.liveProcesses]
      .filter((proc) => sameGitPath(proc.cwd, target))
      .map((proc) => {
        proc.child.kill('SIGKILL');
        return proc.closed;
      });
    if (closing.length === 0) return;
    // SIGKILL 发出后进程还要一点时间释放句柄；最多等 1s，避免卡住 Run 收尾。
    await withTimeout(
      Promise.all(closing).then(() => undefined),
      500,
    );
  }

  private exec(args: readonly string[], cwd: string, timeoutMs: number): Promise<GitExecResult> {
    return new Promise((resolve) => {
      let settled = false;
      let timedOut = false;
      let stdout = '';
      let stderr = '';
      const child = spawnProcess('git', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
      let resolveClosed!: () => void;
      const entry = {
        child,
        cwd,
        closed: new Promise<void>((resolve) => (resolveClosed = resolve)),
      };
      this.liveProcesses.add(entry);
      const finish = (code: number | null, spawnError?: Error): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.liveProcesses.delete(entry);
        resolveClosed();
        resolve({ stdout, stderr, code, timedOut, spawnError });
      };
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill('SIGKILL');
      }, timeoutMs);
      timer.unref?.();
      child.stdout?.setEncoding('utf8');
      child.stderr?.setEncoding('utf8');
      child.stdout?.on('data', (chunk: string) => (stdout += chunk));
      child.stderr?.on('data', (chunk: string) => (stderr += chunk));
      child.on('error', (error) => finish(null, error));
      child.on('close', (code) => finish(code));
    });
  }

  private singleFlight<T>(key: string, run: () => Promise<T>): Promise<T> {
    const existing = this.flights.get(key) as Promise<T> | undefined;
    if (existing) return existing;
    const flight = run().finally(() => {
      this.flights.delete(key);
    });
    this.flights.set(key, flight);
    return flight;
  }

  async observe(cwd: string, opts: { force?: boolean } = {}): Promise<ObserveOutcome> {
    if (!this.opts.enabled) return { snapshot: null, error: 'unavailable' };
    const key = path.resolve(cwd);
    const cached = this.snapshots.get(key);
    if (!opts.force && cached && Date.now() - cached.at < this.opts.snapshotTtlMs) {
      return cached.value;
    }
    return this.singleFlight(`snapshot:${key}`, async () => {
      const value = await this.readSnapshot(key);
      this.snapshots.set(key, { value, at: Date.now() });
      return value;
    });
  }

  async inventory(
    commonDir: string,
    cwd: string,
    opts: { force?: boolean } = {},
  ): Promise<WorktreeInfo[]> {
    if (!this.opts.enabled) return [];
    const key = path.resolve(commonDir);
    const cached = this.inventories.get(key);
    if (!opts.force && cached && Date.now() - cached.at < this.opts.inventoryTtlMs) {
      return cached.value;
    }
    return this.singleFlight(`inventory:${key}`, async () => {
      const result = await this.exec(
        ['worktree', 'list', '--porcelain'],
        cwd,
        this.opts.inventoryTimeoutMs,
      );
      if (result.timedOut || result.code !== 0 || result.spawnError) {
        getLogger().debug(
          `[lark-remote] git worktree list failed cwd=${cwd} timeout=${result.timedOut} code=${result.code}`,
        );
        return cached?.value ?? [];
      }
      const value = parseWorktreeList(result.stdout, cwd).map((worktree) => ({
        ...worktree,
        current: sameGitPath(worktree.path, cwd),
      }));
      this.inventories.set(key, { value, at: Date.now() });
      return value;
    });
  }

  /** `/status` 用：当前 Snapshot + 该仓库 Inventory（缓存未命中才扫）。 */
  async state(cwd: string): Promise<GitState> {
    if (!this.opts.enabled) return { snapshot: null, worktrees: [], error: 'unavailable' };
    const outcome = await this.observe(cwd);
    if (!outcome.snapshot) {
      return { snapshot: null, worktrees: [], error: outcome.error };
    }
    const worktrees = await this.inventory(outcome.snapshot.commonDir, cwd);
    return { snapshot: outcome.snapshot, worktrees, worktreesObservedAt: Date.now() };
  }

  /** Run 开始：立即返回 tracker，后台预热 Snapshot 与 Inventory 基线。 */
  beginRun(cwd: string): GitRunTracker {
    let resolvePrime!: () => void;
    const primePromise = new Promise<void>((resolve) => (resolvePrime = resolve));
    const tracker: GitRunTracker = { cwd, primePromise };
    void this.primeRun(tracker).finally(resolvePrime);
    return tracker;
  }

  private async primeRun(tracker: GitRunTracker): Promise<void> {
    try {
      const outcome = await this.observe(tracker.cwd);
      tracker.startSnapshot = outcome.snapshot ?? undefined;
      if (!outcome.snapshot) return;
      const worktrees = await this.inventory(outcome.snapshot.commonDir, tracker.cwd);
      tracker.startWorktrees = worktrees;
      tracker.baselinePaths = new Set(worktrees.map((w) => path.resolve(w.path)));
    } catch (err) {
      getLogger().debug('[lark-remote] git run prime failed:', err);
    }
  }

  /** Run 结束：刷新 Snapshot + Inventory，并对比起始基线得到新增/消失的 worktree。 */
  async endRun(tracker: GitRunTracker): Promise<GitRunEnd> {
    if (!this.opts.enabled) {
      return {
        state: { snapshot: null, worktrees: [], error: 'unavailable' },
        newWorktrees: [],
        currentWorktreeMissing: false,
      };
    }
    const collected = await withTimeout(
      (async () => {
        await tracker.primePromise;
        return this.collectRunEnd(tracker);
      })(),
      this.opts.runEndBudgetMs,
    );
    if (!collected) {
      // 预算用尽时主动终止本 cwd 的只读 git：Windows 上子进程 cwd 会锁住
      // 临时目录，Run 结束后测试/调用方删目录会 EBUSY。
      await this.killInFlight(tracker.cwd);
      return {
        state: {
          snapshot: tracker.startSnapshot ?? null,
          worktrees: tracker.startWorktrees ?? [],
          error: 'timeout',
        },
        newWorktrees: [],
        currentWorktreeMissing: false,
      };
    }
    return collected;
  }

  private async collectRunEnd(tracker: GitRunTracker): Promise<GitRunEnd> {
    this.snapshots.delete(path.resolve(tracker.cwd));
    const outcome = await this.observe(tracker.cwd, { force: true });
    const commonDir = outcome.snapshot?.commonDir ?? tracker.startSnapshot?.commonDir;
    const worktrees = commonDir
      ? await this.inventory(commonDir, tracker.cwd, { force: true })
      : [];
    const state: GitState = {
      snapshot: outcome.snapshot ?? tracker.startSnapshot ?? null,
      worktrees,
      worktreesObservedAt: Date.now(),
      error: outcome.error,
    };
    const newWorktrees =
      tracker.baselinePaths && worktrees.length > 0
        ? worktrees.filter(
            (w) =>
              !w.prunable &&
              !sameGitPath(w.path, tracker.cwd) &&
              !tracker.baselinePaths?.has(path.resolve(w.path)),
          )
        : [];
    const currentWorktreeMissing =
      !!tracker.startSnapshot && !outcome.snapshot && !fs.existsSync(tracker.cwd);
    return { state, newWorktrees, currentWorktreeMissing };
  }

  private async readSnapshot(cwd: string): Promise<ObserveOutcome> {
    const roots = await this.exec(
      [
        'rev-parse',
        '--show-toplevel',
        '--absolute-git-dir',
        '--path-format=absolute',
        '--git-common-dir',
      ],
      cwd,
      this.opts.statusTimeoutMs,
    );
    if (roots.timedOut) return { snapshot: null, error: 'timeout' };
    if (roots.spawnError?.message.includes('ENOENT')) {
      return { snapshot: null, error: 'unavailable' };
    }
    if (roots.code !== 0) return { snapshot: null, error: 'not-a-repo' };
    const parsedRoots = parseRevParse(roots.stdout);
    if (!parsedRoots) return { snapshot: null, error: 'unavailable' };

    const status = await this.exec(
      [
        '-c',
        'core.fsmonitor=false',
        '--no-optional-locks',
        'status',
        '--porcelain=v2',
        '--branch',
        '--untracked-files=normal',
      ],
      cwd,
      this.opts.statusTimeoutMs,
    );
    if (status.timedOut) return { snapshot: null, error: 'timeout' };
    if (status.code !== 0 || status.spawnError) {
      return { snapshot: null, error: 'unavailable' };
    }

    const parsed = parseStatusV2(status.stdout);
    const operation = await this.detectOperation(parsedRoots.gitDir);
    return {
      snapshot: {
        cwd,
        repoRoot: parsedRoots.repoRoot,
        gitDir: parsedRoots.gitDir,
        commonDir: parsedRoots.commonDir,
        linkedWorktree: !sameGitPath(parsedRoots.gitDir, parsedRoots.commonDir),
        worktreeName: path.basename(parsedRoots.repoRoot),
        branch: parsed.branch,
        changes: parsed.changes,
        operation,
        observedAt: Date.now(),
      },
    };
  }

  private async detectOperation(gitDir: string): Promise<GitSnapshot['operation']> {
    for (const [marker, operation] of OPERATION_MARKERS) {
      try {
        await fs.promises.access(path.join(gitDir, marker));
        return operation;
      } catch {
        // marker 不存在：继续检查下一个
      }
    }
    return undefined;
  }
}
