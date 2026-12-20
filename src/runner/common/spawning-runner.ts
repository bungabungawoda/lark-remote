import type { ChildProcess } from 'node:child_process';
import {
  spawnProcess,
  isWindowsCommandNotFoundLine,
  useDetachedProcessGroup,
  mergeProcessEnv,
} from '../../platform/spawn.js';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { StringDecoder } from 'node:string_decoder';
import type { Readable } from 'node:stream';
import { bestEffortUnlink } from '../../common/fs.js';
import { getLogger } from '../../logger/index.js';
import { binaryName, verifyPidIdentityVerdictSync } from '../../platform/identity.js';
import { createTerminator, type Terminator } from '../../platform/terminator.js';
import { agentStopperRegistry, type AgentStopper } from '../../platform/agent-stopper.js';
import { SpawnHeartbeat } from './spawn-heartbeat.js';
import { createJSONLStream } from './jsonl-stream.js';
import { awaitSpawnError } from './await-spawn-error.js';
import { DEFAULT_STOP_GRACE_MS } from '../../config/index.js';
import type { SpawnOptions } from '../types.js';

/** Magic-number constants (Clean Code G25 Replace Magic Numbers with Named Constants). */
/** Max bytes of stderr retained for the result-event error message. */
const STDERR_TAIL_BYTES = 4000;
/** Error thrown by `spawnChild` when the child process fails to spawn. */
class SpawnChildError extends Error {}
/** 进程级退出监听单例分发。 */
/**
 * Exit-cleanup contract: anything that spawns a child process group and wants process-level cleanup (agent
 * runners via Sp…
 */
interface ExitCleanupHandler {
  cleanupOnExit(): void;
}

const registeredRunners = new Set<ExitCleanupHandler>();
let exitListenersInstalled = false;

function cleanupRegisteredRunners(): void {
  for (const runner of registeredRunners) {
    runner.cleanupOnExit();
  }
}

function installExitListenersOnce(): void {
  if (exitListenersInstalled) return;
  exitListenersInstalled = true;
  process.on('exit', cleanupRegisteredRunners);
  process.on('SIGINT', () => {
    cleanupRegisteredRunners();
    process.exit(130);
  });
  process.on('SIGTERM', () => {
    cleanupRegisteredRunners();
    process.exit(143);
  });
}

/** Register a process-exit cleanup handler (installs listeners at most once). */
export function registerExitCleanup(handler: ExitCleanupHandler): void {
  installExitListenersOnce();
  registeredRunners.add(handler);
}

/** 子进程存活性判定（SpawningRunner 与 BashProcessRunner 的 `isRunning` 共用）。 */
export function isChildProcessRunning(proc: ChildProcess | null): boolean {
  return proc !== null && proc.exitCode === null && proc.signalCode === null;
}

/** FNV-1a 32 位哈希（hex，平台无关确定性）：pid 文件后缀的消歧段。 */
function fnv1aHex(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/**
 * pid 文件名的 workspace 后缀：`-<消毒 cwd>-<cwd hash>`。 — 导出给测试/anchor 复用：任何「手工构造 runner
 * 会写出的 pid 文件路径」的代码都必须走这里，自己拼一份就是自造半迁移。
 */
export function pidFileSuffix(cwd: string): string {
  const sanitized = cwd.replace(/[^a-zA-Z0-9]/g, '_').slice(0, 96);
  return `-${sanitized}-${fnv1aHex(cwd)}`;
}

/** Remove a handler so it can be GC'd (agent slots / finished bash runs). */
export function unregisterExitCleanup(handler: ExitCleanupHandler): void {
  registeredRunners.delete(handler);
}

/**
 * Abstract base class encapsulating the spawn lifecycle shared by agent runners: spawn lead-in (pid-undefined
 * check, pid…
 */
export abstract class SpawningRunner {
  protected currentProcess: ChildProcess | null = null;
  protected readonly pidFilePath: string;
  protected readonly terminator: Terminator;
  protected readonly spawnHeartbeat: SpawnHeartbeat;
  protected binary: string;
  protected stopGraceMs: number;
  /** Accumulated stderr tail for the current run (filled by spawnChild). */
  protected spawnStderr = '';
  /**
   * Log prefix used in all operational log lines emitted by this runner (spawn, pid file, non-zero exit,
   * stderr, killOrphan…
   */
  protected readonly logTag: string;
  /** Whether the current run was interrupted by user-initiated stop(). */
  protected stoppedByUser: boolean = false;
  /**
   * win32 command-not-found 嗅探嫌疑标记：stderr 命中特征行时置位，但**不**立即杀进程——agent
   * 正常输出可能引用该错误文本（调试 Windows 报错场景），见行即杀会误杀 run。
   */
  protected commandNotFoundSeen = false;
  /**
   * 本 runner 的 agent key（'claude'/…）：win32 上既是 Terminator 查协议停止通道的键，也是这里登记通道的键。
   */
  protected readonly agent?: string;
  /** 已登记的协议停止通道（agent+pid 键）；null = 未登记。 */
  private stopperRegistration: { pid: number; stopper: AgentStopper } | null = null;

  constructor(opts: {
    pidDir?: string;
    cwd: string;
    stopGraceMs?: number;
    spawnHeartbeatMs?: number;
    /** Filename prefix for the pid file. */
    pidFilePrefix?: string;
    /** Log prefix for operational log lines and the SpawnHeartbeat label. */
    logTag?: string;
    /** 当前 run 所属 agent（'claude'/'kimi'/…）：win32 上按这个 key 查协议停止通道。 */
    agent?: string;
    /** 终止器注入（测试用）；默认按平台建 POSIX/win32 实现 */
    terminator?: Terminator;
    /** 仅注入本 agent 进程树的环境覆盖。 */
    env?: NodeJS.ProcessEnv;
  }) {
    // Subclasses set this.binary after super()
    this.binary = '';
    this.stopGraceMs = opts.stopGraceMs ?? DEFAULT_STOP_GRACE_MS;
    this.logTag = opts.logTag ?? 'spawning-runner';
    this.agent = opts.agent;
    this.spawnEnv = opts.env;
    const pidDir = opts.pidDir ?? path.join(os.homedir(), '.lark-remote');
    const pidFilePrefix = opts.pidFilePrefix ?? 'spawning';
    this.pidFilePath = path.join(pidDir, `${pidFilePrefix}${pidFileSuffix(opts.cwd)}.pid`);
    this.terminator =
      opts.terminator ?? createTerminator({ graceMs: this.stopGraceMs, agent: opts.agent });
    this.spawnHeartbeat = new SpawnHeartbeat(opts.spawnHeartbeatMs ?? 30_000, this.logTag);
  }

  private readonly spawnEnv?: NodeJS.ProcessEnv;

  get isRunning(): boolean {
    return isChildProcessRunning(this.currentProcess);
  }

  // --- Hooks (subclasses override as needed) ---

  /** stdio config for spawn. */
  protected getStdio(): ('ignore' | 'pipe')[] {
    return ['ignore', 'pipe', 'pipe'];
  }

  /** Create an async iterator over the child's stdout. */
  protected createStreamReader(stdout: Readable): AsyncGenerator<unknown> {
    return createJSONLStream(stdout, {
      onParseError: (line) => {
        getLogger().warn(`[jsonl-stream] failed to parse JSONL: ${line.slice(0, 100)}`);
      },
      pauseThreshold: 100,
      resumeThreshold: 50,
    }) as AsyncGenerator<unknown>;
  }

  /**
   * Spawn the agent binary with the subclass's argv and run the shared spawn lead-in: pid-undefined check,
   * pid-file write,…
   */
  protected async spawnChild(opts: SpawnOptions): Promise<ChildProcess> {
    const proc = spawnProcess(this.binary, this.buildArgv(opts), {
      cwd: opts.cwd,
      stdio: this.getStdio(),
      env: mergeProcessEnv(process.env, this.spawnEnv),
      // posix 建新进程组以便负 PID 组杀（壳包装/子进程一并终止）；win32 不
      // detached —— `.cmd` 垫片在 DETACHED_PROCESS 下丢 stdio（见
      // useDetachedProcessGroup），树杀由 taskkill /T 负责。
      detached: useDetachedProcessGroup(),
      windowsHide: true,
    });
    this.currentProcess = proc;

    getLogger().info(
      `[${this.logTag}] spawn pid=${proc.pid ?? '(none)'} binary=${this.binary} ` +
        `cwd=${opts.cwd} sessionId=${opts.sessionId ?? '(none)'}`,
    );

    if (proc.pid === undefined) {
      const spawnErr = await awaitSpawnError(proc);
      if (spawnErr) {
        getLogger().error(
          `[${this.logTag}] spawn failed: ${spawnErr.message} binary=${this.binary} cwd=${opts.cwd}`,
        );
      } else {
        getLogger().error(`[${this.logTag}] spawn failed: timeout waiting for error event`);
      }
      this.currentProcess = null;
      this.spawnHeartbeat.clear();
      // surface the real spawn error cause instead of a fixed "binary
      // not found" message. ENOENT (binary missing) keeps the friendly hint,
      // but EMFILE/EACCES/ENOMEM/bad-cwd failures must name the actual reason
      // so the user is not misdiagnosed into reinstalling the binary.
      const baseMsg = `${this.binary} 命令不可用（未找到或不可执行），请检查是否已安装或在 PATH 中`;
      const msg = spawnErr ? `${baseMsg}：${spawnErr.message}` : baseMsg;
      throw new SpawnChildError(msg);
    }

    const pidDir = path.dirname(this.pidFilePath);
    fs.mkdirSync(pidDir, { recursive: true });
    fs.writeFileSync(this.pidFilePath, String(proc.pid), 'utf-8');
    getLogger().info(`[${this.logTag}] wrote pid file ${this.pidFilePath}=${proc.pid}`);
    this.spawnHeartbeat.start({ pid: proc.pid, binary: this.binary, cwd: opts.cwd });

    proc.stdout?.once('data', () => {
      this.spawnHeartbeat.notifyStdout();
    });

    // 协议停止通道登记：子进程起来后立刻登记，win32 上
    // Terminator 停这个 pid 时才能取到通道；进程退出/被停后注销。
    this.registerStopper(proc);

    this.spawnStderr = '';
    const stderrDecoder = new StringDecoder('utf8');
    const appendStderr = (encoded: string): void => {
      const text = encoded.trim();
      if (text) {
        this.spawnStderr = (this.spawnStderr + '\n' + text).trim().slice(-STDERR_TAIL_BYTES);
        // win32 command-not-found 嗅探：经 cmd 垫片启动失败不是 spawn 的
        // ENOENT，而是 stderr 的 "is not recognized..." 行。命中只记嫌疑标记
        // （双条件之一），不立即杀——定性由子类收尾的「标记 + 非零退出」
        // 双条件完成；子进程真挂起由既有 grace/超时看门狗兜底。
        if (isWindowsCommandNotFoundLine(text)) {
          this.commandNotFoundSeen = true;
          getLogger().error(`[${this.logTag}] command not found suspected (win32 shim): ${text}`);
        }
        // most agent CLIs emit progress/warnings/deprecation notices on
        // stderr, not real errors. Logging each chunk at error level drowns out
        // genuine errors. Downgrade to warn — the accumulated stderr is already
        // surfaced at error level in the non-zero-exit result path.
        getLogger().warn(`[${this.logTag} stderr] ${text}`);
      }
    };
    proc.stderr?.on('data', (chunk: Buffer) => {
      appendStderr(stderrDecoder.write(chunk));
    });
    proc.stderr?.once('end', () => {
      appendStderr(stderrDecoder.end());
    });

    return proc;
  }

  /**
   * 登记本进程的协议停止通道：win32 上没有可拦截的跨进程 SIGTERM，「优雅停止」只能经 agent
   * 自有通道请求对方自行退出。
   */
  protected registerStopper(proc: ChildProcess): void {
    const pid = proc.pid;
    if (this.agent === undefined || pid === undefined || !proc.stdin) return;
    const stopper: AgentStopper = (target) => {
      target.stdin?.end();
    };
    // 上一次 spawn 的登记先撤掉：进程换代后旧 pid 的条目会一直挂在注册表里
    // （pid 被系统复用时可能指向无关进程）。
    this.unregisterStopper();
    agentStopperRegistry.register(this.agent, pid, stopper);
    this.stopperRegistration = { pid, stopper };
  }

  /** 注销本 runner 登记的通道（幂等；未登记时无操作）。 */
  protected unregisterStopper(): void {
    const reg = this.stopperRegistration;
    if (!reg || this.agent === undefined) return;
    this.stopperRegistration = null;
    agentStopperRegistry.unregister(this.agent, reg.pid, reg.stopper);
  }

  /** Stop the current process if one is running. */
  async stop(opts?: { immediate?: boolean }): Promise<void> {
    const proc = this.currentProcess;
    if (!proc || proc.exitCode !== null || proc.signalCode !== null) {
      this.spawnHeartbeat.clear();
      this.currentProcess = null;
      this.unregisterStopper();
      return;
    }
    this.stoppedByUser = true;
    // `immediate: opts?.immediate === true`：Terminator 契约要求显式 boolean，
    // 旧 ProcessStopper 的 `immediate?: boolean` 会静默接受 undefined。
    await this.terminator.stop(proc, { immediate: opts?.immediate === true });
    // 注销必须在 stop() 之后：Terminator 就是在上面那次调用里查表取通道的
    // （immediate 路径不查表，但一并注销同样正确——进程已进入终止流程）。
    this.unregisterStopper();

    this.currentProcess = null;
    bestEffortUnlink(this.pidFilePath);
    getLogger().debug(`[${this.logTag}] cleaned pid file ${this.pidFilePath}`);
  }

  /**
   * 杀掉上一次崩溃留下的孤儿 agent 进程。 — posix 上的成本是一次 execFileSync ps；**win32 上同步路径恒返回
   * `unknown`**（CIM 必须经 PowerShell 收 stdout，没有同步形态）→ 落到 fail-closed 分支「不杀 +
   * 清文件」，语义正确而不是能力缺失。
   */
  killOrphan(): void {
    if (!fs.existsSync(this.pidFilePath)) return;
    try {
      const pidStr = fs.readFileSync(this.pidFilePath, 'utf-8').trim();
      const pid = Number(pidStr);
      if (isNaN(pid) || pid <= 0) {
        bestEffortUnlink(this.pidFilePath);
        return;
      }

      const expectedBinary = binaryName(this.binary);
      // matchMode 'agent-invocation'（不是默认的 'executable'）：agent CLI 普遍是
      // `#!/usr/bin/env node` 脚本，ps 看到的是 `node <安装路径>/…/cli.js`，名字只在
      // 路径段里（pi → @earendil-works/pi-coding-agent/…）。用默认档会恒判 mismatch
      // → 这些 agent 的孤儿永远回收不掉。
      const verdict = verifyPidIdentityVerdictSync(pid, {
        expectedBinary,
        matchMode: 'agent-invocation',
      });
      if (verdict !== 'match') {
        getLogger().warn(
          `[${this.logTag}] killOrphan: pid ${pid} not confirmed as ${expectedBinary} ` +
            `(${verdict}), skipping kill`,
        );
        bestEffortUnlink(this.pidFilePath);
        return;
      }

      // 身份匹配：杀整个进程组（detached:true 下 agent 是组长），与
      // Terminator 的 kill(-pid) 语义对齐，子进程不会孤儿化。
      getLogger().info(`[${this.logTag}] killing orphan process group ${-pid}`);
      try {
        process.kill(-pid, 'SIGTERM');
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code === 'ESRCH') {
          getLogger().debug(`[${this.logTag}] orphan process group ${-pid} already exited`);
        } else {
          getLogger().warn(
            `[${this.logTag}] killOrphan failed to signal process group ${-pid}: ${
              (err as Error)?.message ?? String(err)
            }`,
          );
        }
      }
      bestEffortUnlink(this.pidFilePath);
    } catch (err) {
      getLogger().warn(
        `[${this.logTag}] killOrphan failed for ${this.pidFilePath}: ${
          (err as Error)?.message ?? String(err)
        }`,
      );
    }
  }

  /** Register this runner with the process-level exit dispatcher (singleton). */
  registerExitHandlers(): void {
    registerExitCleanup(this);
  }

  /** Remove this runner from the process-level exit dispatcher. */
  unregisterExitHandlers(): void {
    unregisterExitCleanup(this);
  }

  /** Current number of runners registered with the process-level exit dispatcher. */
  static getRegisteredExitHandlerCount(): number {
    return registeredRunners.size;
  }

  /** Shared process-exit cleanup: SIGTERM the still-running child process and remove the pid file. */
  cleanupOnExit(): void {
    if (this.currentProcess && this.currentProcess.exitCode === null) {
      try {
        // 只杀组长会让组内子进程（工具调用起的后台进程）reparent 成孤儿。
        // Terminator.cleanupOnExit 在两种平台上都是「fire-and-forget 强杀整个
        // 进程组/进程树」（posix kill(-pgid, SIGKILL) / win32 taskkill /T /F），
        // 退出路径上无法等待，也不需要优雅段。
        this.terminator.cleanupOnExit(this.currentProcess);
      } catch (err) {
        getLogger().warn(
          `[${this.logTag}] exit cleanup failed pid=${this.currentProcess.pid}:`,
          err,
        );
      }
    }
    this.unregisterStopper();
    bestEffortUnlink(this.pidFilePath);
  }

  protected abstract buildArgv(opts: SpawnOptions): string[];
}
