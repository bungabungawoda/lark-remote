/**
 * OpencodeLogErrorMonitor: watches opencode's own log file for LLM stream errors of the active ACP session and
 * reports th…
 */

import fs from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { getLogger } from '../../../logger/index.js';

interface OpencodeLogErrorMonitorOptions {
  /** Path to opencode's own log file (default: resolveOpencodeLogPath()). */
  logPath: string;
  /** Tail poll interval in milliseconds. Defaults to 2000. */
  pollIntervalMs?: number;
}

/** Error text we fail fast on: quota/limit conditions opencode backs off on. */
const LIMIT_ERROR_RE =
  /usage limit|quota|rate limit|rate_limit|too many requests|insufficient balance|free usage/i;

const STREAM_ERROR_RE = /message="stream error"/;
/** 同一条 IO 故障的日志节流窗口。 */
const IO_ERROR_LOG_INTERVAL_MS = 60_000;
const MAIN_TURN_RE = /small=false/;
const ERROR_MESSAGE_RE = /error\.error="((?:[^"\\]|\\.)*)"/;

/**
 * Resolve opencode's log file path from the XDG data dir (`$XDG_DATA_HOME/opencode/log/opencode.log`, default
 * `~/.local/s…
 */
export function resolveOpencodeLogPath(): string {
  const dataHome = process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share');
  return join(dataHome, 'opencode', 'log', 'opencode.log');
}

export class OpencodeLogErrorMonitor {
  private readonly logPath: string;
  private readonly pollIntervalMs: number;
  private offset = 0;
  private pendingTail = '';
  private timer: ReturnType<typeof setInterval> | null = null;
  private sessionId: string | null = null;
  private onError: ((message: string) => void) | null = null;
  /**
   * IO 故障留痕的节流状态：poll 每 2s 一次，同一条 EACCES 不得刷满日志，
   * 但也不能像以前那样完全静默（监视器自己坏了没人知道）。
   */
  private lastIoError = '';
  private lastIoErrorAt = 0;

  constructor(opts: OpencodeLogErrorMonitorOptions) {
    this.logPath = opts.logPath;
    this.pollIntervalMs = opts.pollIntervalMs ?? 2000;
  }

  /**
   * Start monitoring the given session. Replaces any previous monitor state;
   * the log offset is snapshotted now, so pre-existing entries never fire.
   */
  start(sessionId: string, onError: (message: string) => void): void {
    this.stop();
    this.sessionId = sessionId;
    this.onError = onError;
    this.offset = this.currentSize();
    this.pendingTail = '';
    this.timer = setInterval(() => this.poll(), this.pollIntervalMs);
    this.timer.unref?.();
  }

  /** Stop monitoring and clear all state. Safe to call multiple times. */
  stop(): void {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.sessionId = null;
    this.onError = null;
    this.pendingTail = '';
  }

  private currentSize(): number {
    try {
      return fs.statSync(this.logPath).size;
    } catch (err) {
      this.noteIoError(err);
      return 0;
    }
  }

  /** 监视器自身读不到日志时留痕（同一条最多每分钟一次）。 */
  private noteIoError(err: unknown): void {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
    const message = (err as Error)?.message ?? String(err);
    const now = Date.now();
    if (message === this.lastIoError && now - this.lastIoErrorAt < IO_ERROR_LOG_INTERVAL_MS) {
      return;
    }
    this.lastIoError = message;
    this.lastIoErrorAt = now;
    getLogger().warn(
      `[opencode-error-monitor] cannot read ${this.logPath}: ${message}; ` +
        'limit errors will fall back to the idle watchdog',
    );
  }

  private poll(): void {
    if (this.sessionId === null || this.onError === null) return;

    const size = this.currentSize();
    if (size < this.offset) {
      // Log rotated/truncated: restart from the top of the current file.
      this.offset = 0;
      this.pendingTail = '';
    }
    if (size > this.offset) {
      let chunk: string;
      try {
        const fd = fs.openSync(this.logPath, 'r');
        try {
          const buf = Buffer.alloc(size - this.offset);
          fs.readSync(fd, buf, 0, buf.length, this.offset);
          chunk = buf.toString('utf8');
        } finally {
          fs.closeSync(fd);
        }
      } catch (err) {
        this.noteIoError(err);
        return;
      }
      this.lastIoError = '';
      this.offset = size;
      this.pendingTail += chunk;
    }

    // Scan complete lines (and any trailing line without newline).
    for (const line of this.pendingTail.split('\n')) {
      const message = this.matchLimitError(line);
      if (message === null) continue;
      const onError = this.onError;
      this.stop();
      onError(message);
      return;
    }

    // Keep only the last partial line (everything before the last '\n' was
    // fully scanned above and did not match).
    const lastNewline = this.pendingTail.lastIndexOf('\n');
    if (lastNewline >= 0) {
      this.pendingTail = this.pendingTail.slice(lastNewline + 1);
    }
  }

  /** Match a main-turn stream error line for the monitored session with a
   *  limit/quota reason; returns the extracted error text or null. */
  private matchLimitError(line: string): string | null {
    if (this.sessionId === null) return null;
    if (!line.includes(this.sessionId)) return null;
    if (!STREAM_ERROR_RE.test(line)) return null;
    if (!MAIN_TURN_RE.test(line)) return null;
    const message = ERROR_MESSAGE_RE.exec(line)?.[1];
    if (!message || !LIMIT_ERROR_RE.test(message)) return null;
    return message;
  }
}
