/**
 * 阻止系统休眠（sleep-blocker）——lark-remote 的典型场景是「人不在电脑前，飞书远程连本机」，系统一旦休眠
 * WebSocket 即断，lark-remote 失效。 — - win32：Windows 没有自带命令行工具能持有 execution state（powercfg
 * 是改全局电源计划；bun:ffi 在 Windows ARM64 被禁且 bin 入口会回退 node），因此 spawn 一个长寿 powershell.exe
 * 子进程 P/Invoke 调一次 `SetThreadExecutionState(E…
 */
import type { ChildProcess } from 'node:child_process';
import { spawnProcess } from './spawn.js';
import { getLogger } from '../logger/index.js';

interface SleepBlocker {
  /** 防御性停止 helper（正常路径 helper 随 lark-remote 死亡自行退出）。 */
  stop(): void;
}

interface SleepBlockerOptions {
  platform: NodeJS.Platform;
  pid: number;
  /** 测试注入点：默认走 platform/spawn.ts 的 cross-spawn 收口。 */
  spawnFn?: typeof spawnProcess;
}

/**
 * ES_CONTINUOUS (0x80000000) | ES_SYSTEM_REQUIRED (0x00000001)。 — **必须按无符号 32 位取值**：`0x80000001` =
 * 2147483649 超出 Int32 正数上界（2147483647），而 PowerShell 的数字字面量按 Int32 解析 ——
 * 十六进制写法一旦进了脚本就会被解析成 **-2147483647**，传给 P/Invoke 声明的 `uint` 形参时抛 `MethodArgume…
 */
const ES_FLAGS_UINT32 = (0x80000000 | 0x00000001) >>> 0;

/** 插入 PowerShell 脚本的 ES flags 字面量，**十进制**（`2147483649`）。 */
const WIN32_ES_FLAGS_LITERAL = String(ES_FLAGS_UINT32);

/**
 * PowerShell 托管脚本：声明 P/Invoke → 设置持续唤醒 → 轮询父 pid 直至父进程消失。 — 否则「进程活着但 execution
 * state 没设置上」属于静默态，日志里查不出来。
 */
export function win32SleepBlockerScript(parentPid: number): string {
  return [
    `$ErrorActionPreference = 'Stop'`,
    `Add-Type -TypeDefinition 'using System.Runtime.InteropServices; public static class SleepBlocker { [DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint esFlags); }'`,
    `[SleepBlocker]::SetThreadExecutionState(${WIN32_ES_FLAGS_LITERAL}) | Out-Null`,
    `while (Get-Process -Id ${parentPid} -ErrorAction SilentlyContinue) { Start-Sleep -Seconds 30 }`,
  ].join('; ');
}

export function startSleepBlocker(opts: SleepBlockerOptions): SleepBlocker | null {
  const { platform, pid } = opts;
  const spawnFn = opts.spawnFn ?? spawnProcess;
  const logger = getLogger();

  let command: string;
  let args: string[];
  if (platform === 'darwin') {
    command = 'caffeinate';
    args = ['-i', '-w', String(pid)];
  } else if (platform === 'win32') {
    command = 'powershell.exe';
    args = ['-NoProfile', '-NonInteractive', '-Command', win32SleepBlockerScript(pid)];
  } else {
    return null;
  }

  let proc: ChildProcess;
  try {
    proc = spawnFn(command, args, { stdio: 'ignore' });
  } catch (err) {
    logger.warn(`[sleep-blocker] failed to spawn ${command}:`, err);
    return null;
  }

  // spawn 二进制缺失早检 + error 事件兜底（同 runner 层纪律）
  if (proc.pid === undefined) {
    logger.warn(`[sleep-blocker] ${command} unavailable (spawn failed), sleep prevention off`);
    return null;
  }
  proc.on('error', (err) => {
    logger.warn(`[sleep-blocker] ${command} error:`, err);
  });
  // helper 意外死亡 = 防休眠静默失效（win32 上 Add-Type 动态编译被企业策略/
  // 杀软拦掉、P/Invoke 调用抛错——脚本首句已用 $ErrorActionPreference='Stop' 把
  // 非终止错误升级为终止错误，确保这类失败能落到这条分支；darwin 上 caffeinate
  // 早退）。桥此时还活着，是唯一能留痕的时机——否则日志里只剩启动那句 "active"，
  // 误以为防休眠在生效。
  let stopping = false;
  proc.on('exit', (code, signal) => {
    if (stopping) return;
    logger.warn(
      `[sleep-blocker] ${command} exited unexpectedly (code=${code}, signal=${signal}), sleep prevention off`,
    );
  });
  // helper 不得阻止 lark-remote 自身退出；父进程死后 helper 走各自的自清理机制退出
  proc.unref();

  logger.info(`[sleep-blocker] active via ${command} pid=${proc.pid}`);
  return {
    stop(): void {
      stopping = true;
      try {
        proc.kill();
      } catch {
        // helper 已死或不可杀——正常路径下它会自行退出，忽略
      }
    },
  };
}
