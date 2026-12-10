/** Codex rollout JSONL reader (`~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`). */
import fs from 'node:fs';
import path from 'node:path';
import { readJsonlLines, findJsonlLine } from '../common/jsonl.js';
import { isDirectoryPath } from '../../common/fs.js';
import { STALE_MS } from '../common/constants.js';
import { samePath } from '../../platform/path.js';
import { paginate, capEvents } from '../common/pagination.js';
import { sortByRecencyDesc } from '../common/recency.js';
import { getLogger } from '../../logger/index.js';
import { isRecord, stringValue } from '../../common/guards.js';
import { TtlCache } from '../../common/ttl-cache.js';
import { resolveCodexHome } from '../../config/codex-config.js';
import type {
  AgentSessionContentEvent,
  AgentSessionUsage,
  SessionContent,
  SessionSummary,
} from '../../session-contract.js';

interface CodexRolloutEntry {
  threadId: string;
  cwd: string;
  firstUserMessage: string;
  lastRealUserMessage: string;
  updatedAtMs: number;
  events: AgentSessionContentEvent[];
  usage?: AgentSessionUsage;
}

interface ListCodexRolloutsOptions {
  codexHome?: string;
  cwd?: string;
  limit?: number;
  offset?: number;
}

interface RawTokenUsage {
  input_tokens: number;
  cached_input_tokens: number;
  output_tokens: number;
  total_tokens: number;
}

function subtractRawUsage(a: RawTokenUsage, b: RawTokenUsage): RawTokenUsage {
  return {
    input_tokens: a.input_tokens - b.input_tokens,
    cached_input_tokens: a.cached_input_tokens - b.cached_input_tokens,
    output_tokens: a.output_tokens - b.output_tokens,
    total_tokens: a.total_tokens - b.total_tokens,
  };
}

interface TurnUsageTotals {
  input: number;
  cached: number;
  output: number;
  total: number;
}

function emptyTurnUsage(): TurnUsageTotals {
  return { input: 0, cached: 0, output: 0, total: 0 };
}

function readCompactedCallTotal(payload: Record<string, unknown> | undefined): number | undefined {
  const total = (
    payload?.latest_token_usage_record as { usage?: { total_tokens?: unknown } } | undefined
  )?.usage?.total_tokens;
  return typeof total === 'number' ? total : undefined;
}

interface ParsedRolloutLine {
  type: string;
  payload?: Record<string, unknown>;
  timestamp?: string;
}

interface CodexRolloutScan {
  sessionMeta: Record<string, unknown> | null;
  events: AgentSessionContentEvent[];
  realUserMessages: string[];
  lastRawUsage: RawTokenUsage | undefined;
  lastContextLimit: number | undefined;
  lastTotalUsage: RawTokenUsage | undefined;
  previousTotals: RawTokenUsage | undefined;
  turnUsage: TurnUsageTotals | null;
  compactCount: number;
  compactPreContextLength: number | undefined;
  compactPostContextLength: number | undefined;
}

interface ScanState extends CodexRolloutScan {
  lastUserMessageSource: 'legacy' | 'item' | null;
  userResponseItemCount: number;
  previousRawUsage: RawTokenUsage | undefined;
}

function newScanState(): ScanState {
  return {
    sessionMeta: null,
    events: [],
    realUserMessages: [],
    lastRawUsage: undefined,
    lastContextLimit: undefined,
    lastTotalUsage: undefined,
    previousTotals: undefined,
    turnUsage: null,
    compactCount: 0,
    compactPreContextLength: undefined,
    compactPostContextLength: undefined,
    lastUserMessageSource: null,
    userResponseItemCount: 0,
    previousRawUsage: undefined,
  };
}

function scanResult(state: ScanState): CodexRolloutScan {
  const { lastUserMessageSource, userResponseItemCount, previousRawUsage, ...scan } = state;
  void lastUserMessageSource;
  void userResponseItemCount;
  void previousRawUsage;
  return scan;
}

function finiteTokenCount(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function normalizeLastUsage(value: RawTokenUsage | undefined): RawTokenUsage | undefined {
  if (!value) return undefined;
  const input = finiteTokenCount(value.input_tokens);
  const cached = finiteTokenCount(value.cached_input_tokens);
  const output = finiteTokenCount(value.output_tokens);
  const total = finiteTokenCount(value.total_tokens);
  if (input === undefined && cached === undefined && output === undefined && total === undefined) {
    return undefined;
  }
  return {
    input_tokens: input ?? 0,
    cached_input_tokens: cached ?? 0,
    output_tokens: output ?? 0,
    total_tokens: total ?? 0,
  };
}

function isContextWindowSentinel(usage: RawTokenUsage): boolean {
  return (
    usage.input_tokens === 0 &&
    usage.cached_input_tokens === 0 &&
    usage.output_tokens === 0 &&
    usage.total_tokens > 0
  );
}

function normalizeTotalUsage(value: RawTokenUsage | undefined): RawTokenUsage | undefined {
  if (!value) return undefined;
  const input = finiteTokenCount(value.input_tokens);
  const cached = finiteTokenCount(value.cached_input_tokens);
  const output = finiteTokenCount(value.output_tokens);
  const total = finiteTokenCount(value.total_tokens);
  if (input === undefined || cached === undefined || output === undefined || total === undefined) {
    return undefined;
  }
  const normalized = {
    input_tokens: input,
    cached_input_tokens: cached,
    output_tokens: output,
    total_tokens: total,
  };
  return isContextWindowSentinel(normalized) ? undefined : normalized;
}

function sameRawUsage(a: RawTokenUsage, b: RawTokenUsage): boolean {
  return (
    a.input_tokens === b.input_tokens &&
    a.cached_input_tokens === b.cached_input_tokens &&
    a.output_tokens === b.output_tokens &&
    a.total_tokens === b.total_tokens
  );
}

function resolveRawUsage(
  info: Record<string, unknown> | undefined,
  previousTotals: RawTokenUsage | undefined,
): { raw: RawTokenUsage | undefined; total: RawTokenUsage | undefined } {
  const last = normalizeLastUsage(info?.last_token_usage as RawTokenUsage | undefined);
  const total = normalizeTotalUsage(info?.total_token_usage as RawTokenUsage | undefined);
  const raw = last ?? (total && previousTotals ? subtractRawUsage(total, previousTotals) : total);
  return { raw, total };
}

function accumulateTurnUsage(state: ScanState, raw: RawTokenUsage): void {
  if (!state.turnUsage) return;
  const cached = Math.min(raw.cached_input_tokens, raw.input_tokens);
  state.turnUsage.input += raw.input_tokens - cached;
  state.turnUsage.cached += cached;
  state.turnUsage.output += raw.output_tokens;
  state.turnUsage.total += raw.total_tokens;
}

function updateCompactPostContext(state: ScanState, raw: RawTokenUsage | undefined): void {
  if (state.compactCount <= 0 || !raw) return;
  if (raw.total_tokens && !raw.input_tokens && !raw.cached_input_tokens && !raw.output_tokens) {
    state.compactPostContextLength = raw.total_tokens;
  } else if (raw.input_tokens > 0) {
    state.compactPostContextLength = undefined;
  }
}

function handleTokenCount(state: ScanState, payload: Record<string, unknown>): void {
  const info = payload.info as Record<string, unknown> | undefined;
  const { raw, total } = resolveRawUsage(info, state.previousTotals);
  const repeated =
    raw !== undefined &&
    total !== undefined &&
    state.lastRawUsage !== undefined &&
    state.lastTotalUsage !== undefined &&
    sameRawUsage(raw, state.lastRawUsage) &&
    sameRawUsage(total, state.lastTotalUsage);
  if (total) {
    state.previousTotals = total;
    state.lastTotalUsage = total;
  }
  if (repeated) return;
  if (raw && (raw.input_tokens || raw.cached_input_tokens || raw.output_tokens)) {
    state.previousRawUsage = state.lastRawUsage;
    state.lastRawUsage = raw;
    state.lastContextLimit =
      typeof info?.model_context_window === 'number' ? info.model_context_window : undefined;
    accumulateTurnUsage(state, raw);
  }
  updateCompactPostContext(state, raw);
}

function recordHumanMessage(
  state: ScanState,
  human: { text: string; source: 'legacy' | 'item' },
): void {
  const text = human.text.slice(0, 200);
  const prev = state.realUserMessages[state.realUserMessages.length - 1];
  const duplicateAcrossChannels =
    state.lastUserMessageSource !== null &&
    state.lastUserMessageSource !== human.source &&
    prev === text;
  if (!duplicateAcrossChannels) state.realUserMessages.push(text);
  state.lastUserMessageSource = human.source;
}

function handleEventMsg(state: ScanState, payload: Record<string, unknown>): void {
  const human = extractRealUserText(payload);
  if (human) {
    recordHumanMessage(state, human);
    return;
  }
  if (payload.type === 'task_started') {
    state.turnUsage = emptyTurnUsage();
  } else if (payload.type === 'token_count') {
    handleTokenCount(state, payload);
  }
}

function handleCompacted(state: ScanState, payload: Record<string, unknown> | undefined): void {
  state.compactCount++;
  const compactCallTotal = readCompactedCallTotal(payload);
  const preCompactUsage =
    compactCallTotal !== undefined && state.lastRawUsage?.total_tokens === compactCallTotal
      ? state.previousRawUsage
      : state.lastRawUsage;
  if (preCompactUsage?.total_tokens !== undefined) {
    state.compactPreContextLength = preCompactUsage.total_tokens;
  }
}

function handleResponseItem(
  state: ScanState,
  payload: Record<string, unknown>,
  timestamp: string | undefined,
): void {
  if (payload.type !== 'message' || !Array.isArray(payload.content)) return;
  if (payload.role === 'user') state.userResponseItemCount++;
  for (const msg of extractMessageContent(payload)) {
    state.events.push({
      type: msg.role === 'user' ? 'user' : 'assistant',
      content: msg.text,
      timestamp,
    });
  }
}

function dispatchRolloutLine(
  state: ScanState,
  parsed: ParsedRolloutLine,
  includeEvents: boolean,
): void {
  if (parsed.type === 'session_meta' && parsed.payload) {
    state.sessionMeta = parsed.payload;
  } else if (parsed.type === 'event_msg' && parsed.payload) {
    handleEventMsg(state, parsed.payload);
  } else if (parsed.type === 'compacted') {
    handleCompacted(state, parsed.payload);
  } else if (includeEvents && parsed.type === 'response_item' && parsed.payload) {
    handleResponseItem(state, parsed.payload, parsed.timestamp);
  }
}

function scanCodexRollout(filePath: string, includeEvents: boolean): CodexRolloutScan {
  const state = newScanState();
  for (const line of readJsonlLines(filePath)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed) as ParsedRolloutLine;
      if (parsed && typeof parsed.type === 'string') {
        dispatchRolloutLine(state, parsed, includeEvents);
      }
    } catch {
      // Skip malformed lines.
    }
  }
  if (state.realUserMessages.length === 0 && state.userResponseItemCount > 0) {
    getLogger().warn(
      `[codex-rollout-reader] no human user message recognised in ${filePath} ` +
        `(${state.userResponseItemCount} role:"user" response_items seen) — codex rollout ` +
        `event vocabulary may have changed; session title will be empty`,
    );
  }
  return scanResult(state);
}

function buildUsageFromScan(scan: CodexRolloutScan): AgentSessionUsage | undefined {
  const r = scan.lastRawUsage;
  if (!r) return undefined;
  const cached = Math.min(r.cached_input_tokens, r.input_tokens);
  const flow = scan.turnUsage ?? {
    input: r.input_tokens - cached,
    cached,
    output: r.output_tokens,
    total: r.total_tokens,
  };
  const usage: AgentSessionUsage = {
    inputTokens: flow.input,
    outputTokens: flow.output,
    contextLength: r.input_tokens,
    contextLimit: scan.lastContextLimit,
    cacheReadTokens: flow.cached,
    cacheCreationTokens: 0,
    totalTokens: flow.total,
  };
  if (scan.lastTotalUsage) {
    const total = scan.lastTotalUsage;
    const cumCached = Math.min(total.cached_input_tokens, total.input_tokens);
    usage.cumulativeInputTokens = total.input_tokens - cumCached;
    usage.cumulativeOutputTokens = total.output_tokens;
    usage.cumulativeTotalTokens = total.total_tokens;
    usage.cumulativeCacheReadTokens = cumCached;
    usage.cumulativeCacheCreationTokens = 0;
  }
  if (scan.compactCount > 0) {
    usage.compactCount = scan.compactCount;
    if (scan.compactPostContextLength !== undefined) {
      usage.contextLength = scan.compactPostContextLength;
      usage.compactPreContextLength = scan.compactPreContextLength;
    }
  }
  return usage;
}

interface CodexRolloutReadResult {
  entry: CodexRolloutEntry | null;
  error?: string;
}

function readCodexRolloutResult(filePath: string): CodexRolloutReadResult {
  if (!fs.existsSync(filePath)) return { entry: null };
  try {
    const scan = scanCodexRollout(filePath, true);
    const sessionMeta = scan.sessionMeta;
    if (!sessionMeta) {
      return { entry: null, error: `codex rollout 缺少 session_meta: ${filePath}` };
    }
    const sessionId = stringValue(sessionMeta.session_id) ?? stringValue(sessionMeta.id) ?? '';
    const cwd = stringValue(sessionMeta.cwd) ?? '';
    if (!sessionId) return { entry: null, error: `codex rollout 缺少 session_id: ${filePath}` };
    return {
      entry: {
        threadId: sessionId,
        cwd,
        firstUserMessage: scan.realUserMessages[0] || '(no user message)',
        lastRealUserMessage: scan.realUserMessages.at(-1) ?? '',
        updatedAtMs: fs.statSync(filePath).mtimeMs,
        events: scan.events,
        usage: buildUsageFromScan(scan),
      },
    };
  } catch (err) {
    getLogger().warn(`[codex-rollout-reader] failed to read ${filePath}: ${err}`);
    return { entry: null, error: `codex rollout 读取失败: ${(err as Error).message}` };
  }
}

export function readCodexRollout(filePath: string): CodexRolloutEntry | null {
  return readCodexRolloutResult(filePath).entry;
}

function readCodexRolloutSummary(
  filePath: string,
): { lastRealUserMessage: string; usage?: AgentSessionUsage } | null {
  if (!fs.existsSync(filePath)) return null;
  try {
    const scan = scanCodexRollout(filePath, false);
    if (!scan.sessionMeta) return null;
    return {
      lastRealUserMessage: scan.realUserMessages.at(-1) ?? '',
      usage: buildUsageFromScan(scan),
    };
  } catch (err) {
    getLogger().warn(`[codex-rollout-reader] failed to read summary ${filePath}: ${err}`);
    return null;
  }
}

interface SessionIndexEntry {
  filePath: string;
  cwd: string;
  mtimeMs: number;
  isSubagent: boolean;
}

const INDEX_TTL_MS = 5_000;
const sessionIndexCache = new TtlCache<string, Map<string, SessionIndexEntry>>(INDEX_TTL_MS, 4);

function walkRolloutFiles(sessionsDir: string): string[] {
  if (!fs.existsSync(sessionsDir)) return [];
  const result: string[] = [];
  const safeReaddir = (dir: string): string[] => {
    try {
      return fs.readdirSync(dir);
    } catch (err) {
      getLogger().debug(`[codex-rollout-reader] readdir failed (raced delete?): ${err}`);
      return [];
    }
  };
  for (const year of safeReaddir(sessionsDir)) {
    if (!/^\d{4}$/.test(year)) continue;
    const yearPath = path.join(sessionsDir, year);
    if (!isDirectoryPath(yearPath)) continue;
    for (const month of safeReaddir(yearPath)) {
      if (!/^\d{2}$/.test(month)) continue;
      const monthPath = path.join(yearPath, month);
      if (!isDirectoryPath(monthPath)) continue;
      for (const day of safeReaddir(monthPath)) {
        if (!/^\d{2}$/.test(day)) continue;
        const dayPath = path.join(monthPath, day);
        if (!isDirectoryPath(dayPath)) continue;
        for (const file of safeReaddir(dayPath)) {
          if (file.startsWith('rollout-') && file.endsWith('.jsonl')) {
            result.push(path.join(dayPath, file));
          }
        }
      }
    }
  }
  return result;
}

function readSessionIndexEntry(
  filePath: string,
): { sessionId: string; entry: SessionIndexEntry } | null {
  const metaLine = findJsonlLine(filePath, (line) => {
    try {
      return (JSON.parse(line) as { type?: unknown }).type === 'session_meta';
    } catch {
      return false;
    }
  });
  if (!metaLine) return null;
  try {
    const meta = JSON.parse(metaLine) as {
      payload?: {
        session_id?: string;
        cwd?: string;
        thread_source?: string;
        source?: { subagent?: unknown };
      };
    };
    const sessionId = meta.payload?.session_id;
    if (!sessionId) return null;
    const mtimeMs = fs.statSync(filePath).mtimeMs;
    return {
      sessionId,
      entry: {
        filePath,
        cwd: meta.payload?.cwd ?? '',
        mtimeMs,
        isSubagent:
          meta.payload?.thread_source === 'subagent' ||
          meta.payload?.source?.subagent !== undefined,
      },
    };
  } catch {
    return null;
  }
}

function shouldReplaceIndexEntry(existing: SessionIndexEntry, next: SessionIndexEntry): boolean {
  if (existing.isSubagent !== next.isSubagent) return existing.isSubagent;
  if (existing.mtimeMs !== next.mtimeMs) return next.mtimeMs > existing.mtimeMs;
  return next.filePath.localeCompare(existing.filePath) < 0;
}

function getSessionIndex(
  resolvedCodexHome: string,
  forceRefresh = false,
): Map<string, SessionIndexEntry> {
  const cached = forceRefresh ? undefined : sessionIndexCache.get(resolvedCodexHome);
  if (cached) return cached;
  const index = new Map<string, SessionIndexEntry>();
  for (const filePath of walkRolloutFiles(path.join(resolvedCodexHome, 'sessions'))) {
    const candidate = readSessionIndexEntry(filePath);
    if (!candidate) continue;
    const existing = index.get(candidate.sessionId);
    if (!existing || shouldReplaceIndexEntry(existing, candidate.entry)) {
      index.set(candidate.sessionId, candidate.entry);
    }
  }
  sessionIndexCache.set(resolvedCodexHome, index);
  return index;
}

export function listCodexRollouts(opts: ListCodexRolloutsOptions = {}): {
  entries: CodexRolloutEntry[];
  total: number;
} {
  const codexHome = resolveCodexHome(opts.codexHome);
  const matched = [...getSessionIndex(codexHome).values()].filter(
    (entry) => !entry.isSubagent && (!opts.cwd || samePath(entry.cwd, opts.cwd)),
  );
  sortByRecencyDesc(
    matched,
    (entry) => entry.mtimeMs,
    (entry) => entry.filePath,
  );
  const { items, total } = paginate(matched, { limit: opts.limit, offset: opts.offset });
  return {
    entries: items
      .map((item) => readCodexRollout(item.filePath))
      .filter((entry): entry is CodexRolloutEntry => entry !== null),
    total,
  };
}

function resolveRolloutEntry(sessionId: string, codexHome: string): SessionIndexEntry | undefined {
  let index = getSessionIndex(codexHome);
  let entry = index.get(sessionId);
  if (!entry) {
    index = getSessionIndex(codexHome, true);
    entry = index.get(sessionId);
  }
  return entry;
}

export function readCodexSessionContent(
  sessionId: string,
  opts: { codexHome?: string; maxEvents?: number; cwd?: string } = {},
): SessionContent {
  const entry = resolveRolloutEntry(sessionId, resolveCodexHome(opts.codexHome));
  if (!entry || entry.isSubagent || (opts.cwd !== undefined && !samePath(entry.cwd, opts.cwd))) {
    return { events: [] };
  }
  const { entry: rollout, error } = readCodexRolloutResult(entry.filePath);
  if (error) return { events: [], error };
  if (!rollout || rollout.threadId !== sessionId) return { events: [] };
  return {
    events: capEvents(rollout.events, opts.maxEvents),
    displayTitle: rollout.lastRealUserMessage || undefined,
    recap: undefined,
    usage: rollout.usage,
  };
}

export function readCodexSessionSummary(
  sessionId: string,
  opts: { codexHome?: string; cwd?: string } = {},
): SessionSummary {
  const entry = resolveRolloutEntry(sessionId, resolveCodexHome(opts.codexHome));
  if (!entry || entry.isSubagent || (opts.cwd !== undefined && !samePath(entry.cwd, opts.cwd))) {
    return {};
  }
  const summary = readCodexRolloutSummary(entry.filePath);
  return summary
    ? { displayTitle: summary.lastRealUserMessage || undefined, usage: summary.usage }
    : {};
}

export function isCodexSessionActive(
  sessionId: string,
  opts: { codexHome?: string; activeThresholdMs?: number; cwd?: string } = {},
): boolean {
  const entry = resolveRolloutEntry(sessionId, resolveCodexHome(opts.codexHome));
  if (!entry || entry.isSubagent || (opts.cwd !== undefined && !samePath(entry.cwd, opts.cwd))) {
    return false;
  }
  try {
    return Date.now() - fs.statSync(entry.filePath).mtimeMs < (opts.activeThresholdMs ?? STALE_MS);
  } catch {
    return false;
  }
}

export function clearSessionIndexCache(): void {
  sessionIndexCache.clear();
}

function extractRealUserText(
  payload: Record<string, unknown>,
): { text: string; source: 'legacy' | 'item' } | null {
  if (payload.type === 'user_message') {
    const text = stringValue(payload.message);
    return text ? { text, source: 'legacy' } : null;
  }
  if (payload.type === 'item_completed') {
    const item = payload.item;
    if (!isRecord(item) || item.type !== 'UserMessage' || !Array.isArray(item.content)) {
      return null;
    }
    const texts: string[] = [];
    for (const part of item.content) {
      if (!isRecord(part) || part.type !== 'text') continue;
      const text = stringValue(part.text);
      if (text) texts.push(text);
    }
    return texts.length > 0 ? { text: texts.join('\n'), source: 'item' } : null;
  }
  return null;
}

function extractMessageContent(
  payload: Record<string, unknown>,
): Array<{ role: string; text: string }> {
  const content = payload.content;
  if (!Array.isArray(content)) return [];
  const role = stringValue(payload.role) ?? 'assistant';
  const result: Array<{ role: string; text: string }> = [];
  for (const item of content) {
    if (!isRecord(item)) continue;
    const text = stringValue(item.text) ?? stringValue(item.input_text);
    if (text) result.push({ role, text });
  }
  return result;
}
