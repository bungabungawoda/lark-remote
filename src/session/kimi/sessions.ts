/** Kimi session store: `~/.kimi-code/session_index.jsonl` + per-session wire JSONL. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readJsonlLines as readJsonlLinesShared, readLastNJsonlLines } from '../common/jsonl.js';
import { cumulativeUsageFields } from '../common/usage-accumulator.js';
import { throwSessionListError } from '../common/throw-session-list-error.js';
import { getLogger } from '../../logger/index.js';
import { logNonEnoentDebug } from '../session-store.js';
import type {
  AgentSession,
  AgentSessionContentEvent,
  AgentSessionReader,
  AgentSessionUsage,
  SessionContent,
} from '../../session-contract.js';
import { isStale } from '../common/constants.js';
import { safeRealpath, samePath } from '../../platform/path.js';
import { capEvents, paginate } from '../common/pagination.js';
import { newestOf, sortByRecencyDesc } from '../common/recency.js';
import { TtlCache } from '../../common/ttl-cache.js';
import { truncateUtf8, TOOL_RESULT_MAX_BYTES } from '../../common/truncate.js';
import { truncateToolInput } from '../common/content-blocks.js';

function defaultKimiDir(): string {
  return path.join(os.homedir(), '.kimi-code');
}

interface KimiSessionIndexEntry {
  sessionId: string;
  sessionDir: string;
  workDir: string;
}

export interface KimiSessionState {
  version?: number;
  createdAt: string | number;
  updatedAt: string | number;
  title?: string;
  isCustomTitle?: boolean;
  workDir?: string;
  cwd?: string;
  lastPrompt?: string;
}

interface KimiContextAppendLoopEvent {
  type: 'context.append_loop_event';
  event: {
    type: 'step.begin' | 'step.end' | 'content.part' | 'tool.call' | 'tool.result';
    step?: number;
    part?: { type: 'think' | 'text'; text?: string };
    name?: string;
    args?: Record<string, unknown>;
    toolCallId?: string;
    result?: { output?: string; isError?: boolean; note?: string };
    usage?: {
      inputOther: number;
      output: number;
      inputCacheRead: number;
      inputCacheCreation: number;
    };
  };
  time: number;
}

interface KimiUsageRecordEvent {
  type: 'usage.record';
  model: string;
  usage?: {
    inputOther?: number;
    output?: number;
    inputCacheRead?: number;
    inputCacheCreation?: number;
  };
  time: number;
}

interface KimiTurnPromptEvent {
  type: 'turn.prompt';
  input: Array<{ type: 'text'; text: string }>;
  origin: { kind: string };
  time: number;
}

interface KimiCompactionRecord {
  type:
    | 'full_compaction.begin'
    | 'full_compaction.complete'
    | 'full_compaction.cancel'
    | 'context.apply_compaction';
  source?: string;
  compactedCount?: number;
  tokensBefore?: number;
  tokensAfter?: number;
  time: number;
}

type KimiJsonlEntry =
  | KimiContextAppendLoopEvent
  | KimiUsageRecordEvent
  | KimiTurnPromptEvent
  | KimiCompactionRecord
  | { type: string; [key: string]: unknown };

function isAppendLoopEvent(entry: KimiJsonlEntry): entry is KimiContextAppendLoopEvent {
  return entry.type === 'context.append_loop_event';
}

function isUsageRecord(entry: KimiJsonlEntry): entry is KimiUsageRecordEvent {
  return entry.type === 'usage.record';
}

function isTurnPrompt(entry: KimiJsonlEntry): entry is KimiTurnPromptEvent {
  return entry.type === 'turn.prompt';
}

function isCompactionBegin(entry: KimiJsonlEntry): entry is KimiCompactionRecord {
  return entry.type === 'full_compaction.begin';
}

function isCompactionTerminal(entry: KimiJsonlEntry): entry is KimiCompactionRecord {
  return (
    entry.type === 'full_compaction.complete' ||
    entry.type === 'context.apply_compaction' ||
    entry.type === 'full_compaction.cancel'
  );
}

function parseCompactionLine(line: string): KimiCompactionRecord | undefined {
  let entry: KimiJsonlEntry;
  try {
    entry = JSON.parse(line) as KimiJsonlEntry;
  } catch {
    return undefined;
  }
  if (!isCompactionBegin(entry) && !isCompactionTerminal(entry)) return undefined;
  return {
    type: entry.type,
    ...(entry.source !== undefined ? { source: entry.source } : {}),
    ...(entry.compactedCount !== undefined ? { compactedCount: entry.compactedCount } : {}),
    ...(entry.tokensBefore !== undefined ? { tokensBefore: entry.tokensBefore } : {}),
    ...(entry.tokensAfter !== undefined ? { tokensAfter: entry.tokensAfter } : {}),
    time: entry.time,
  };
}

interface KimiCompactionRecordTracker {
  records(): KimiCompactionRecord[];
}

function appendCompactionRecordsFrom(
  wirePath: string,
  startOffset: number,
  sink: KimiCompactionRecord[],
): number {
  let fd: number;
  try {
    fd = fs.openSync(wirePath, 'r');
  } catch {
    return startOffset;
  }
  const chunk = Buffer.alloc(65536);
  let buf = Buffer.alloc(0);
  let position = startOffset;
  let consumed = 0;
  try {
    for (;;) {
      const nread = fs.readSync(fd, chunk, 0, chunk.length, position);
      if (nread === 0) break;
      buf = Buffer.concat([buf, chunk.subarray(0, nread)]);
      position += nread;
      const nl = buf.lastIndexOf(0x0a);
      if (nl === -1) continue;
      consumed += nl + 1;
      const complete = buf.subarray(0, nl);
      buf = buf.subarray(nl + 1);
      for (const line of complete.toString('utf-8').split('\n')) {
        const record = parseCompactionLine(line.trim());
        if (record) sink.push(record);
      }
    }
  } finally {
    fs.closeSync(fd);
  }
  return startOffset + consumed;
}

const LOOP_EVENT_SCAN_LIMIT = 20;

function lastLoopEventIsStepEnd(lines: readonly string[]): boolean {
  for (
    let i = lines.length - 1, scanned = 0;
    i >= 0 && scanned < LOOP_EVENT_SCAN_LIMIT;
    i--, scanned++
  ) {
    try {
      const entry = JSON.parse(lines[i]) as KimiJsonlEntry;
      if (isAppendLoopEvent(entry)) return entry.event.type === 'step.end';
    } catch {
      // Skip malformed lines.
    }
  }
  return false;
}

const jsonlCache = new TtlCache<string, { mtime: number; lines: string[] }>(5_000, 32);

function readJsonlLines(filePath: string): Iterable<string> {
  try {
    const mtime = fs.statSync(filePath).mtimeMs;
    const cached = jsonlCache.get(filePath);
    if (cached && mtime === cached.mtime) return cached.lines;
    const lines = readJsonlLinesShared(filePath);
    jsonlCache.set(filePath, { mtime, lines });
    return lines;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      getLogger().warn(
        `[kimi-session-reader] cannot read ${filePath}: ${(err as Error)?.message ?? String(err)}`,
      );
    }
    return [];
  }
}

export function detectSchemaVersion(state: KimiSessionState): 1 | 2 {
  if (state.version === 2) return 2;
  return state.cwd !== undefined && state.workDir === undefined ? 2 : 1;
}

export function extractWorkDir(state: KimiSessionState): string | undefined {
  return detectSchemaVersion(state) === 2 ? state.cwd : state.workDir;
}

type CwdGuardResult = 'verified' | 'failed' | 'unverifiable';

function sameStoredPath(stored: string, realCwd: string): boolean {
  return samePath(stored, realCwd) || samePath(safeRealpath(stored), realCwd);
}

export function checkCwdGuard(state: KimiSessionState, realCwd: string): CwdGuardResult {
  const sessionWorkDir = extractWorkDir(state);
  if (sessionWorkDir === undefined) return 'unverifiable';
  return sameStoredPath(sessionWorkDir, realCwd) ? 'verified' : 'failed';
}

interface KimiUsageTotals {
  input: number;
  output: number;
  cacheRead: number;
  cacheCreation: number;
}

function emptyKimiTotals(): KimiUsageTotals {
  return { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 };
}

interface KimiWireUsageScan {
  totals: KimiUsageTotals;
  turn: KimiUsageTotals | undefined;
  mainContextLength: number;
  compactCount: number;
  compactPreContextLength: number | undefined;
  hasUsageRecord: boolean;
}

export function scanKimiUsage(lines: readonly string[]): KimiWireUsageScan {
  const totals = emptyKimiTotals();
  let turn: KimiUsageTotals | undefined;
  let mainContextLength = 0;
  let compactCount = 0;
  let compactPreContextLength: number | undefined;
  let hasUsageRecord = false;
  for (const line of lines) {
    let entry: KimiJsonlEntry;
    try {
      entry = JSON.parse(line) as KimiJsonlEntry;
    } catch {
      continue;
    }
    if (isUsageRecord(entry)) {
      hasUsageRecord = true;
      const input = entry.usage?.inputOther ?? 0;
      const output = entry.usage?.output ?? 0;
      const cacheRead = entry.usage?.inputCacheRead ?? 0;
      const cacheCreation = entry.usage?.inputCacheCreation ?? 0;
      totals.input += input;
      totals.output += output;
      totals.cacheRead += cacheRead;
      totals.cacheCreation += cacheCreation;
      if (turn) {
        turn.input += input;
        turn.output += output;
        turn.cacheRead += cacheRead;
        turn.cacheCreation += cacheCreation;
      }
      mainContextLength = input + output + cacheRead + cacheCreation;
    } else if (entry.type === 'context.apply_compaction') {
      compactCount++;
      const tokensBefore = (entry as KimiCompactionRecord).tokensBefore;
      if (tokensBefore !== undefined) compactPreContextLength = tokensBefore;
    } else if (isTurnPrompt(entry)) {
      turn = emptyKimiTotals();
    }
  }
  return { totals, turn, mainContextLength, compactCount, compactPreContextLength, hasUsageRecord };
}

interface KimiSubagentUsageScan {
  totals: KimiUsageTotals;
  hasUsageRecord: boolean;
}

function scanKimiSubagentUsage(agentsDir: string): KimiSubagentUsageScan {
  const totals = emptyKimiTotals();
  let hasUsageRecord = false;
  try {
    for (const dirent of fs.readdirSync(agentsDir, { withFileTypes: true })) {
      if (!dirent.isDirectory() || dirent.name === 'main') continue;
      const subWirePath = path.join(agentsDir, dirent.name, 'wire.jsonl');
      if (!fs.existsSync(subWirePath)) continue;
      for (const subLine of readJsonlLines(subWirePath)) {
        try {
          const entry = JSON.parse(subLine) as KimiJsonlEntry;
          if (!isUsageRecord(entry)) continue;
          hasUsageRecord = true;
          totals.input += entry.usage?.inputOther ?? 0;
          totals.output += entry.usage?.output ?? 0;
          totals.cacheRead += entry.usage?.inputCacheRead ?? 0;
          totals.cacheCreation += entry.usage?.inputCacheCreation ?? 0;
        } catch {
          // Skip malformed lines.
        }
      }
    }
  } catch {
    // Subagent usage is best-effort.
  }
  return { totals, hasUsageRecord };
}

function assembleKimiUsage(main: KimiWireUsageScan, sub: KimiSubagentUsageScan): AgentSessionUsage {
  const totals: KimiUsageTotals = {
    input: main.totals.input + sub.totals.input,
    output: main.totals.output + sub.totals.output,
    cacheRead: main.totals.cacheRead + sub.totals.cacheRead,
    cacheCreation: main.totals.cacheCreation + sub.totals.cacheCreation,
  };
  const flow = main.turn ?? totals;
  return {
    inputTokens: flow.input,
    outputTokens: flow.output,
    contextLength: main.mainContextLength,
    cacheReadTokens: flow.cacheRead > 0 ? flow.cacheRead : 0,
    cacheCreationTokens: flow.cacheCreation > 0 ? flow.cacheCreation : 0,
    totalTokens: flow.input + flow.output + flow.cacheRead + flow.cacheCreation,
    ...cumulativeUsageFields(totals),
    compactCount: main.compactCount,
    ...(main.compactPreContextLength !== undefined
      ? { compactPreContextLength: main.compactPreContextLength }
      : {}),
  };
}

interface KimiEventScan {
  events: AgentSessionContentEvent[];
  displayTitle: string | undefined;
}

function scanKimiEvents(lines: readonly string[]): KimiEventScan {
  const events: AgentSessionContentEvent[] = [];
  let displayTitle: string | undefined;
  for (const line of lines) {
    let entry: KimiJsonlEntry;
    try {
      entry = JSON.parse(line) as KimiJsonlEntry;
    } catch {
      continue;
    }
    if (isTurnPrompt(entry)) {
      if (entry.input?.length > 0) displayTitle = entry.input[0].text;
      continue;
    }
    if (!isAppendLoopEvent(entry)) continue;
    const evt = entry.event;
    if (evt.type === 'content.part' && evt.part?.type === 'text' && evt.part.text) {
      events.push({ type: 'text', content: evt.part.text });
    } else if (evt.type === 'tool.call' && evt.name) {
      events.push({
        type: 'tool_use',
        content: `${evt.name}(${truncateToolInput(JSON.stringify(evt.args ?? {}))})`,
      });
    } else if (evt.type === 'tool.result') {
      events.push({
        type: 'tool_result',
        content: truncateUtf8(
          evt.result?.output ?? `[tool result for ${evt.toolCallId}]`,
          TOOL_RESULT_MAX_BYTES,
        ),
      });
    }
  }
  return { events, displayTitle };
}

function logKimiRealpathFailure(cwd: string, err: unknown): void {
  logNonEnoentDebug(
    err,
    (m) => `[kimi-session-reader] realpath ${cwd} failed, using the path as given: ${m}`,
  );
}

interface KimiStateRead {
  state: KimiSessionState | null;
  stateParsed: boolean;
}

function readKimiState(sessionDir: string, sessionId: string): KimiStateRead {
  const statePath = path.join(sessionDir, 'state.json');
  if (!fs.existsSync(statePath)) return { state: null, stateParsed: false };
  try {
    return {
      state: JSON.parse(fs.readFileSync(statePath, 'utf-8')) as KimiSessionState,
      stateParsed: true,
    };
  } catch (err) {
    getLogger().debug(
      `[kimi-session-reader] corrupt state.json skipped session=${sessionId}: ${
        (err as Error)?.message ?? String(err)
      }`,
    );
    return { state: null, stateParsed: false };
  }
}

function resolveKimiEntryWorkDir(
  entry: KimiSessionIndexEntry,
  read: KimiStateRead,
): string | undefined {
  return entry.workDir || (read.stateParsed && read.state ? extractWorkDir(read.state) : undefined);
}

function extractLastPromptFromWire(wirePath: string): string | undefined {
  try {
    if (!fs.existsSync(wirePath)) return undefined;
    let lastPrompt: string | undefined;
    for (const line of readLastNJsonlLines(wirePath, 50)) {
      try {
        const entry = JSON.parse(line) as KimiJsonlEntry;
        if (isTurnPrompt(entry) && entry.input?.length > 0) lastPrompt = entry.input[0].text;
      } catch {
        // Skip malformed lines.
      }
    }
    return lastPrompt?.substring(0, 200);
  } catch {
    return undefined;
  }
}

function kimiSessionSummary(sessionDir: string, read: KimiStateRead): string {
  let summary = 'New Session';
  if (read.stateParsed && read.state) {
    summary = read.state.title || read.state.lastPrompt || '';
  }
  if (!summary) {
    summary =
      extractLastPromptFromWire(path.join(sessionDir, 'agents', 'main', 'wire.jsonl')) ??
      'New Session';
  }
  return summary;
}

function kimiSessionMtime(sessionDir: string): number | null {
  const wirePath = path.join(sessionDir, 'agents', 'main', 'wire.jsonl');
  try {
    return fs.statSync(wirePath).mtimeMs;
  } catch {
    try {
      return fs.statSync(sessionDir).mtimeMs;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        getLogger().warn(
          `[kimi-session-reader] cannot stat ${sessionDir}: ${
            (err as Error)?.message ?? String(err)
          }`,
        );
      }
      return null;
    }
  }
}

function collectKimiSession(entry: KimiSessionIndexEntry, realCwd: string): AgentSession | null {
  const read = readKimiState(entry.sessionDir, entry.sessionId);
  const entryWorkDir = resolveKimiEntryWorkDir(entry, read);
  if (entryWorkDir === undefined || !sameStoredPath(entryWorkDir, realCwd)) return null;
  const summary = kimiSessionSummary(entry.sessionDir, read);
  const mtime = kimiSessionMtime(entry.sessionDir);
  return mtime === null ? null : { sessionId: entry.sessionId, summary, mtime };
}

export class KimiSessionReader implements AgentSessionReader {
  readonly kimiDir: string;

  constructor(kimiDir?: string) {
    this.kimiDir = kimiDir ?? defaultKimiDir();
  }

  private scanSessionIndex(): KimiSessionIndexEntry[] {
    const indexPath = path.join(this.kimiDir, 'session_index.jsonl');
    if (!fs.existsSync(indexPath)) return [];
    const entries: KimiSessionIndexEntry[] = [];
    for (const line of readJsonlLines(indexPath)) {
      try {
        entries.push(JSON.parse(line) as KimiSessionIndexEntry);
      } catch {
        // Skip malformed lines.
      }
    }
    return entries;
  }

  private findSessionIndexEntry(sessionId: string): KimiSessionIndexEntry | undefined {
    return this.scanSessionIndex().find((entry) => entry.sessionId === sessionId);
  }

  listSessions(
    cwd: string,
    opts?: { limit?: number; offset?: number },
  ): { sessions: AgentSession[]; total: number } {
    try {
      const realCwd = safeRealpath(cwd, logKimiRealpathFailure.bind(null, cwd));
      const sessions = this.scanSessionIndex()
        .map((entry) => collectKimiSession(entry, realCwd))
        .filter((row): row is AgentSession => row !== null);
      sortByRecencyDesc(
        sessions,
        (row) => row.mtime,
        (row) => row.sessionId,
      );
      const { items, total } = paginate(sessions, opts ?? {});
      return { sessions: items, total };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return { sessions: [], total: 0 };
      }
      throwSessionListError('kimi', error);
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
    const wirePath = this.resolveSessionWirePath(sessionId, cwd);
    if (wirePath === null) return { events: [] };
    try {
      const lines = Array.from(readJsonlLines(wirePath));
      const { events, displayTitle } = scanKimiEvents(lines);
      const mainUsage = scanKimiUsage(lines);
      const subUsage = scanKimiSubagentUsage(path.dirname(path.dirname(wirePath)));
      return {
        events: capEvents(events, opts?.maxEvents),
        usage:
          mainUsage.hasUsageRecord || subUsage.hasUsageRecord
            ? assembleKimiUsage(mainUsage, subUsage)
            : undefined,
        displayTitle,
      };
    } catch (error) {
      getLogger().error(`[kimi-session-reader] readSessionContent error: ${error}`);
      return { events: [], error: `kimi 会话读取失败: ${(error as Error).message}` };
    }
  }

  readCompactionRecords(sessionId: string, cwd: string): KimiCompactionRecord[] {
    const wirePath = this.resolveSessionWirePath(sessionId, cwd);
    if (wirePath === null) return [];
    const records: KimiCompactionRecord[] = [];
    try {
      for (const line of readJsonlLines(wirePath)) {
        const record = parseCompactionLine(line);
        if (record) records.push(record);
      }
    } catch (error) {
      getLogger().error(`[kimi-session-reader] readCompactionRecords error: ${error}`);
      return [];
    }
    return records;
  }

  createCompactionRecordTracker(
    sessionId: string,
    cwd: string,
  ): KimiCompactionRecordTracker | null {
    const wirePath = this.resolveSessionWirePath(sessionId, cwd);
    if (wirePath === null) return null;
    let offset = 0;
    let primed = false;
    const records: KimiCompactionRecord[] = [];
    return {
      records(): KimiCompactionRecord[] {
        try {
          const size = fs.statSync(wirePath).size;
          if (!primed || size < offset) {
            records.length = 0;
            offset = 0;
            primed = true;
          }
          offset = appendCompactionRecordsFrom(wirePath, offset, records);
        } catch (error) {
          getLogger().error(`[kimi-session-reader] compaction tracker error: ${error}`);
        }
        return records;
      },
    };
  }

  readCompactionState(
    sessionId: string,
    cwd: string,
  ): { inFlight: boolean; inFlightSince?: number; records: KimiCompactionRecord[] } {
    const records = [...this.readCompactionRecords(sessionId, cwd)].sort((a, b) => a.time - b.time);
    let pendingBeginAt: number | undefined;
    for (const record of records) {
      if (isCompactionBegin(record)) pendingBeginAt = record.time;
      else pendingBeginAt = undefined;
    }
    return {
      inFlight: pendingBeginAt !== undefined,
      ...(pendingBeginAt !== undefined ? { inFlightSince: pendingBeginAt } : {}),
      records,
    };
  }

  private verifySessionCwd(sessionId: string, cwd: string): { sessionDir: string } | null {
    const indexEntry = this.findSessionIndexEntry(sessionId);
    const sessionDir = indexEntry?.sessionDir ?? null;
    if (!sessionDir) return null;
    let realCwd: string;
    try {
      realCwd = fs.realpathSync(cwd);
    } catch {
      getLogger().warn(
        `[kimi-session-reader] fs.realpathSync failed for cwd=${cwd} (session ${sessionId}), returning empty`,
      );
      return null;
    }
    let cwdGuardPassed = false;
    const statePath = path.join(sessionDir, 'state.json');
    try {
      if (fs.existsSync(statePath)) {
        const state = JSON.parse(fs.readFileSync(statePath, 'utf-8')) as KimiSessionState;
        const guardResult = checkCwdGuard(state, realCwd);
        if (guardResult === 'failed') return null;
        if (guardResult === 'verified') cwdGuardPassed = true;
        else {
          getLogger().warn(
            `[kimi-session-reader] state.json has no workDir/cwd field for session ${sessionId}, falling back to index workDir`,
          );
        }
      }
    } catch {
      getLogger().warn(
        `[kimi-session-reader] state.json parse failed for session ${sessionId}, falling back to index workDir`,
      );
    }
    if (!cwdGuardPassed) {
      const indexWorkDir = indexEntry?.workDir;
      if (indexWorkDir && !sameStoredPath(indexWorkDir, realCwd)) return null;
      if (!indexWorkDir) {
        getLogger().warn(
          `[kimi-session-reader] no cwd source (state.json + index) for session ${sessionId}, rejecting (fail-closed)`,
        );
        return null;
      }
    }
    return { sessionDir };
  }

  private resolveSessionWirePath(sessionId: string, cwd: string): string | null {
    const verified = this.verifySessionCwd(sessionId, cwd);
    if (!verified) return null;
    const wirePath = path.join(verified.sessionDir, 'agents', 'main', 'wire.jsonl');
    return fs.existsSync(wirePath) ? wirePath : null;
  }

  isSessionActive(sessionId: string, cwd: string): boolean {
    const verified = this.verifySessionCwd(sessionId, cwd);
    if (!verified) return false;
    const wirePath = path.join(verified.sessionDir, 'agents', 'main', 'wire.jsonl');
    if (!fs.existsSync(wirePath)) return false;
    try {
      const stat = fs.statSync(wirePath);
      if (isStale(stat.mtimeMs, Date.now())) return false;
      const lines = readLastNJsonlLines(wirePath, LOOP_EVENT_SCAN_LIMIT);
      return lines.length > 0 && !lastLoopEventIsStepEnd(lines);
    } catch (err) {
      getLogger().debug('[kimi-session-reader] isSessionActive failed:', err);
      return false;
    }
  }
}
