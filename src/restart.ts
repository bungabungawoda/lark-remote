import { mergeProcessEnv, spawnProcess } from './platform/spawn.js';
import fs from 'node:fs';
import path from 'node:path';
import { getLogger } from './logger/index.js';
import { sleep } from './common/sleep.js';
import { isPidAlive } from './common/process.js';

/**
 * Self-restart without an external watchdog/cron: the only process that can reliably start the successor is
 * the dying lar…
 */

/** Env var telling a replacement child which parent pid to wait for before acquiring the instance lock. */
export const RESTART_WAIT_PID_ENV = 'LARK_REMOTE_RESTART_WAIT_PID';
const WAIT_TIMEOUT_MS = 20_000;
const POLL_MS = 100;

/**
 * Spawn a detached lark-remote process (shared by /restart replacement and /clone new-instance) whose early
 * output — befo… — - cwd is explicit: the successor must not inherit the parent's launch cwd.
 */
export function spawnDetachedBridge(
  args: string[],
  logFilePath: string,
  opts?: { env?: NodeJS.ProcessEnv; cwd?: string },
): number | null {
  fs.mkdirSync(path.dirname(logFilePath), { recursive: true });
  const out = fs.openSync(logFilePath, 'a');
  try {
    const child = spawnProcess(process.execPath, args, {
      cwd: opts?.cwd,
      env: opts?.env ?? process.env,
      detached: true,
      windowsHide: true,
      stdio: ['ignore', out, out],
    });
    child.on('error', (err: Error) => {
      // 同步 pid 检查只能看到 undefined；真因（ENOENT/EACCES/EMFILE）只在
      // 这个异步事件里，必须落日志，否则 /restart 只剩一句 "no pid"。
      getLogger().warn(`[restart] detached spawn failed: ${err.message}`);
    });
    if (child.pid === undefined) return null;
    child.unref();
    return child.pid;
  } finally {
    fs.closeSync(out);
  }
}

/**
 * Spawn a detached replacement lark-remote with the same executable and argv (including --config-dir) and
 * return its pid.
 */
export function spawnReplacementBridge(logsDir: string, cwd: string): number {
  const pid = spawnDetachedBridge(process.argv.slice(1), path.join(logsDir, 'restart-child.log'), {
    cwd,
    // env 注入统一走 mergeProcessEnv：Windows env 键大小写不敏感，
    // 覆盖注入必须先按不区分大小写删旧键，避免双键
    env: mergeProcessEnv(process.env, { [RESTART_WAIT_PID_ENV]: String(process.pid) }),
  });
  if (pid === null) {
    throw new Error(`spawn replacement lark-remote failed: no pid (cwd=${cwd})`);
  }
  return pid;
}

/**
 * On startup, if this process was spawned as a restart replacement, wait for the previous lark-remote process
 * to exit (an…
 */
export async function waitForPreviousInstance(): Promise<void> {
  const raw = process.env[RESTART_WAIT_PID_ENV];
  delete process.env[RESTART_WAIT_PID_ENV];
  if (!raw) return;
  const pid = Number(raw);
  if (!Number.isInteger(pid) || pid <= 0) return;
  const deadline = Date.now() + WAIT_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (!isPidAlive(pid)) {
      getLogger().info(`[restart] previous instance pid=${pid} exited, continuing startup`);
      return;
    }
    await sleep(POLL_MS);
  }
  getLogger().warn(
    `[restart] previous instance pid=${pid} still alive after ${WAIT_TIMEOUT_MS}ms, proceeding anyway`,
  );
}
