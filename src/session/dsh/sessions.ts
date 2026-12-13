/** DSH session reader over the local Web Host unary HTTP API (sync curl). */
import { spawnProcessSync } from '../../platform/spawn.js';
import { cumulativeUsageFields } from '../common/usage-accumulator.js';
import { newestOf, sortByRecencyDesc } from '../common/recency.js';
import { getLogger } from '../../logger/index.js';
import { DEFAULT_DSH_HOST } from '../../config/index.js';
import { samePath } from '../../platform/path.js';
import { isWin32 } from '../../platform/select.js';
import type {
  AgentSession,
  AgentSessionContentEvent,
  AgentSessionReader,
  AgentSessionUsage,
  SessionContent,
  SessionSummary,
} from '../../session-contract.js';
import type {
  DshSessionEvent,
  DshSessionListValue,
  DshSessionPageValue,
  DshSessionSummary,
  DshTokenUsage,
} from '../../dsh/types.js';
import { dshArgs, extractDshToken } from '../../dsh/protocol.js';
import {
  DSH_COOKIE_LIFETIME_MS,
  isDshCredentialsNotFound,
  mintDshBrowserCookie,
  readDshBrowserSecretSync,
  resolveDshCredentialsFile,
} from '../../dsh/auth.js';
import { capEvents, paginate } from '../common/pagination.js';
import { truncateUtf8, TOOL_RESULT_MAX_BYTES } from '../../common/truncate.js';
import { summarizeToolInput } from '../../common/tool-summary.js';

const DSH_HISTORY_FETCH_LIMIT = 10_000;

interface DshSessionReaderOptions {
  host?: string;
  dshHomeProvider?: () => string | undefined;
  token?: string;
  credentialsFile?: string;
  credentialsFileProvider?: () => string | undefined;
  readCredentials?: (file: string) => Buffer;
  now?: () => number;
  cookieLifetimeMs?: number;
  tokenProvider?: () => string | undefined;
  hostProvider?: () => string | undefined;
  syncRequest?: (baseUrl: string, method: string, payload: unknown, cookie?: string) => unknown;
  syncConnect?: (baseUrl: string, token: string) => string;
}

type DshSpawnResult = ReturnType<typeof spawnProcessSync>;
type DshProjectionValues = NonNullable<DshSessionSummary['projections']>['values'];

function dshSpawnFailure(prefix: string, res: DshSpawnResult): Error | undefined {
  return res.error || res.status !== 0
    ? new Error(`${prefix}: ${(res.error?.message ?? res.stderr) || 'unknown'}`)
    : undefined;
}

function splitDshHttpResponse(raw: string): { httpStatus?: number; bodyText: string } {
  const statusMatch = /\n(\d{3})$/.exec(raw);
  return {
    httpStatus: statusMatch ? Number(statusMatch[1]) : undefined,
    bodyText: statusMatch ? raw.slice(0, statusMatch.index) : raw,
  };
}

function parseDshResult(method: string, bodyText: string): unknown {
  let parsed: { result?: { ok?: boolean; value?: unknown; error?: { message?: string } } };
  try {
    parsed = JSON.parse(bodyText) as typeof parsed;
  } catch (err) {
    throw new Error(`DSH ${method} returned non-JSON: ${(err as Error).message}`, {
      cause: err,
    });
  }
  if (parsed.result?.ok !== true) {
    throw new Error(parsed.result?.error?.message ?? `DSH ${method} failed`);
  }
  return parsed.result.value;
}

function firstSetCookie(header: string): string | undefined {
  return header
    .match(/^set-cookie:\s*(.+)$/im)?.[1]
    ?.split(';')[0]
    ?.trim();
}

function cookieRefreshFailure(method: string, first: unknown, second: unknown): Error {
  const firstMsg = (first as Error)?.message ?? String(first);
  const secondMsg = (second as Error)?.message ?? String(second);
  return new Error(
    `DSH ${method} failed after cookie refresh: ${secondMsg} (root cause: ${firstMsg})`,
    { cause: second },
  );
}

function defaultSyncRequest(
  baseUrl: string,
  method: string,
  payload: unknown,
  cookie?: string,
): unknown {
  const body = JSON.stringify({
    type: 'client-request',
    rpcId: `rpc-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
    method,
    payload: { args: dshArgs(method, payload) },
  });
  const res = spawnProcessSync(
    'curl',
    [
      '-s',
      '-X',
      'POST',
      `${baseUrl}/api/${method}`,
      '-H',
      'content-type: application/json',
      ...(cookie ? ['-H', `Cookie: ${cookie}`] : []),
      '--data',
      body,
      '--write-out',
      '\n%{http_code}',
    ],
    { encoding: 'utf-8', timeout: 15_000, maxBuffer: 64 * 1024 * 1024 },
  );
  const failure = dshSpawnFailure(`DSH ${method} failed`, res);
  if (failure) throw failure;
  const { httpStatus, bodyText } = splitDshHttpResponse(String(res.stdout));
  if (httpStatus === 401 || httpStatus === 403) {
    throw new Error(`DSH ${method} unauthorized (HTTP ${httpStatus})`);
  }
  return parseDshResult(method, bodyText);
}

function defaultSyncConnect(baseUrl: string, token: string): string {
  const url = `${baseUrl}/?token=${encodeURIComponent(token)}`;
  const res = spawnProcessSync(
    'curl',
    ['-sS', '-D', '-', '-o', isWin32() ? 'NUL' : '/dev/null', '--max-time', '5', url],
    { encoding: 'utf-8', timeout: 10_000, maxBuffer: 1024 * 1024 },
  );
  const failure = dshSpawnFailure('DSH auth failed', res);
  if (failure) throw failure;
  const cookie = firstSetCookie(String(res.stdout));
  if (!cookie) throw new Error('DSH auth failed: index handshake did not return a cookie');
  return cookie;
}

function isAuthFailure(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /\b401\b|\b403\b|unauthori[sz]ed|forbidden|invalid[ -]?cookie/i.test(msg);
}

export class DshSessionReader implements AgentSessionReader {
  readonly supportsCompactCount = false;
  private readonly hostProvider: () => string | undefined;
  private readonly dshHomeProvider: () => string | undefined;
  private readonly tokenProvider: () => string | undefined;
  private readonly credentialsFileProvider: () => string | undefined;
  private readonly readCredentials: (file: string) => Buffer;
  private readonly now: () => number;
  private readonly cookieLifetimeMs: number;
  private readonly syncRequest: (
    baseUrl: string,
    method: string,
    payload: unknown,
    cookie?: string,
  ) => unknown;
  private readonly syncConnect: (baseUrl: string, token: string) => string;
  private readonly cookieCache = new Map<string, string>();

  constructor(opts: DshSessionReaderOptions = {}) {
    const fixed = (opts.host ?? DEFAULT_DSH_HOST).replace(/\/$/, '');
    this.hostProvider = opts.hostProvider ?? (() => fixed);
    this.dshHomeProvider = opts.dshHomeProvider ?? (() => undefined);
    const fixedToken = opts.token;
    this.tokenProvider = opts.tokenProvider ?? (() => fixedToken);
    const fixedCredentialsFile = opts.credentialsFile;
    this.credentialsFileProvider = opts.credentialsFileProvider ?? (() => fixedCredentialsFile);
    this.readCredentials = opts.readCredentials ?? readDshBrowserSecretSync;
    this.now = opts.now ?? Date.now;
    this.cookieLifetimeMs = opts.cookieLifetimeMs ?? DSH_COOKIE_LIFETIME_MS;
    this.syncRequest = opts.syncRequest ?? defaultSyncRequest;
    this.syncConnect = opts.syncConnect ?? defaultSyncConnect;
  }

  private resolveBaseUrl(): string {
    const host = this.hostProvider();
    return (host && host.length > 0 ? host : DEFAULT_DSH_HOST).replace(/\/$/, '');
  }

  private resolveCredentialsFile(): string {
    return (
      this.credentialsFileProvider()?.trim() ||
      resolveDshCredentialsFile(process.env, this.dshHomeProvider())
    );
  }

  private unary(method: string, payload: unknown): unknown {
    const baseUrl = this.resolveBaseUrl();
    try {
      return this.syncRequest(baseUrl, method, payload, this.resolveCookie());
    } catch (first) {
      if (!isAuthFailure(first)) throw first;
      getLogger().warn(
        `[dsh-session-reader] ${method} auth failed, refreshing cookie and retrying: ${
          (first as Error)?.message ?? String(first)
        }`,
      );
      this.cookieCache.clear();
      try {
        return this.syncRequest(baseUrl, method, payload, this.resolveCookie());
      } catch (second) {
        throw cookieRefreshFailure(method, first, second);
      }
    }
  }

  private resolveCookie(): string | undefined {
    const baseUrl = this.resolveBaseUrl();
    const fromCredentials = this.cookieFromCredentials(baseUrl);
    if (fromCredentials) return fromCredentials;
    const token = extractDshToken(this.tokenProvider());
    if (!token) return undefined;
    const key = `${baseUrl}\u0000${token}`;
    const cached = this.cookieCache.get(key);
    if (cached) return cached;
    const cookie = this.syncConnect(baseUrl, token);
    this.cookieCache.set(key, cookie);
    return cookie;
  }

  private cookieFromCredentials(baseUrl: string): string | undefined {
    const credentialsFile = this.resolveCredentialsFile();
    try {
      return mintDshBrowserCookie(
        baseUrl,
        this.readCredentials(credentialsFile),
        this.now(),
        this.cookieLifetimeMs,
      );
    } catch (err) {
      if (isDshCredentialsNotFound(err)) return undefined;
      if (extractDshToken(this.tokenProvider())) {
        getLogger().warn(
          `[dsh-session-reader] cannot use DSH credentials file ${credentialsFile}: ` +
            `${(err as Error).message}; falling back to the launch token`,
        );
        return undefined;
      }
      throw new Error(`DSH auth credentials file ${credentialsFile}: ${(err as Error).message}`, {
        cause: err,
      });
    }
  }

  listSessions(
    cwd: string,
    opts?: { limit?: number; offset?: number },
  ): { sessions: AgentSession[]; total: number } {
    try {
      const value = this.unary('session/list', {}) as DshSessionListValue;
      const filtered = (value.items ?? [])
        .filter((item) => !isChildSession(item))
        .filter((item) => item.cwd !== undefined && samePath(item.cwd, cwd))
        .map((item) => ({
          sessionId: String(item.sessionId),
          mtime: item.updatedAt,
          ...sessionPreset(item),
          ...sessionPreview(item.projections?.values),
        }));
      sortByRecencyDesc(
        filtered,
        (item) => item.mtime,
        (item) => item.sessionId,
      );
      const { items, total } = paginate(filtered, opts ?? {});
      return { sessions: items, total };
    } catch (error) {
      getLogger().error(`[dsh-session-reader] listSessions failed: ${error}`);
      const msg = error instanceof Error ? error.message : String(error);
      throw new Error(`dsh session list 读取失败: ${msg}`, { cause: error });
    }
  }

  getNewestSession(cwd: string): AgentSession | null {
    return newestOf(this, cwd);
  }

  readSessionContent(
    sessionId: string,
    cwd: string,
    opts?: { maxEvents?: number },
  ): SessionContent {
    try {
      const session = this.resolveSession(sessionId, cwd);
      if (!session) {
        getLogger().warn(
          `[dsh-session-reader] readSessionContent: session ${sessionId} not found in cwd ${cwd}, refusing cross-workspace read`,
        );
        return { events: [] };
      }
      const throughSeq = this.resolveThroughSeq(sessionId, session);
      const preview = sessionPreview(session.projections?.values);
      const value = this.unary('session/page', {
        address: { kind: 'session', sessionId },
        throughSeq,
        maxMessages: DSH_HISTORY_FETCH_LIMIT,
      }) as DshSessionPageValue;
      return buildDshSessionContent(value, preview, opts);
    } catch (error) {
      getLogger().error(`[dsh-session-reader] readSessionContent failed: ${error}`);
      return { events: [], error: `dsh 会话读取失败: ${(error as Error).message}` };
    }
  }

  isSessionActive(sessionId: string, cwd: string): boolean {
    try {
      return this.resolveSession(sessionId, cwd)?.running === true;
    } catch (error) {
      getLogger().error(`[dsh-session-reader] isSessionActive failed: ${error}`);
      return false;
    }
  }

  readSessionSummary(sessionId: string, cwd: string): SessionSummary {
    try {
      const session = this.resolveSession(sessionId, cwd);
      if (!session) return {};
      const preview = sessionPreview(this.projectionValuesOf(sessionId));
      return {
        ...(preview.lastUserMessage ? { lastUserMessage: preview.lastUserMessage } : {}),
        ...(preview.lastAssistantMessage
          ? { lastAssistantMessage: preview.lastAssistantMessage }
          : {}),
      };
    } catch (error) {
      getLogger().warn(`[dsh-session-reader] readSessionSummary failed for ${sessionId}: ${error}`);
      return {};
    }
  }

  private projectionValuesOf(sessionId: string): DshProjectionValues | undefined {
    const value = this.unary('session/projections', { sessionId }) as {
      values?: unknown;
    } | null;
    return value?.values && typeof value.values === 'object' && !Array.isArray(value.values)
      ? (value.values as DshProjectionValues)
      : undefined;
  }

  private resolveSession(sessionId: string, cwd: string): DshSessionSummary | undefined {
    const value = this.unary('session/list', {}) as DshSessionListValue;
    return (value.items ?? []).find(
      (item) =>
        !isChildSession(item) &&
        String(item.sessionId) === sessionId &&
        item.cwd !== undefined &&
        samePath(item.cwd, cwd),
    );
  }

  private resolveThroughSeq(sessionId: string, known: DshSessionSummary): number {
    const projection = this.unary('session/projections', { sessionId }) as {
      asOfSeq?: number;
    } | null;
    if (typeof projection?.asOfSeq === 'number') return projection.asOfSeq;
    return typeof known.projections?.asOfSeq === 'number' ? known.projections.asOfSeq : -1;
  }
}

/**
 * Whether a Session is a child conversation that cannot be resumed as a
 * normal workspace Session. DSH 0.3 adds side conversations (`origin: 'side'`)
 * alongside subagents; both are hidden from the Web sidebar and must not win
 * automatic resume or appear in `/resume`.
 */
function isChildSession(item: { origin?: string }): boolean {
  return item.origin === 'subagent' || item.origin === 'side';
}

function sessionPreset(item: {
  agentPreset?: string;
  projections?: { values?: { agentPreset?: string | null } };
}): { agentPreset?: string } {
  const preset = item.projections?.values?.agentPreset ?? item.agentPreset;
  return preset ? { agentPreset: preset } : {};
}

function sessionPreview(values: DshProjectionValues | undefined): {
  summary: string;
  title?: string;
  lastUserMessage?: string;
  lastAssistantMessage?: string;
} {
  const rawTitle = values?.title;
  const title = typeof rawTitle === 'string' ? rawTitle.trim() : '';
  const outline = values?.turnOutline;
  const lastUserMessage = lastOutlineText(outline, 'prompt');
  const lastAssistantMessage = lastOutlineText(outline, 'response');
  return {
    summary: title,
    ...(title ? { title } : {}),
    ...(lastUserMessage ? { lastUserMessage } : {}),
    ...(lastAssistantMessage ? { lastAssistantMessage } : {}),
  };
}

function lastOutlineText(outline: unknown, key: 'prompt' | 'response'): string | undefined {
  if (!Array.isArray(outline)) return undefined;
  for (let i = outline.length - 1; i >= 0; i--) {
    const entry = outline[i];
    if (!entry || typeof entry !== 'object') continue;
    const raw = (entry as Record<string, unknown>)[key];
    if (typeof raw !== 'string') continue;
    const text = raw.trim();
    if (text) return text;
  }
  return undefined;
}

interface MappedEvent {
  events: AgentSessionContentEvent[];
  title?: string;
  usage?: DshTokenUsage;
  pendingTool?: AgentSessionContentEvent;
}

interface UsageTotals {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

function emptyUsageTotals(): UsageTotals {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
}

const CONTEXT_INJECTION_KINDS = new Set([
  'time-context',
  'agent-instructions',
  'runtime-context',
  'skill-catalog',
  'compact-checkpoint',
]);
const NOTICE_MAX_BYTES = 400;
const REASONING_MAX_BYTES = 800;
const TEXT_MAX_BYTES = 2_000;
const TOOL_INPUT_MAX_BYTES = 600;

function safeEventTimestamp(time: unknown): string | undefined {
  if (typeof time !== 'string' && typeof time !== 'number') return undefined;
  const date = new Date(time);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

function asBlocks(value: unknown): Array<{ type?: string; text?: string }> {
  return Array.isArray(value)
    ? value.filter(
        (block): block is { type?: string; text?: string } => !!block && typeof block === 'object',
      )
    : [];
}

type EventMapper = (event: DshSessionEvent) => MappedEvent;

function mapUserMessage(event: DshSessionEvent): MappedEvent {
  const text = asBlocks(event.data.content)
    .filter((block) => block.type === 'text')
    .map((block) => block.text ?? '')
    .join('');
  if (!text.trim()) return { events: [] };
  const source = event.data.source as { kind?: string } | undefined;
  const kind = typeof source?.kind === 'string' ? source.kind : undefined;
  if (kind && CONTEXT_INJECTION_KINDS.has(kind)) return { events: [] };
  const isNotice = kind !== undefined && kind !== 'user';
  return {
    events: [
      {
        type: isNotice ? 'notice' : 'user',
        ...(isNotice ? { title: '🔔 通知' } : {}),
        content: isNotice ? truncateUtf8(text.trim(), NOTICE_MAX_BYTES) : text,
        timestamp: safeEventTimestamp(event.time),
      },
    ],
  };
}

function mapAssistantMessage(event: DshSessionEvent): MappedEvent {
  const out: MappedEvent = { events: [] };
  const content = asBlocks((event.data.message as { content?: unknown } | undefined)?.content);
  const timestamp = safeEventTimestamp(event.time);
  for (const block of content) {
    const text = typeof block.text === 'string' ? block.text.trim() : '';
    if (!text) continue;
    if (block.type === 'text') {
      out.events.push({
        type: 'assistant',
        content: truncateUtf8(text, TEXT_MAX_BYTES),
        timestamp,
      });
    } else if (block.type === 'reasoning') {
      out.events.push({
        type: 'thinking',
        content: truncateUtf8(text, REASONING_MAX_BYTES),
        timestamp,
      });
    }
  }
  const usage = event.data.usage as DshTokenUsage | undefined;
  if (usage && typeof usage === 'object') out.usage = usage;
  return out;
}

function mapToolCall(event: DshSessionEvent): MappedEvent {
  const name = String(event.data.name ?? '');
  const args = typeof event.data.arguments === 'string' ? event.data.arguments : '';
  const summary = summarizeToolInput(name, args);
  return {
    events: [],
    pendingTool: {
      type: 'tool_use',
      title: summary ? `🔧 ${name} — ${summary}` : `🔧 ${name}`,
      content: truncateUtf8(args, TOOL_INPUT_MAX_BYTES),
      timestamp: safeEventTimestamp(event.time),
    },
  };
}

function mapToolResult(event: DshSessionEvent): MappedEvent {
  const message = event.data.message as { content?: unknown; isError?: unknown } | undefined;
  return {
    events: [
      {
        type: 'tool_result',
        title: message?.isError === true ? '🔴 结果（失败）' : '🟢 结果',
        content: truncateUtf8(stringifyContent(message?.content), TOOL_RESULT_MAX_BYTES),
        timestamp: safeEventTimestamp(event.time),
      },
    ],
  };
}

const EVENT_MAPPERS = new Map<string, EventMapper>([
  ['user/message', mapUserMessage],
  ['assistant/message', mapAssistantMessage],
  ['tool/call', mapToolCall],
  ['tool/result', mapToolResult],
]);

function stringifyContent(content: unknown): string {
  if (content == null) return '[tool result]';
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((item) =>
        item && typeof item === 'object' && 'text' in item
          ? String((item as { text: unknown }).text)
          : JSON.stringify(item),
      )
      .join('');
  }
  return JSON.stringify(content);
}

interface DshContentAccumulator {
  events: AgentSessionContentEvent[];
  displayTitle?: string;
  cumInput: number;
  cumOutput: number;
  cumCacheRead: number;
  cumCacheWrite: number;
  lastUsage?: DshTokenUsage;
  turnUsage: UsageTotals | null;
  lastTurnUsage: UsageTotals | null;
  pendingTool?: AgentSessionContentEvent;
}

function newDshContentAccumulator(): DshContentAccumulator {
  return {
    events: [],
    cumInput: 0,
    cumOutput: 0,
    cumCacheRead: 0,
    cumCacheWrite: 0,
    turnUsage: null,
    lastTurnUsage: null,
  };
}

function accumulateUsage(acc: DshContentAccumulator, usage: DshTokenUsage): void {
  acc.cumInput += usage.inputTokens ?? 0;
  acc.cumOutput += usage.outputTokens ?? 0;
  acc.cumCacheRead += usage.cacheReadTokens ?? 0;
  acc.cumCacheWrite += usage.cacheWriteTokens ?? 0;
  if (acc.turnUsage) {
    acc.turnUsage.input += usage.inputTokens ?? 0;
    acc.turnUsage.output += usage.outputTokens ?? 0;
    acc.turnUsage.cacheRead += usage.cacheReadTokens ?? 0;
    acc.turnUsage.cacheWrite += usage.cacheWriteTokens ?? 0;
  }
  acc.lastUsage = usage;
}

function accumulateDshEvent(acc: DshContentAccumulator, event: DshSessionEvent): void {
  if (event.type === 'turn/start') {
    acc.turnUsage = emptyUsageTotals();
  } else if (event.type === 'turn/end') {
    if (acc.turnUsage) acc.lastTurnUsage = acc.turnUsage;
    acc.turnUsage = null;
  }
  const mapped = EVENT_MAPPERS.get(event.type)?.(event) ?? { events: [] };
  if (mapped.pendingTool) {
    if (acc.pendingTool) acc.events.push(acc.pendingTool);
    acc.pendingTool = mapped.pendingTool;
  } else if (event.type === 'tool/result' && acc.pendingTool && mapped.events[0]) {
    const result = mapped.events[0];
    const failed = result.title?.startsWith('🔴') === true;
    acc.events.push({
      type: 'tool_use',
      title: failed
        ? (acc.pendingTool.title ?? '❌ 工具').replace('🔧', '❌')
        : acc.pendingTool.title,
      content: result.content,
      timestamp: acc.pendingTool.timestamp,
    });
    acc.pendingTool = undefined;
  } else {
    acc.events.push(...mapped.events);
  }
  if (mapped.title) acc.displayTitle = mapped.title;
  if (mapped.usage) accumulateUsage(acc, mapped.usage);
}

function finalizeDshSessionUsage(acc: DshContentAccumulator): AgentSessionUsage | undefined {
  const lastUsage = acc.lastUsage;
  if (!lastUsage) return undefined;
  const input = lastUsage.inputTokens ?? 0;
  const cacheRead = lastUsage.cacheReadTokens ?? 0;
  const cacheWrite = lastUsage.cacheWriteTokens ?? 0;
  const flow = acc.turnUsage ??
    acc.lastTurnUsage ?? {
      input,
      output: lastUsage.outputTokens ?? 0,
      cacheRead,
      cacheWrite,
    };
  return {
    inputTokens: flow.input,
    outputTokens: flow.output,
    contextLength: input + (lastUsage.outputTokens ?? 0) + cacheRead + cacheWrite,
    cacheReadTokens: flow.cacheRead,
    cacheCreationTokens: flow.cacheWrite,
    totalTokens: flow.input + flow.output + flow.cacheRead + flow.cacheWrite,
    ...cumulativeUsageFields({
      input: acc.cumInput,
      output: acc.cumOutput,
      cacheRead: acc.cumCacheRead,
      cacheCreation: acc.cumCacheWrite,
    }),
  };
}

function buildDshSessionContent(
  value: DshSessionPageValue,
  preview: ReturnType<typeof sessionPreview>,
  opts?: { maxEvents?: number },
): SessionContent {
  const acc = newDshContentAccumulator();
  for (const entry of value.records ?? []) {
    if (entry.event) accumulateDshEvent(acc, entry.event);
  }
  const sessionUsage = finalizeDshSessionUsage(acc);
  if (acc.pendingTool) acc.events.push(acc.pendingTool);
  const headerLastInput = preview.lastUserMessage ?? acc.displayTitle;
  return {
    events: capEvents(acc.events, opts?.maxEvents ?? 50),
    ...(sessionUsage ? { usage: sessionUsage } : {}),
    ...(headerLastInput ? { displayTitle: headerLastInput } : {}),
    ...(preview.title ? { aiTitle: preview.title } : {}),
  };
}
