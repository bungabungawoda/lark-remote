/** opencode session reader backed by `session list` / `session export` CLI. */
import { spawnProcessSync } from '../../platform/spawn.js';
import fs from 'node:fs';
import { bestEffortClose, bestEffortUnlink } from '../../common/fs.js';
import os from 'node:os';
import path from 'node:path';
import { truncateUtf8, TOOL_RESULT_MAX_BYTES } from '../../common/truncate.js';
import { isStale } from '../common/constants.js';
import { throwSessionListError } from '../common/throw-session-list-error.js';
import { safeRealpath, samePath } from '../../platform/path.js';
import { paginate, capEvents } from '../common/pagination.js';
import { newestOf, sortByRecencyDesc } from '../common/recency.js';
import { TtlCache } from '../../common/ttl-cache.js';
import { getLogger } from '../../logger/index.js';
import type {
  AgentSession,
  AgentSessionContentEvent,
  AgentSessionReader,
  AgentSessionUsage,
  SessionContent,
} from '../../session-contract.js';

interface OpencodeSessionReaderOptions {
  binary?: string;
  cacheTtlMs?: number;
  captureExport?: (sessionId: string) => string;
}

interface OpencodeSessionListEntry {
  id: string;
  title: string;
  updated: number;
  created: number;
  projectId: string;
  directory: string;
}

export interface OpencodeExportMessage {
  info: {
    role: 'user' | 'assistant';
    time?: { created: number };
    id: string;
    sessionID: string;
  };
  parts: Array<{
    type: string;
    text?: string;
    tool?: string;
    callID?: string;
    state?: {
      status: string;
      input?: Record<string, unknown>;
      output?: string;
      error?: string;
    };
    reason?: string;
    tokens?: {
      total: number;
      input: number;
      output: number;
      reasoning: number;
      cache?: { read: number; write: number };
    };
  }>;
}

interface OpencodeExportData {
  info: {
    id: string;
    title?: string;
    directory?: string;
    location?: { directory?: string };
    agent?: string;
    model?: { id: string; providerID: string };
    tokens?: {
      input: number;
      output: number;
      reasoning: number;
      cache?: { read: number; write: number };
    };
    time: { created: number; updated: number };
  };
  messages: OpencodeExportMessage[];
}

export interface OpencodeV2Message {
  id?: string;
  type: string;
  time?: { created?: number; completed?: number };
  text?: string;
  content?: Array<OpencodeV2ContentPart>;
  tokens?: {
    input: number;
    output: number;
    reasoning: number;
    cache?: { read: number; write: number };
  };
  error?: { type?: string; message?: string };
  command?: string;
  output?: string;
  callID?: string;
  summary?: string;
}

interface OpencodeV2ContentPart {
  type: string;
  text?: string;
  id?: string;
  name?: string;
  state?: {
    status?: string;
    input?: unknown;
    content?: Array<{ type?: string; text?: string; content?: { type?: string; text?: string } }>;
    error?: { type?: string; message?: string } | string;
    result?: unknown;
  };
}

interface OpencodeV2ExportData {
  info: {
    title?: string;
    location?: { directory?: string };
    directory?: string;
  };
  messages: OpencodeV2Message[];
}

const MAX_SESSION_LIST_COUNT = 10_000;

function isV2Export(data: OpencodeExportData | OpencodeV2ExportData): data is OpencodeV2ExportData {
  if (data.info && 'location' in data.info) return true;
  const messages = (data as { messages?: unknown }).messages;
  return (
    Array.isArray(messages) &&
    messages.some(
      (m) =>
        m !== null &&
        typeof m === 'object' &&
        typeof (m as { type?: unknown }).type === 'string' &&
        !('info' in (m as object)),
    )
  );
}

function exportDirectory(data: OpencodeExportData | OpencodeV2ExportData): string | undefined {
  const info = data.info as OpencodeExportData['info'] | OpencodeV2ExportData['info'] | undefined;
  return info?.directory ?? info?.location?.directory;
}

function parseToolInput(value: unknown): unknown {
  if (typeof value !== 'string') return value ?? {};
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return value;
  }
}

function v2ToolOutput(state: OpencodeV2ContentPart['state']): string | undefined {
  if (!state) return undefined;
  const texts: string[] = [];
  for (const item of Array.isArray(state.content) ? state.content : []) {
    if (typeof item?.text === 'string') texts.push(item.text);
    else if (item?.content?.type === 'text' && typeof item.content.text === 'string') {
      texts.push(item.content.text);
    }
  }
  if (texts.length > 0) return texts.join('\n');
  if (typeof state.error === 'string') return state.error;
  if (state.error && typeof state.error.message === 'string') return state.error.message;
  return typeof state.result === 'string' ? state.result : undefined;
}

interface OpencodeUsageFlow {
  input: number;
  output: number;
  cacheRead: number;
  cacheCreation: number;
  total: number;
}

interface OpencodeUsageSample extends OpencodeUsageFlow {}

function emptyFlow(): OpencodeUsageFlow {
  return { input: 0, output: 0, cacheRead: 0, cacheCreation: 0, total: 0 };
}

function usageSample(msg: OpencodeV2Message | undefined): OpencodeUsageSample | undefined {
  if (msg?.type !== 'assistant' || !msg.tokens) return undefined;
  const input = msg.tokens.input ?? 0;
  const output = msg.tokens.output ?? 0;
  const cacheRead = msg.tokens.cache?.read ?? 0;
  const cacheCreation = msg.tokens.cache?.write ?? 0;
  const total = input + output + (msg.tokens.reasoning ?? 0) + cacheRead + cacheCreation;
  return total === 0 ? undefined : { input, output, cacheRead, cacheCreation, total };
}

function lastTurnStartIndex(messages: OpencodeV2Message[]): number {
  let lastSample = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (usageSample(messages[i]) !== undefined) {
      lastSample = i;
      break;
    }
  }
  if (lastSample < 0) return -1;
  for (let i = lastSample + 1; i < messages.length; i++) {
    if (messages[i]?.type === 'user') return i;
  }
  for (let i = lastSample - 1; i >= 0; i--) {
    if (messages[i]?.type === 'idle') return i;
  }
  for (let i = lastSample - 1; i >= 0; i--) {
    const type = messages[i]?.type;
    if (type === 'user' || type === 'synthetic' || type === 'system') return i;
  }
  return -1;
}

type OpencodeCliResult = ReturnType<typeof spawnProcessSync>;

function withCumulativeUsage(
  usage: AgentSessionUsage | undefined,
  cum: OpencodeUsageFlow,
): AgentSessionUsage | undefined {
  if (usage) {
    usage.cumulativeTotalTokens = cum.total;
    usage.cumulativeInputTokens = cum.input;
    usage.cumulativeOutputTokens = cum.output;
    usage.cumulativeCacheReadTokens = cum.cacheRead;
    usage.cumulativeCacheCreationTokens = cum.cacheCreation;
    return usage;
  }
  if (!(cum.input || cum.output || cum.total || cum.cacheRead || cum.cacheCreation)) {
    return undefined;
  }
  return {
    inputTokens: 0,
    outputTokens: 0,
    contextLength: 0,
    cumulativeTotalTokens: cum.total,
    cumulativeInputTokens: cum.input,
    cumulativeOutputTokens: cum.output,
    cumulativeCacheReadTokens: cum.cacheRead,
    cumulativeCacheCreationTokens: cum.cacheCreation,
  };
}

interface OpencodeV1Scan {
  lastUserIndex: number;
  tailDisplayTitle: string | undefined;
  latest: AgentSessionUsage | undefined;
  turn: OpencodeUsageFlow;
  cum: OpencodeUsageFlow;
}

type OpencodeV1Part = OpencodeExportMessage['parts'][number];

function lastV1UserIndex(messages: OpencodeExportMessage[]): number {
  let last = -1;
  for (let i = 0; i < messages.length; i++) {
    if (messages[i].info.role === 'user') last = i;
  }
  return last;
}

function addV1Cumulative(
  tokens: NonNullable<OpencodeV1Part['tokens']>,
  cum: OpencodeUsageFlow,
): void {
  cum.input += tokens.input ?? 0;
  cum.output += tokens.output ?? 0;
  cum.total += tokens.total ?? 0;
  cum.cacheRead += tokens.cache?.read ?? 0;
  cum.cacheCreation += tokens.cache?.write ?? 0;
}

function addV1TurnSample(
  tokens: NonNullable<OpencodeV1Part['tokens']>,
  turn: OpencodeUsageFlow,
): AgentSessionUsage {
  const input = tokens.input ?? 0;
  const output = tokens.output ?? 0;
  const cacheRead = tokens.cache?.read ?? 0;
  const cacheWrite = tokens.cache?.write ?? 0;
  turn.input += input;
  turn.output += output;
  turn.cacheRead += cacheRead;
  turn.cacheCreation += cacheWrite;
  turn.total += tokens.total;
  return {
    inputTokens: input,
    outputTokens: output,
    contextLength: input + output + cacheRead + cacheWrite,
    cacheReadTokens: tokens.cache?.read,
    cacheCreationTokens: tokens.cache?.write,
    totalTokens: tokens.total,
  };
}

function accumulateV1StepPart(
  part: OpencodeV1Part,
  inTail: boolean,
  turn: OpencodeUsageFlow,
  cum: OpencodeUsageFlow,
): AgentSessionUsage | undefined {
  if (part.type !== 'step-finish' || !part.tokens) return undefined;
  addV1Cumulative(part.tokens, cum);
  if (!inTail || (part.tokens.total ?? 0) === 0) return undefined;
  return addV1TurnSample(part.tokens, turn);
}

function firstV1TextPart(parts: OpencodeV1Part[]): string | undefined {
  return parts.find((part) => part.type === 'text' && part.text)?.text;
}

export function scanV1Messages(messages: OpencodeExportMessage[]): OpencodeV1Scan {
  const lastUserIndex = lastV1UserIndex(messages);
  const startIndex = lastUserIndex >= 0 ? lastUserIndex : 0;
  const turn = emptyFlow();
  const cum = emptyFlow();
  let latest: AgentSessionUsage | undefined;
  let tailDisplayTitle: string | undefined;
  for (let i = 0; i < messages.length; i++) {
    const inTail = i >= startIndex;
    const msg = messages[i];
    for (const part of msg.parts) {
      const stepLatest = accumulateV1StepPart(part, inTail, turn, cum);
      if (stepLatest) latest = stepLatest;
    }
    if (inTail && !tailDisplayTitle && msg.info.role === 'user') {
      tailDisplayTitle = firstV1TextPart(msg.parts);
    }
  }
  return { lastUserIndex, tailDisplayTitle, latest, turn, cum };
}

function assembleV1TailEvents(
  messages: OpencodeExportMessage[],
  startIndex: number,
): AgentSessionContentEvent[] {
  const events: AgentSessionContentEvent[] = [];
  for (let i = startIndex; i < messages.length; i++) {
    const msg = messages[i];
    const timestamp = msg.info.time?.created
      ? new Date(msg.info.time.created).toISOString()
      : undefined;
    for (const part of msg.parts) {
      if (part.type === 'text') {
        events.push({ type: 'text', content: part.text ?? '', timestamp });
      } else if (part.type === 'reasoning') {
        events.push({ type: 'thinking', content: part.text ?? '', timestamp });
      } else if (part.type === 'tool') {
        if (part.callID && part.state?.input) {
          events.push({
            type: 'tool_use',
            content: JSON.stringify({
              id: part.callID,
              name: part.tool,
              input: part.state.input,
            }),
            timestamp,
          });
        }
        if (part.callID && part.state?.output) {
          const rawOut =
            part.state.status === 'error'
              ? (part.state.error ?? part.state.output)
              : (part.state.output ?? '');
          events.push({
            type: 'tool_result',
            content: truncateUtf8(rawOut, TOOL_RESULT_MAX_BYTES),
            timestamp,
          });
        }
      }
    }
  }
  return events;
}

function firstV1UserText(messages: OpencodeExportMessage[]): string | undefined {
  for (const msg of messages) {
    if (msg.info.role !== 'user') continue;
    for (const part of msg.parts) {
      if (part.type === 'text' && part.text) return part.text;
    }
  }
  return undefined;
}

function finalizeTurnUsage(
  latest: AgentSessionUsage | undefined,
  turn: OpencodeUsageFlow,
  cum: OpencodeUsageFlow,
): AgentSessionUsage | undefined {
  if (latest) {
    latest.inputTokens = turn.input;
    latest.outputTokens = turn.output;
    latest.cacheReadTokens = turn.cacheRead;
    latest.cacheCreationTokens = turn.cacheCreation;
    latest.totalTokens = turn.total;
  }
  return withCumulativeUsage(latest, cum);
}

interface OpencodeV2UsageScan {
  latest: AgentSessionUsage | undefined;
  turn: OpencodeUsageFlow;
  cum: OpencodeUsageFlow;
}

export function scanV2Usage(messages: OpencodeV2Message[]): OpencodeV2UsageScan {
  const turn = emptyFlow();
  const cum = emptyFlow();
  let latest: AgentSessionUsage | undefined;
  const turnStart = lastTurnStartIndex(messages);
  for (let i = 0; i < messages.length; i++) {
    const sample = usageSample(messages[i]);
    if (!sample) continue;
    cum.input += sample.input;
    cum.output += sample.output;
    cum.total += sample.total;
    cum.cacheRead += sample.cacheRead;
    cum.cacheCreation += sample.cacheCreation;
    if (i > turnStart) {
      turn.input += sample.input;
      turn.output += sample.output;
      turn.cacheRead += sample.cacheRead;
      turn.cacheCreation += sample.cacheCreation;
      turn.total += sample.total;
    }
    latest = {
      inputTokens: sample.input,
      outputTokens: sample.output,
      contextLength: sample.input + sample.output + sample.cacheRead + sample.cacheCreation,
      cacheReadTokens: sample.cacheRead,
      cacheCreationTokens: sample.cacheCreation,
      totalTokens: sample.total,
    };
  }
  return { latest, turn, cum };
}

interface OpencodeV2TailScan {
  events: AgentSessionContentEvent[];
  displayTitle: string | undefined;
}

interface V2TailState {
  events: AgentSessionContentEvent[];
  displayTitle?: string;
}

type V2TailHandler = (
  msg: OpencodeV2Message,
  timestamp: string | undefined,
  state: V2TailState,
) => void;

function pushV2ToolPart(
  part: OpencodeV2ContentPart,
  timestamp: string | undefined,
  state: V2TailState,
): void {
  if (part.id) {
    state.events.push({
      type: 'tool_use',
      content: JSON.stringify({
        id: part.id,
        name: part.name ?? '',
        input: parseToolInput(part.state?.input),
      }),
      timestamp,
    });
  }
  const output = v2ToolOutput(part.state);
  if (part.id && output !== undefined) {
    state.events.push({
      type: 'tool_result',
      content: truncateUtf8(output, TOOL_RESULT_MAX_BYTES),
      timestamp,
    });
  }
}

const V2_TAIL_HANDLERS = new Map<string, V2TailHandler>([
  [
    'user',
    (msg, timestamp, state) => {
      if (typeof msg.text === 'string' && msg.text.length > 0) {
        if (!state.displayTitle) state.displayTitle = msg.text;
        state.events.push({ type: 'text', content: msg.text, timestamp });
      }
    },
  ],
  [
    'assistant',
    (msg, timestamp, state) => {
      for (const part of Array.isArray(msg.content) ? msg.content : []) {
        if (part?.type === 'text' && typeof part.text === 'string') {
          state.events.push({ type: 'text', content: part.text, timestamp });
        } else if (part?.type === 'reasoning' && typeof part.text === 'string') {
          state.events.push({ type: 'thinking', content: part.text, timestamp });
        } else if (part?.type === 'tool') {
          pushV2ToolPart(part, timestamp, state);
        }
      }
    },
  ],
  [
    'shell',
    (msg, timestamp, state) => {
      if (typeof msg.command !== 'string') return;
      state.events.push({
        type: 'tool_use',
        content: JSON.stringify({
          id: msg.callID ?? msg.id ?? 'shell',
          name: 'bash',
          input: { command: msg.command },
        }),
        timestamp,
      });
      if (typeof msg.output === 'string') {
        state.events.push({
          type: 'tool_result',
          content: truncateUtf8(msg.output, TOOL_RESULT_MAX_BYTES),
          timestamp,
        });
      }
    },
  ],
  [
    'compaction',
    (msg, timestamp, state) => {
      if (typeof msg.summary === 'string' && msg.summary) {
        state.events.push({ type: 'text', content: msg.summary, timestamp });
      }
    },
  ],
]);

function firstV2UserText(messages: OpencodeV2Message[]): string | undefined {
  for (const msg of messages) {
    if (msg?.type === 'user' && typeof msg.text === 'string' && msg.text.length > 0) {
      return msg.text;
    }
  }
  return undefined;
}

function assembleV2TailEvents(messages: OpencodeV2Message[]): OpencodeV2TailScan {
  const state: V2TailState = { events: [] };
  let lastUserIndex = -1;
  for (let i = 0; i < messages.length; i++) {
    if (messages[i]?.type === 'user') lastUserIndex = i;
  }
  const startIndex = lastUserIndex >= 0 ? lastUserIndex : 0;
  for (let i = startIndex; i < messages.length; i++) {
    const msg = messages[i];
    if (!msg || typeof msg.type !== 'string') continue;
    const timestamp = msg.time?.created ? new Date(msg.time.created).toISOString() : undefined;
    V2_TAIL_HANDLERS.get(msg.type)?.(msg, timestamp, state);
  }
  return {
    events: state.events,
    displayTitle: state.displayTitle ?? firstV2UserText(messages),
  };
}

export class OpencodeSessionReader implements AgentSessionReader {
  readonly supportsCompactCount = false;
  private readonly binary: string;
  private readonly cacheTtlMs: number;
  private readonly captureExportOverride?: (sessionId: string) => string;
  private readonly listCache: TtlCache<string, OpencodeSessionListEntry[]>;

  constructor(opts: OpencodeSessionReaderOptions = {}) {
    this.binary = opts.binary ?? 'opencode';
    this.cacheTtlMs = opts.cacheTtlMs ?? 10_000;
    this.listCache = new TtlCache(this.cacheTtlMs);
    this.captureExportOverride = opts.captureExport;
  }

  listSessions(
    cwd: string,
    opts?: { limit?: number; offset?: number },
  ): { sessions: AgentSession[]; total: number } {
    const realCwd = this.realpath(cwd);
    const filtered = this.fetchSessionList(realCwd).filter((entry) =>
      samePath(entry.directory, realCwd),
    );
    sortByRecencyDesc(
      filtered,
      (entry) => entry.updated,
      (entry) => entry.id,
    );
    const { items, total } = paginate(filtered, opts ?? {});
    return {
      sessions: items.map((entry) => ({
        sessionId: entry.id,
        summary: typeof entry.title === 'string' ? entry.title : '',
        mtime: entry.updated,
      })),
      total,
    };
  }

  getNewestSession(cwd: string): AgentSession | null {
    return newestOf(this, cwd);
  }

  readSessionContent(
    sessionId: string,
    cwd: string,
    opts?: { maxEvents?: number },
  ): SessionContent {
    const realCwd = this.realpath(cwd);
    let raw: string;
    try {
      raw = this.captureExport(sessionId);
    } catch (err) {
      getLogger().warn(`[opencode-session-reader] captureExport failed: ${err}`);
      return { events: [], error: `opencode export 失败: ${(err as Error).message}` };
    }
    const trimmed = raw?.trim() ?? '';
    if (!trimmed) return { events: [] };
    let data: OpencodeExportData | OpencodeV2ExportData;
    try {
      data = JSON.parse(trimmed) as OpencodeExportData | OpencodeV2ExportData;
    } catch (err) {
      getLogger().warn(
        `[opencode-session-reader] export JSON parse failed (truncated/corrupt?), raw bytes=${trimmed.length}: ${err}`,
      );
      return { events: [], error: `opencode export 解析失败: ${(err as Error).message}` };
    }
    try {
      const directory = exportDirectory(data);
      if (!directory || !samePath(directory, realCwd)) return { events: [] };
      if (isV2Export(data)) return this.readV2SessionContent(data, opts);
      return this.readV1SessionContent(data, opts);
    } catch (err) {
      getLogger().warn(`[opencode-session-reader] readSessionContent build failed: ${err}`);
      return { events: [], error: `opencode 会话装配失败: ${(err as Error).message}` };
    }
  }

  private readV1SessionContent(
    data: OpencodeExportData,
    opts?: { maxEvents?: number },
  ): SessionContent {
    const scan = scanV1Messages(data.messages);
    const startIndex = scan.lastUserIndex >= 0 ? scan.lastUserIndex : 0;
    return {
      events: capEvents(assembleV1TailEvents(data.messages, startIndex), opts?.maxEvents),
      usage: finalizeTurnUsage(scan.latest, scan.turn, scan.cum),
      aiTitle: data.info.title || undefined,
      displayTitle: scan.tailDisplayTitle ?? firstV1UserText(data.messages),
    };
  }

  private readV2SessionContent(
    data: OpencodeV2ExportData,
    opts?: { maxEvents?: number },
  ): SessionContent {
    const messages = Array.isArray(data.messages) ? data.messages : [];
    const aiTitle =
      typeof data.info.title === 'string' && data.info.title.length > 0
        ? data.info.title
        : undefined;
    const tail = assembleV2TailEvents(messages);
    const usage = scanV2Usage(messages);
    return {
      events: capEvents(tail.events, opts?.maxEvents),
      usage: finalizeTurnUsage(usage.latest, usage.turn, usage.cum),
      aiTitle,
      displayTitle: tail.displayTitle,
    };
  }

  isSessionActive(sessionId: string, cwd: string): boolean {
    const realCwd = this.realpath(cwd);
    try {
      const entry = this.fetchSessionList(realCwd).find(
        (item) => item.id === sessionId && samePath(item.directory, realCwd),
      );
      return entry ? !isStale(entry.updated) : false;
    } catch (err) {
      getLogger().debug(
        `[opencode-session-reader] isSessionActive failed session=${sessionId}: ${
          (err as Error)?.message ?? String(err)
        }`,
      );
      return false;
    }
  }

  realpath(cwd: string): string {
    return safeRealpath(cwd, (err) => {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
      getLogger().debug(
        `[opencode-session-reader] realpath ${cwd} failed, using the path as given: ${
          (err as Error)?.message ?? String(err)
        }`,
      );
    });
  }

  private fetchSessionList(cwd: string): OpencodeSessionListEntry[] {
    const realCwd = this.realpath(cwd);
    const cached = this.listCache.get(realCwd);
    if (cached) return cached;
    try {
      const listOpts = {
        encoding: 'utf-8',
        timeout: 10000,
        maxBuffer: 64 * 1024 * 1024,
        cwd: realCwd,
        windowsHide: true,
      } as const;
      const v2Args = [
        'session',
        'list',
        '--format',
        'json',
        '--max-count',
        String(MAX_SESSION_LIST_COUNT),
        '--standalone',
      ];
      const v1Args = [
        'session',
        'list',
        '--format',
        'json',
        '--max-count',
        String(MAX_SESSION_LIST_COUNT),
      ];
      let res = spawnProcessSync(this.binary, v2Args, listOpts) as OpencodeCliResult;
      if (res.error || res.status !== 0) {
        res = spawnProcessSync(this.binary, v1Args, listOpts) as OpencodeCliResult;
      }
      if (res.error) {
        if ((res.error as NodeJS.ErrnoException).code === 'ENOENT') return [];
        throw res.error;
      }
      if (res.status !== 0) {
        const stderr = String(res.stderr ?? '').trim();
        throw new Error(`exit ${res.status}${stderr ? `: ${stderr}` : ''}`);
      }
      const output = String(res.stdout ?? '').trim();
      if (!output) return [];
      const data = JSON.parse(output) as OpencodeSessionListEntry[];
      this.listCache.set(realCwd, data);
      return data;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throwSessionListError('opencode', err);
    }
  }

  captureExport(sessionId: string): string {
    if (this.captureExportOverride) return this.captureExportOverride(sessionId);
    return this.captureExportViaFileFd(sessionId);
  }

  private captureExportViaFileFd(sessionId: string): string {
    const safeId = path.basename(sessionId);
    const tmp = path.join(
      os.tmpdir(),
      `opencode-export-${safeId}-${process.pid}-${Date.now()}.json`,
    );
    let fd: number | undefined;
    try {
      const exportOpts = {
        encoding: 'utf-8',
        timeout: 30000,
        maxBuffer: 64 * 1024 * 1024,
        windowsHide: true,
      } as const;
      const run = (args: string[]): OpencodeCliResult => {
        bestEffortClose(fd, 'opencode export reopen');
        fd = fs.openSync(tmp, 'w');
        return spawnProcessSync(this.binary, args, {
          ...exportOpts,
          stdio: ['ignore', fd, 'pipe'],
        }) as OpencodeCliResult;
      };
      let res = run(['session', 'export', '--standalone', sessionId]);
      if (res.error || res.status !== 0) res = run(['session', 'export', sessionId]);
      if ((res.error || res.status !== 0) && !/Session not found/i.test(String(res.stderr ?? ''))) {
        res = run(['export', sessionId]);
      }
      if (res.error) throw res.error;
      if (res.status !== 0) {
        const stderr = String(res.stderr ?? '').trim();
        getLogger().warn(
          `[opencode-session-reader] session export exited ${res.status}${stderr ? `: ${stderr}` : ''}`,
        );
      }
      return fs.readFileSync(tmp, 'utf-8');
    } finally {
      bestEffortClose(fd, 'opencode export');
      bestEffortUnlink(tmp);
    }
  }
}
