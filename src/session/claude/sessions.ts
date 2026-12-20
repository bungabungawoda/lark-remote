import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileContainsCwd, readLastJsonlLine } from '../common/jsonl.js';
import { isStale } from '../common/constants.js';
import { encodeProjectDirName } from '../../platform/path.js';
import { extractContentBlocks } from '../common/content-blocks.js';
import { getLogger } from '../../logger/index.js';
import { logNonEnoentDebug } from '../session-store.js';
import {
  UsageAccumulator,
  contextWindowOccupancy,
  cumulativeUsageFields,
} from '../common/usage-accumulator.js';
import type {
  AgentSession,
  AgentSessionContentEvent,
  AgentSessionUsage,
  SessionContent,
} from '../../session-contract.js';
import {
  SessionIndex,
  extractText,
  isTaskNotificationText,
  titleFromRow,
  CLAUDE_MAPPING,
} from './session-index.js';
import {
  SessionKernel,
  type ParsedSessionLine,
  type SessionScanState,
} from '../common/session-kernel.js';

function defaultProjectsDir(): string {
  return path.join(os.homedir(), '.claude', 'projects');
}

function projectDirForCwd(cwd: string, projectsDir: string): string {
  return path.join(projectsDir, encodeProjectDirName(cwd));
}

function findSessionFileInProjects(
  sessionId: string,
  projectsDir: string,
  cwd?: string,
): string | undefined {
  let entries: string[];
  try {
    entries = fs.readdirSync(projectsDir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      getLogger().debug(
        `[claude-session-reader] cannot read projects dir ${projectsDir}: ${
          (err as Error)?.message ?? String(err)
        }`,
      );
    }
    return undefined;
  }
  const name = `${sessionId}.jsonl`;
  const candidates = entries
    .sort()
    .map((entry) => path.join(projectsDir, entry, name))
    .filter((candidate) => fs.existsSync(candidate));
  if (candidates.length <= 1) return candidates[0];
  return (
    (cwd ? candidates.find((candidate) => fileContainsCwd(candidate, cwd)) : undefined) ??
    candidates[0]
  );
}

const sessionIndexByProjectsDir = new Map<string, SessionIndex>();

function ensureSessionIndex(projectsDir: string): SessionIndex {
  let index = sessionIndexByProjectsDir.get(projectsDir);
  if (!index) {
    index = new SessionIndex(projectsDir);
    sessionIndexByProjectsDir.set(projectsDir, index);
  }
  return index;
}

function isRealUserPrompt(obj: Record<string, unknown>): boolean {
  if (obj.type !== 'user' || obj.isCompactSummary === true || obj.isMeta === true) return false;
  if (obj.isSidechain === true) return false;
  const msg = obj.message as Record<string, unknown> | undefined;
  if (msg?.role !== 'user' || msg.content === undefined) return false;
  if (
    Array.isArray(msg.content) &&
    msg.content.some(
      (block) => (block as Record<string, unknown> | undefined)?.type === 'tool_result',
    )
  ) {
    return false;
  }
  const text = extractText(msg.content);
  return !(text && isTaskNotificationText(text));
}

function displayTitleText(obj: Record<string, unknown>): string | undefined {
  if (obj.type !== 'user' || obj.isCompactSummary || obj.isMeta) return undefined;
  const msg = obj.message as Record<string, unknown> | undefined;
  if (msg?.role !== 'user' || !msg.content) return undefined;
  if (
    Array.isArray(msg.content) &&
    msg.content.length > 0 &&
    (msg.content[0] as Record<string, unknown>)?.type === 'tool_result'
  ) {
    return undefined;
  }
  const text = extractText(msg.content);
  return text && !isTaskNotificationText(text) ? text : undefined;
}

function parseClaudeLine(obj: Record<string, unknown>): ParsedSessionLine | null {
  const events = mapClaudeTailLine(obj);
  const msg = obj.message as
    | {
        id?: string;
        role?: string;
        content?: unknown;
        usage?: {
          input_tokens?: number;
          output_tokens?: number;
          cache_read_input_tokens?: number;
          cache_creation_input_tokens?: number;
        };
      }
    | undefined;
  const aiTitle = titleFromRow(obj);

  if (obj.type === 'system' && obj.subtype === 'compact_boundary') {
    const postTokens = (obj.compactMetadata as { postTokens?: number } | undefined)?.postTokens;
    return { compact: { postTokens: postTokens ?? 0 }, aiTitle, events };
  }

  if (obj.type === 'assistant' && msg?.usage && typeof msg.id === 'string') {
    return {
      usage: {
        input: msg.usage.input_tokens ?? 0,
        output: msg.usage.output_tokens ?? 0,
        cacheRead: msg.usage.cache_read_input_tokens ?? 0,
        cacheCreation: msg.usage.cache_creation_input_tokens ?? 0,
      },
      aiTitle,
      events,
    };
  }

  if (obj.type === 'user' && msg?.role === 'user') {
    const real = isRealUserPrompt(obj);
    const titleText = displayTitleText(obj);
    const recap =
      obj.isCompactSummary === true && msg.content
        ? (extractText(msg.content) ?? undefined)
        : undefined;
    return {
      tail: true,
      ...(real ? { user: titleText ? { text: titleText } : true } : {}),
      ...(titleText ? { titleText } : {}),
      aiTitle,
      recap,
      events,
    };
  }

  if (aiTitle === undefined) return events.length > 0 ? { events } : null;
  return { aiTitle, events };
}

function mapClaudeTailLine(obj: Record<string, unknown>): AgentSessionContentEvent[] {
  const message = obj.message as { content?: unknown; role?: string } | undefined;
  const blocks = extractContentBlocks(message?.content, CLAUDE_MAPPING);
  const role = message?.role ?? (obj.type as string | undefined) ?? 'unknown';
  const timestamp = obj.timestamp as string | undefined;
  const events: AgentSessionContentEvent[] = blocks.map((block) => ({
    type: block.type,
    content: block.content,
    timestamp,
  }));
  if (events.length === 0 && message?.role) {
    events.push({ type: role, content: `(${role} event)`, timestamp });
  }
  return events;
}

function finalizeClaudeUsage(usage: AgentSessionUsage, state: SessionScanState): AgentSessionUsage {
  const parts =
    state.turnTotals.input +
    state.turnTotals.output +
    state.turnTotals.cacheRead +
    state.turnTotals.cacheCreation;
  return {
    ...usage,
    contextLength: Math.max(state.lastCompactPostTokens, usage.contextLength),
    compactCount: state.compactCount,
    cacheReadTokens: state.turnTotals.cacheRead > 0 ? state.turnTotals.cacheRead : undefined,
    cacheCreationTokens:
      state.turnTotals.cacheCreation > 0 ? state.turnTotals.cacheCreation : undefined,
    totalTokens: parts,
  };
}

const CLAUDE_TERMINAL_TYPES = new Set(['result', 'last-prompt', 'mode', 'permission-mode']);

function hasRecentFileActivity(filePath: string, mtimeMs: number): boolean {
  if (isStale(mtimeMs)) return false;
  const lastLine = readLastJsonlLine(filePath);
  if (!lastLine) return false;
  try {
    const obj = JSON.parse(lastLine) as { type?: string };
    return !(typeof obj.type === 'string' && CLAUDE_TERMINAL_TYPES.has(obj.type));
  } catch {
    return true;
  }
}

function logStatFailure(filePath: string, err: unknown): void {
  logNonEnoentDebug(err, (m) => `[claude-session-reader] stat ${filePath} failed: ${m}`);
}

function createClaudeKernel(projectsDir: string): SessionKernel {
  return new SessionKernel({
    agent: 'claude',
    refs: (cwd) => {
      const index = ensureSessionIndex(projectsDir);
      index.refresh();
      const sessions = index.listByCwd(cwd).map((entry) => ({
        sessionId: entry.sessionId,
        summary: entry.summary,
        ...(entry.title ? { title: entry.title } : {}),
        mtime: entry.mtimeMs,
        file: entry.path,
      }));
      if (sessions.length === 0 && index.lastScanError !== undefined) {
        const err = index.lastScanError;
        const msg = err instanceof Error ? err.message : String(err);
        throw new Error(`claude session list 读取失败: ${msg}`, { cause: err });
      }
      return sessions;
    },
    fileFor: (sessionId, cwd) => {
      const index = ensureSessionIndex(projectsDir);
      if (index.isBuilt) {
        index.refresh();
        const entry = index.findBySessionIdAndCwd(sessionId, cwd);
        if (entry) return entry.path;
      }
      const direct = path.join(projectDirForCwd(cwd, projectsDir), `${sessionId}.jsonl`);
      return fs.existsSync(direct)
        ? direct
        : (findSessionFileInProjects(sessionId, projectsDir, cwd) ?? null);
    },
    belongs: (file, cwd) => fileContainsCwd(file, cwd),
    parse: parseClaudeLine,
    usageKey: (obj) => {
      const msg = obj.message as { id?: unknown } | undefined;
      return typeof msg?.id === 'string' ? msg.id : undefined;
    },
    mergeUsage: (prev, next) => ({
      input: Math.max(prev.input, next.input),
      output: Math.max(prev.output, next.output),
      cacheRead: Math.max(prev.cacheRead, next.cacheRead),
      cacheCreation: Math.max(prev.cacheCreation, next.cacheCreation),
    }),
    finalizeUsage: finalizeClaudeUsage,
    active: (file, mtimeMs) => hasRecentFileActivity(file, mtimeMs),
    statError: logStatFailure,
  });
}

const kernels = new Map<string, SessionKernel>();

function kernelFor(projectsDir: string): SessionKernel {
  let kernel = kernels.get(projectsDir);
  if (!kernel) {
    kernel = createClaudeKernel(projectsDir);
    kernels.set(projectsDir, kernel);
  }
  return kernel;
}

export function getClaudeSessionKernel(projectsDir?: string): SessionKernel {
  return kernelFor(projectsDir ?? defaultProjectsDir());
}

export function listClaudeSessions(
  cwd: string,
  opts: { limit?: number; projectsDir?: string } = {},
): AgentSession[] {
  const all = getClaudeSessionKernel(opts.projectsDir).listSessions(cwd, {
    limit: Number.MAX_SAFE_INTEGER,
  }).sessions;
  return opts.limit === undefined ? all : all.slice(0, opts.limit);
}

export function getNewestSession(
  cwd: string,
  opts: { projectsDir?: string } = {},
): AgentSession | undefined {
  return listClaudeSessions(cwd, { ...opts, limit: 1 })[0];
}

export function isClaudeSessionActive(
  sessionId: string,
  cwd: string,
  opts: { projectsDir?: string } = {},
): boolean {
  return getClaudeSessionKernel(opts.projectsDir).isSessionActive(sessionId, cwd);
}

export function readSessionContent(
  sessionId: string,
  cwd: string,
  opts: { projectsDir?: string; maxEvents?: number } = {},
): SessionContent {
  return getClaudeSessionKernel(opts.projectsDir).readSessionContent(sessionId, cwd, {
    maxEvents: opts.maxEvents,
  });
}

/** Per-message usage record (exported for the merge/assembly unit tests). */
interface ClaudePerMessageUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheCreation: number;
  turn: number;
}

interface ClaudeRawUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
}

export function maxUsageRecord(
  prev: ClaudePerMessageUsage | undefined,
  usage: ClaudeRawUsage,
  turnSeq: number,
): ClaudePerMessageUsage {
  return {
    input: Math.max(prev?.input ?? 0, usage.input_tokens ?? 0),
    output: Math.max(prev?.output ?? 0, usage.output_tokens ?? 0),
    cacheRead: Math.max(prev?.cacheRead ?? 0, usage.cache_read_input_tokens ?? 0),
    cacheCreation: Math.max(prev?.cacheCreation ?? 0, usage.cache_creation_input_tokens ?? 0),
    turn: prev?.turn ?? turnSeq,
  };
}

export function buildClaudeUsage(
  records: Iterable<ClaudePerMessageUsage>,
  opts: { turnSeq: number; lastPostTokens: number; compactCount: number },
): AgentSessionUsage {
  const acc = new UsageAccumulator();
  const turn = { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 };
  for (const record of records) {
    acc.add(record);
    if (opts.turnSeq > 0 && record.turn === opts.turnSeq) {
      turn.input += record.input;
      turn.output += record.output;
      turn.cacheRead += record.cacheRead;
      turn.cacheCreation += record.cacheCreation;
    }
  }
  const totals = acc.totals;
  const last = acc.last;
  if (opts.turnSeq === 0 && last) {
    turn.input = last.input;
    turn.output = last.output;
    turn.cacheRead = last.cacheRead;
    turn.cacheCreation = last.cacheCreation;
  }
  const lastWindow = last ? contextWindowOccupancy(last) : 0;
  const contextLength =
    opts.lastPostTokens === 0 || lastWindow > opts.lastPostTokens
      ? lastWindow
      : opts.lastPostTokens;
  return {
    inputTokens: turn.input,
    outputTokens: turn.output,
    contextLength,
    compactCount: opts.compactCount,
    cacheReadTokens: turn.cacheRead > 0 ? turn.cacheRead : undefined,
    cacheCreationTokens: turn.cacheCreation > 0 ? turn.cacheCreation : undefined,
    totalTokens: turn.input + turn.output + turn.cacheRead + turn.cacheCreation,
    ...cumulativeUsageFields(totals),
  };
}
