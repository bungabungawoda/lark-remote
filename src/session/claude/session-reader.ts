import type { AgentSession, AgentSessionReader, SessionContent } from '../../session-contract.js';
import { paginate } from '../common/pagination.js';
import {
  listClaudeSessions,
  getNewestSession,
  readSessionContent,
  isClaudeSessionActive,
} from '../../session/claude/sessions.js';

/**
 * Adapter that exposes Claude Code's session-reading functions through the unified `AgentSessionReader`
 * interface.
 */
export class ClaudeSessionReader implements AgentSessionReader {
  private readonly projectsDir?: string;

  constructor(opts: { projectsDir?: string } = {}) {
    this.projectsDir = opts.projectsDir;
  }

  listSessions(
    cwd: string,
    opts?: { limit?: number; offset?: number },
  ): { sessions: AgentSession[]; total: number } {
    // 先拿全集（不传 limit → listClaudeSessions 不切片），total 用全集长度，
    // 再由 reader 按 [offset, offset+limit) 切片。
    const all = listClaudeSessions(cwd, this.readerOpts());
    const { items, total } = paginate(all, opts ?? {});
    return { sessions: items, total };
  }

  getNewestSession(cwd: string): AgentSession | null {
    const session = getNewestSession(cwd, this.readerOpts());
    return session ?? null;
  }

  readSessionContent(
    sessionId: string,
    cwd: string,
    opts?: { maxEvents?: number },
  ): SessionContent {
    return readSessionContent(sessionId, cwd, { ...this.readerOpts(), ...opts });
  }

  isSessionActive(sessionId: string, cwd: string): boolean {
    return isClaudeSessionActive(sessionId, cwd, this.readerOpts());
  }

  private readerOpts(): { projectsDir?: string } {
    return this.projectsDir ? { projectsDir: this.projectsDir } : {};
  }
}
