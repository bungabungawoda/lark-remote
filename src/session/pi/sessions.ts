import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  AgentSessionContentEvent,
  AgentSessionReader,
  AgentSessionUsage,
} from '../../session-contract.js';
import { samePath } from '../../platform/path.js';
import { getLogger } from '../../logger/index.js';
import { findJsonlLine } from '../common/jsonl.js';
import { extractContentBlocks, type ContentBlockMapping } from '../common/content-blocks.js';
import {
  SessionKernel,
  collectSessionFiles,
  type ParsedSessionLine,
  type SessionScanState,
} from '../common/session-kernel.js';

function defaultPiDir(): string {
  return path.join(os.homedir(), '.pi', 'agent');
}

/** pi keeps underscores: `/a_b` → `--a_b--`. */
function projectDirForCwd(cwd: string, sessionsDir: string): string {
  return path.join(sessionsDir, `--${cwd.replace(/^[/\\]/, '').replace(/[/\\:]/g, '-')}--`);
}

export const PI_MAPPING: ContentBlockMapping = {
  toolUseType: 'toolCall',
  toolResultType: 'toolResult',
  toolInputField: 'arguments',
  toolErrorField: 'isError',
};

function extractPiText(content: unknown): string | null {
  if (typeof content === 'string') return content.trim() || null;
  if (!Array.isArray(content)) return null;
  for (const part of content) {
    const p = part as { type?: string; text?: string } | null;
    if (p?.type === 'text' && typeof p.text === 'string' && p.text.trim()) return p.text.trim();
  }
  return null;
}

function compressSkillInjection(text: string): string {
  return text
    .replace(/<skill\s+name="([^"]+)"[^>]*>[\s\S]*?<\/skill>/g, (_m, name) => `skill:${name}`)
    .trim();
}

function summarizePiSession(filePath: string): string {
  const line = findJsonlLine(filePath, (l) => {
    try {
      const obj = JSON.parse(l) as {
        type?: string;
        message?: { role?: string; content?: unknown };
      };
      return (
        obj.type === 'message' &&
        obj.message?.role === 'user' &&
        !!extractPiText(obj.message.content)
      );
    } catch {
      return false;
    }
  });
  if (!line) return '(无摘要)';
  try {
    return (
      extractPiText((JSON.parse(line) as { message?: { content?: unknown } }).message?.content) ??
      '(无摘要)'
    );
  } catch {
    return '(无摘要)';
  }
}

function readCwdFromPiJsonl(filePath: string): string | undefined {
  const line = findJsonlLine(filePath, (l) => {
    try {
      const obj = JSON.parse(l) as { type?: string; cwd?: string };
      return obj.type === 'session' && typeof obj.cwd === 'string' && !!obj.cwd;
    } catch {
      return false;
    }
  });
  if (!line) return undefined;
  try {
    return (JSON.parse(line) as { cwd?: string }).cwd;
  } catch {
    return undefined;
  }
}

function mapPiTailLine(rawObj: Record<string, unknown>): AgentSessionContentEvent[] {
  const obj = rawObj as {
    type?: string;
    message?: {
      content?: unknown;
      role?: string;
      stopReason?: string;
      errorMessage?: string;
    };
    timestamp?: string;
  };
  if (obj.type !== 'message' || !obj.message) return [];
  const message = obj.message;
  if (message.stopReason === 'error' && message.errorMessage) {
    return [{ type: 'error', content: `❌ ${message.errorMessage}`, timestamp: obj.timestamp }];
  }
  const blocks = extractContentBlocks(message.content, PI_MAPPING) as Array<{
    type: string;
    content: string;
  }>;
  const events = blocks.map((block) => ({
    type: block.type,
    content: block.content,
    timestamp: obj.timestamp,
  }));
  if (events.length === 0 && message.role) {
    events.push({
      type: message.role,
      content: `(${message.role} event)`,
      timestamp: obj.timestamp,
    });
  }
  return events;
}

function parsePiLine(obj: Record<string, unknown>): ParsedSessionLine | null {
  const events = mapPiTailLine(obj);
  if (obj.type === 'compaction') return { compact: true };
  if (obj.type !== 'message') return null;
  const message = obj.message as
    | {
        role?: string;
        content?: unknown;
        usage?: {
          input?: number;
          output?: number;
          cacheRead?: number;
          cacheWrite?: number;
          totalTokens?: number;
        };
      }
    | undefined;
  if (message?.role === 'user') {
    const text = extractPiText(message.content);
    return {
      user: text === null ? true : { text: compressSkillInjection(text) },
      events,
    };
  }
  if (message?.role === 'assistant' && message.usage) {
    const u = message.usage;
    return {
      usage: {
        input: u.input ?? 0,
        output: u.output ?? 0,
        cacheRead: u.cacheRead ?? 0,
        cacheCreation: u.cacheWrite ?? 0,
        total: u.totalTokens ?? 0,
      },
      events,
    };
  }
  return { events };
}

function finalizePiUsage(usage: AgentSessionUsage, state: SessionScanState): AgentSessionUsage {
  return {
    ...usage,
    cacheReadTokens: state.turnTotals.cacheRead > 0 ? state.turnTotals.cacheRead : 0,
    cacheCreationTokens: state.turnTotals.cacheCreation > 0 ? state.turnTotals.cacheCreation : 0,
    totalTokens: state.turnDeclaredTotal > 0 ? state.turnDeclaredTotal : undefined,
  };
}

function findSessionFile(sessionId: string, cwd: string, sessionsDir: string): string | null {
  const dir = projectDirForCwd(cwd, sessionsDir);
  try {
    const match = fs
      .readdirSync(dir)
      .find((f) => f === `${sessionId}.jsonl` || f.endsWith(`_${sessionId}.jsonl`));
    return match ? path.join(dir, match) : null;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      getLogger().debug(
        `[pi-session-reader] cannot read ${dir}: ${(err as Error)?.message ?? String(err)}`,
      );
    }
    return null;
  }
}

export class PiSessionReader implements AgentSessionReader {
  /** 会话目录（public：测试可重定向到 fixture 目录）。 */
  sessionsDir: string;
  private readonly kernel: SessionKernel;

  constructor(opts: { piDir?: string } = {}) {
    this.sessionsDir = path.join(opts.piDir ?? defaultPiDir(), 'sessions');
    this.kernel = new SessionKernel({
      agent: 'pi',
      refs: (cwd) =>
        collectSessionFiles({
          agent: 'pi',
          dir: projectDirForCwd(cwd, this.sessionsDir),
          id: (file) => {
            const stem = path.basename(file, '.jsonl');
            return stem.includes('_') ? stem.slice(stem.lastIndexOf('_') + 1) : stem;
          },
          summary: summarizePiSession,
          belongs: (file) => {
            const fileCwd = readCwdFromPiJsonl(file);
            return fileCwd === undefined || samePath(fileCwd, cwd);
          },
        }),
      fileFor: (sessionId, cwd) => findSessionFile(sessionId, cwd, this.sessionsDir),
      belongs: (file, cwd) => {
        const fileCwd = readCwdFromPiJsonl(file);
        return fileCwd === undefined || samePath(fileCwd, cwd);
      },
      parse: parsePiLine,
      finalizeUsage: finalizePiUsage,
      title: (state) => state.lastUserText?.replace(/\s+/g, ' ').trim(),
      statError: (file, err) => {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
          getLogger().debug(
            `[pi-session-reader] stat ${file} failed: ${(err as Error)?.message ?? String(err)}`,
          );
        }
      },
    });
  }

  listSessions(
    cwd: string,
    opts?: { limit?: number; offset?: number },
  ): ReturnType<SessionKernel['listSessions']> {
    return this.kernel.listSessions(cwd, opts);
  }

  getNewestSession(cwd: string): ReturnType<SessionKernel['getNewestSession']> {
    return this.kernel.getNewestSession(cwd);
  }

  readSessionContent(
    sessionId: string,
    cwd: string,
    opts?: { maxEvents?: number },
  ): ReturnType<SessionKernel['readSessionContent']> {
    return this.kernel.readSessionContent(sessionId, cwd, opts);
  }

  isSessionActive(sessionId: string, cwd: string): boolean {
    return this.kernel.isSessionActive(sessionId, cwd);
  }
}
