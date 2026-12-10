/**
 * spawn 统一收口。 — 全部子进程拉起必须走本模块，禁止直接 child_process.spawn：- cross-spawn 在 posix 是
 * child_process.spawn 直通（零行为差异）；win32 上做 PATHEXT 解析，.cmd/.bat 经 cmd.exe
 * 以正确的引号转义执行——取代 v1 的手写垫片解析层；- mergeProcessEnv：W…
 */
import crossSpawn from 'cross-spawn';
import type { ChildProcess, SpawnOptions, SpawnSyncOptions } from 'node:child_process';
import type { SpawnSyncReturns } from 'child_process';
import { resolveUsableCwd } from './cwd.js';
import { currentPlatform, isWin32 } from './select.js';

/** 调用方未显式指定 cwd 时注入可解析的 cwd（失效回退 home）。 */
function withDefaultCwd<T extends { cwd?: string | URL }>(options: T): T {
  if (options.cwd !== undefined) return options;
  return { ...options, cwd: resolveUsableCwd() };
}

/** cross-spawn 包装：posix 直通，win32 PATHEXT + 垫片 cmd.exe 受控执行。 */
export function spawnProcess(
  command: string,
  args: readonly string[] = [],
  options: SpawnOptions = {},
): ChildProcess {
  return crossSpawn(command, [...args], withDefaultCwd({ windowsHide: true, ...options }));
}

/** cross-spawn 同步版（一次性命令探测/目录查询用）。默认注入同 {@link spawnProcess}。 */
export function spawnProcessSync(
  command: string,
  args: readonly string[] = [],
  options: SpawnSyncOptions = {},
): SpawnSyncReturns<string | Buffer> {
  return crossSpawn.sync(command, [...args], withDefaultCwd({ windowsHide: true, ...options }));
}

/**
 * env 覆盖合并：先按不区分大小写删除 base 中的同名旧键，再设新值。 — 注意 posix 上并非普通 spread：base
 * 中大小写不同名的键（如 `Path`）也会被删除，而非与 `PATH` 并存——可接受（posix 语义键为全大写
 * `PATH`，大小写变体本身就不是语义键），但语义与 spread 不同，勿混淆。
 */
export function mergeProcessEnv(
  base: NodeJS.ProcessEnv = process.env,
  overrides: NodeJS.ProcessEnv = {},
): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...base };
  for (const [key, value] of Object.entries(overrides)) {
    for (const existing of Object.keys(out)) {
      if (existing.toLowerCase() === key.toLowerCase()) {
        delete out[existing];
      }
    }
    if (value !== undefined) out[key] = value;
  }
  return out;
}

const COMMAND_NOT_FOUND_PATTERN =
  /is not recognized as an internal or external command|operable program or batch file/i;

/**
 * 是否需要为子进程建独立进程组（`spawn` 的 `detached: true`）。 — posix：Terminator 的组杀用负
 * PID（`kill(-pgid)`），子进程必须是组长，否则 kill 抛 ESRCH 被吞，停止/清理链路全失效。
 */
export function useDetachedProcessGroup(platform: NodeJS.Platform = currentPlatform): boolean {
  return !isWin32(platform);
}

/** win32 command-not-found 行嗅探：命中即视为「命令缺失」失败而非普通非零退出。 */
export function isWindowsCommandNotFoundLine(
  line: string,
  platform: NodeJS.Platform = currentPlatform,
): boolean {
  return platform === 'win32' && COMMAND_NOT_FOUND_PATTERN.test(line);
}
