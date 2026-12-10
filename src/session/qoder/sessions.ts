/**
 * Qoder 会话读取内核：jsonl 与 Claude Code
 * 同构（parentUuid/uuid/type:user|assistant/message/sessionId/cwd/version + Qoder 私有行类型 wor…
 */

import path from 'node:path';
import {
  listClaudeSessions,
  readSessionContent,
  isClaudeSessionActive,
} from '../claude/sessions.js';
import { resolveQoderConfigDir } from '../../config/qoder-config.js';
import type { AgentSession, AgentSessionReader, SessionContent } from '../../session-contract.js';
import { paginate } from '../common/pagination.js';

interface QoderReaderOptions {
  /** Qoder 配置根目录；缺省自动探测（~/.qoder-cn → ~/.qoder）。 */
  configDir?: string;
}

/** projectsDir = `<configDir>/projects`；未显式给 configDir 时自动探测。 */
function qoderProjectsDir(configDir?: string): string {
  return path.join(resolveQoderConfigDir(configDir), 'projects');
}

function listQoderSessions(
  cwd: string,
  opts: { limit?: number; configDir?: string } = {},
): AgentSession[] {
  try {
    // 不传 limit = 返回全集不切片；total 由 reader 用全集长度计算。
    return listClaudeSessions(cwd, { projectsDir: qoderProjectsDir(opts.configDir) });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    // claude 内核的错误文案重打 qoder 标签（保留 cause 供日志链路）。
    throw new Error(`qoder session list 读取失败: ${msg}`, { cause: err });
  }
}

function readQoderSessionContent(
  sessionId: string,
  cwd: string,
  opts: { maxEvents?: number; configDir?: string } = {},
): ReturnType<typeof readSessionContent> {
  return readSessionContent(sessionId, cwd, {
    projectsDir: qoderProjectsDir(opts.configDir),
    maxEvents: opts.maxEvents,
  });
}

function isQoderSessionActive(
  sessionId: string,
  cwd: string,
  opts: { configDir?: string } = {},
): boolean {
  return isClaudeSessionActive(sessionId, cwd, {
    projectsDir: qoderProjectsDir(opts.configDir),
  });
}

/**
 * Adapter that exposes Qoder's session-reading functions through the unified `AgentSessionReader` interface.
 */
export class QoderSessionReader implements AgentSessionReader {
  private readonly configDir?: string;

  constructor(opts: QoderReaderOptions = {}) {
    this.configDir = opts.configDir;
  }

  listSessions(
    cwd: string,
    opts?: { limit?: number; offset?: number },
  ): { sessions: AgentSession[]; total: number } {
    // 先拿全集（不传 limit → 不切片），total 用全集长度，再按 [offset, offset+limit) 切片。
    const all = listQoderSessions(cwd, { configDir: this.configDir });
    const { items, total } = paginate(all, opts ?? {});
    return { sessions: items, total };
  }

  getNewestSession(cwd: string): AgentSession | null {
    const sessions = listQoderSessions(cwd, { limit: 1, configDir: this.configDir });
    return sessions[0] ?? null;
  }

  readSessionContent(
    sessionId: string,
    cwd: string,
    opts?: { maxEvents?: number },
  ): SessionContent {
    return readQoderSessionContent(sessionId, cwd, { ...opts, configDir: this.configDir });
  }

  isSessionActive(sessionId: string, cwd: string): boolean {
    return isQoderSessionActive(sessionId, cwd, { configDir: this.configDir });
  }
}
