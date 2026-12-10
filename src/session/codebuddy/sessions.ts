/** CodeBuddy JSONL sessions: `~/.codebuddy/projects/<encoded-cwd>/<id>.jsonl`. */
import path from 'node:path';
import fs from 'node:fs';
import { fileContainsCwd, findJsonlLine } from '../common/jsonl.js';
import { isStale } from '../common/constants.js';
import type {
  AgentSession,
  AgentSessionContentEvent,
  AgentSessionUsage,
  SessionContent,
} from '../../session-contract.js';
import { resolveCodebuddyConfigDir } from '../../config/codebuddy-config.js';
import {
  SessionKernel,
  collectSessionFiles,
  type ParsedSessionLine,
} from '../common/session-kernel.js';
import {
  readCodebuddyLogUsage,
  type CodebuddyLogUsage,
  type CodebuddyUsageSample,
} from './usage-log.js';

export function codebuddyProjectsDir(configDir?: string): string {
  return path.join(resolveCodebuddyConfigDir(configDir), 'projects');
}

export function encodeCodebuddyProjectDirName(cwd: string): string {
  const isWinPath = /^[A-Za-z]:[\\/]/.test(cwd) || cwd.includes('\\');
  return cwd
    .replace(/^[/\\]+/, '')
    .replace(isWinPath ? /[/\\:]/g : /\//g, '-')
    .replace(/\./g, '-');
}

function projectDirForCwd(cwd: string, configDir?: string): string {
  return path.join(codebuddyProjectsDir(configDir), encodeCodebuddyProjectDirName(cwd));
}

function textFromContent(content: unknown[]): string | undefined {
  for (const wantType of ['input_text', 'output_text']) {
    for (const part of content) {
      const p = part as { type?: unknown; text?: unknown };
      if (p?.type === wantType && typeof p.text === 'string' && p.text) return p.text;
    }
  }
  return undefined;
}

function textFromRow(row: Record<string, unknown>): string | undefined {
  if (typeof row.summary === 'string' && row.summary) return row.summary;
  if (typeof row.text === 'string' && row.text) return row.text;
  return Array.isArray(row.content) ? textFromContent(row.content) : undefined;
}

function isUserMessageRow(row: Record<string, unknown>): boolean {
  return row.type === 'message' && row.role === 'user';
}

export function findSummaryText(filePath: string): string | undefined {
  const line = findJsonlLine(filePath, (l) => {
    try {
      return (JSON.parse(l) as { type?: unknown }).type === 'summary';
    } catch {
      return false;
    }
  });
  if (!line) return undefined;
  try {
    return textFromRow(JSON.parse(line) as Record<string, unknown>);
  } catch {
    return undefined;
  }
}

export function findFirstUserText(filePath: string): string {
  const line = findJsonlLine(filePath, (l) => {
    try {
      const row = JSON.parse(l) as Record<string, unknown>;
      return isUserMessageRow(row) && textFromRow(row) !== undefined;
    } catch {
      return false;
    }
  });
  if (!line) return '';
  try {
    return textFromRow(JSON.parse(line) as Record<string, unknown>) ?? '';
  } catch {
    return '';
  }
}

function extractSummaryLine(filePath: string): string {
  return findSummaryText(filePath) ?? findFirstUserText(filePath);
}

function pickNumber(row: Record<string, unknown>, keys: string[]): number {
  for (const key of keys) {
    const value = row[key];
    if (typeof value === 'number' && Number.isFinite(value)) return value;
  }
  return 0;
}

function cachedTokensFromDetails(rec: Record<string, unknown>): number {
  for (const key of ['inputTokensDetails', 'input_tokens_details']) {
    if (!Array.isArray(rec[key])) continue;
    let sum = 0;
    for (const item of rec[key]) {
      const cached = (item as { cached_tokens?: unknown } | null)?.cached_tokens;
      if (typeof cached === 'number' && Number.isFinite(cached)) sum += cached;
    }
    if (sum > 0) return sum;
  }
  return 0;
}

function normalizeUsage(raw: unknown): CodebuddyUsageSample | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const rec = raw as Record<string, unknown>;
  const cached = cachedTokensFromDetails(rec);
  const inputRaw = pickNumber(rec, ['input_tokens', 'inputTokens', 'input']);
  const cacheRead =
    cached > 0
      ? cached
      : pickNumber(rec, [
          'cache_read_input_tokens',
          'cache_read_tokens',
          'cacheReadTokens',
          'cacheRead',
        ]);
  const sample: CodebuddyUsageSample = {
    input: cached > 0 ? Math.max(0, inputRaw - cached) : inputRaw,
    output: pickNumber(rec, ['output_tokens', 'outputTokens', 'output']),
    cacheRead,
    cacheCreation: pickNumber(rec, [
      'cache_creation_input_tokens',
      'cache_creation_tokens',
      'cacheCreationTokens',
      'cacheCreation',
    ]),
  };
  return sample.input + sample.output + sample.cacheRead + sample.cacheCreation > 0
    ? sample
    : undefined;
}

function usageOfRow(row: Record<string, unknown>): CodebuddyUsageSample | undefined {
  const direct = normalizeUsage(row.usage);
  if (direct) return direct;
  const providerData = row.providerData;
  return providerData && typeof providerData === 'object'
    ? normalizeUsage((providerData as Record<string, unknown>).usage)
    : undefined;
}

function isRealUserRow(row: Record<string, unknown>): boolean {
  if (!isUserMessageRow(row)) return false;
  const providerData = row.providerData;
  if (providerData && typeof providerData === 'object') {
    const pd = providerData as Record<string, unknown>;
    if (pd.skipRun === true || pd.isMeta === true || pd.agent === 'compact') return false;
  }
  return (
    Array.isArray(row.content) &&
    row.content.some((part) => (part as { type?: unknown } | null)?.type === 'input_text')
  );
}

function parseRow(row: Record<string, unknown>): ParsedSessionLine | null {
  if (row.type === 'ai-title') {
    return typeof row.aiTitle === 'string' && row.aiTitle ? { aiTitle: row.aiTitle } : null;
  }
  if (row.type !== 'message') return null;

  const text = textFromRow(row);
  const timestamp =
    typeof row.timestamp === 'number' ? new Date(row.timestamp).toISOString() : undefined;
  const events: AgentSessionContentEvent[] = text
    ? [{ type: 'text', content: text, timestamp }]
    : [];
  const usage = row.role === 'assistant' ? usageOfRow(row) : undefined;
  const usageLine = usage
    ? {
        usage: {
          ...usage,
          total: usage.input + usage.output + usage.cacheRead + usage.cacheCreation,
        },
      }
    : {};

  if (isRealUserRow(row)) {
    return {
      ...usageLine,
      user: text ? { text } : true,
      tail: true,
      titleText: text,
      firstText: text,
      events,
    };
  }
  return {
    ...usageLine,
    ...(isUserMessageRow(row) && text ? { firstText: text } : {}),
    events,
  };
}

function sampleParts(sample: CodebuddyUsageSample): number {
  return sample.input + sample.output + sample.cacheRead + sample.cacheCreation;
}

function usageFromSamples(
  turn: CodebuddyUsageSample,
  cum: CodebuddyUsageSample,
  latest: CodebuddyUsageSample | undefined,
): AgentSessionUsage | undefined {
  const cumTotal = sampleParts(cum);
  if (cumTotal === 0) return undefined;
  return {
    inputTokens: turn.input,
    outputTokens: turn.output,
    contextLength: latest ? sampleParts(latest) : 0,
    cacheReadTokens: turn.cacheRead > 0 ? turn.cacheRead : undefined,
    cacheCreationTokens: turn.cacheCreation > 0 ? turn.cacheCreation : undefined,
    totalTokens: sampleParts(turn),
    cumulativeTotalTokens: cumTotal,
    cumulativeInputTokens: cum.input,
    cumulativeOutputTokens: cum.output,
    cumulativeCacheReadTokens: cum.cacheRead,
    cumulativeCacheCreationTokens: cum.cacheCreation,
  };
}

function usageFromLog(log: CodebuddyLogUsage): AgentSessionUsage | undefined {
  return usageFromSamples(log.turn, log.cum, log.latest);
}

function logPath(sessionId: string, cwd: string, configDir?: string): string {
  return path.join(projectDirForCwd(cwd, configDir), `${path.basename(sessionId)}.jsonl`);
}

function createKernel(configDir?: string): SessionKernel {
  return new SessionKernel({
    agent: 'codebuddy',
    cacheTtlMs: 10_000,
    refs: (cwd) =>
      collectSessionFiles({
        agent: 'codebuddy',
        dir: projectDirForCwd(cwd, configDir),
        id: (file) => path.basename(file, '.jsonl'),
        summary: extractSummaryLine,
        belongs: (file) => fileContainsCwd(file, cwd),
      }),
    fileFor: (sessionId, cwd) => {
      const file = logPath(sessionId, cwd, configDir);
      return fs.existsSync(file) ? file : null;
    },
    belongs: (file, cwd) => fileContainsCwd(file, cwd),
    parse: parseRow,
    finalizeContent: (content, { sessionId, cwd }) => {
      const log = readCodebuddyLogUsage(sessionId, cwd, { configDir });
      return log ? { ...content, usage: usageFromLog(log) } : content;
    },
  });
}

const kernels = new Map<string, SessionKernel>();

function kernelFor(configDir?: string): SessionKernel {
  const key = resolveCodebuddyConfigDir(configDir);
  let kernel = kernels.get(key);
  if (!kernel) {
    kernel = createKernel(configDir);
    kernels.set(key, kernel);
  }
  return kernel;
}

export function listCodebuddySessions(
  cwd: string,
  opts: { limit?: number; configDir?: string } = {},
): AgentSession[] {
  const all = kernelFor(opts.configDir).listSessions(cwd).sessions;
  return opts.limit === undefined ? all : all.slice(0, opts.limit);
}

export function getNewestCodebuddySession(
  cwd: string,
  opts: { configDir?: string } = {},
): AgentSession | undefined {
  return listCodebuddySessions(cwd, { limit: 1, configDir: opts.configDir })[0];
}

export function readCodebuddySessionContent(
  sessionId: string,
  cwd: string,
  opts: { maxEvents?: number; configDir?: string } = {},
): SessionContent {
  return kernelFor(opts.configDir).readSessionContent(sessionId, cwd, {
    maxEvents: opts.maxEvents,
  });
}

export function isCodebuddySessionActive(
  sessionId: string,
  cwd: string,
  opts: { configDir?: string; now?: number } = {},
): boolean {
  if (opts.now !== undefined) {
    const file = logPath(sessionId, cwd, opts.configDir);
    if (!fs.existsSync(file) || !fileContainsCwd(file, cwd)) return false;
    try {
      return !isStale(fs.statSync(file).mtimeMs, opts.now);
    } catch {
      return false;
    }
  }
  return kernelFor(opts.configDir).isSessionActive(sessionId, cwd);
}

export type { CodebuddyUsageSample } from './usage-log.js';
