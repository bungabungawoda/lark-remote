/**
 * 跑一个 CLI 子命令并收集 stdout —— agent 配置探测（codex `debug models`、 pi `--list-models`）的共用实现。 —
 * 必须经 platform/spawn（cross-spawn）而非裸 execFileSync：agent CLI 多为 npm 全局安装的 .cmd 垫片，win32 上
 * execFileSync 不做 PATHEXT 解析 —— 裸名会被解析到无扩展名的 sh 脚本（给 Git Bash/WSL 用的那份），Windows
 * 原生执行直接失败（bun 下…
 */
import { spawnProcess, spawnProcessSync } from './spawn.js';

/** 一次探测调用的边界：错误信息里的命令名、超时、输出上限。 */
interface TextCommandLimits {
  /** 错误信息里的命令名，例如 'codex' / 'pi'。 */
  label: string;
  timeoutMs: number;
  maxBuffer: number;
}

export interface CapturedCommandResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

interface CapturedCommandOptions {
  killSignal?: NodeJS.Signals;
  maxStderrBytes?: number;
}

/** stderr 进错误信息的截断长度：够定位原因，又不至于把日志冲爆。 */
const STDERR_TAIL = 200;

function exitError(limits: TextCommandLimits, code: number | string | null, stderr: string): Error {
  const tail = stderr.trim().slice(0, STDERR_TAIL);
  return new Error(`${limits.label} exited ${code}${tail ? `: ${tail}` : ''}`);
}

/**
 * 同步跑完一条命令，返回完整 stdout。
 *
 * @throws 命令起不来（spawn error）、非 0 退出、或超时；错误信息带 stderr 片段。
 */
export function runTextCommandSync(
  binary: string,
  args: readonly string[],
  limits: TextCommandLimits,
): string {
  const res = spawnProcessSync(binary, args, {
    encoding: 'utf-8',
    timeout: limits.timeoutMs,
    maxBuffer: limits.maxBuffer,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (res.error) throw res.error;
  if (res.status !== 0) throw exitError(limits, res.status, String(res.stderr ?? ''));
  return String(res.stdout ?? '');
}

/** 异步跑完一条命令，流式收集 stdout。 */
export async function runTextCommandAsync(
  binary: string,
  args: readonly string[],
  limits: TextCommandLimits,
): Promise<string> {
  const result = await runCapturedCommandAsync(binary, args, limits);
  if (result.status !== 0) throw exitError(limits, result.status, result.stderr);
  return result.stdout;
}

/** 异步收集 stdout/stderr；调用方自行决定非零退出码是否算失败。 */
export function runCapturedCommandAsync(
  binary: string,
  args: readonly string[],
  limits: TextCommandLimits,
  options: CapturedCommandOptions = {},
): Promise<CapturedCommandResult> {
  return new Promise((resolve, reject) => {
    const child = spawnProcess(binary, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const settle = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };
    const fail = (message: string): void => {
      settle(() => {
        child.kill(options.killSignal);
        reject(new Error(message));
      });
    };
    const timer = setTimeout(
      () => fail(`${limits.label} timed out after ${limits.timeoutMs}ms`),
      limits.timeoutMs,
    );
    child.stdout?.on('data', (chunk: string | Buffer) => {
      stdout += String(chunk);
      if (stdout.length > limits.maxBuffer) {
        fail(`${limits.label} stdout exceeded maxBuffer (${limits.maxBuffer} bytes)`);
      }
    });
    child.stderr?.on('data', (chunk: string | Buffer) => {
      stderr += String(chunk);
      if (options.maxStderrBytes !== undefined && stderr.length > options.maxStderrBytes) {
        fail(`${limits.label} stderr exceeded maxBuffer (${options.maxStderrBytes} bytes)`);
      }
    });
    child.on('error', (err: Error) => settle(() => reject(err)));
    child.on('close', (status: number | null) => {
      settle(() => resolve({ status, stdout, stderr }));
    });
  });
}
