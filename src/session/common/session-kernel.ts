/** Shared JSONL session kernel. */
import fs from 'node:fs';
import path from 'node:path';
import type {
  AgentSession,
  AgentSessionContentEvent,
  AgentSessionReader,
  AgentSessionUsage,
  SessionContent,
} from '../../session-contract.js';
import { TtlCache } from '../../common/ttl-cache.js';
import { getLogger } from '../../logger/index.js';
import { isStale } from './constants.js';
import { paginate } from './pagination.js';
import { newestOf } from './recency.js';
import { throwSessionListError } from './throw-session-list-error.js';
import { scanJsonlOnce, scanTailEvents, tailOffsetAfter } from './two-pass.js';
import {
  UsageAccumulator,
  contextWindowOccupancy,
  cumulativeUsageFields,
} from './usage-accumulator.js';

export interface UsageSample {
  input: number;
  output: number;
  cacheRead: number;
  cacheCreation: number;
  /** Agent-declared total; when absent the parts are used by the kernel. */
  total?: number;
}

/** One raw JSONL line, normalized to the vocabulary the kernel understands. */
export interface ParsedSessionLine {
  /**
   * Real user prompt: starts a new usage turn and is a display-title
   * candidate. Tool results / injections must not set this.
   */
  user?: { text?: string; timestamp?: string } | true;
  /** Move the display tail to the line AFTER this one. */
  tail?: true;
  /** Usage sample(s) carried by this line. */
  usage?: UsageSample | UsageSample[];
  /** Renderable events for the tail pass. */
  events?: AgentSessionContentEvent[];
  compact?: true | { postTokens?: number };
  aiTitle?: string;
  recap?: string;
  /** Update the "most recent input" title candidate (may not start a turn). */
  titleText?: string;
  /** Fill the first-title fallback if it is still empty. */
  firstText?: string;
  /** Last assistant text, used by summary readers. */
  assistantText?: string;
}

export interface SessionFileRef {
  sessionId: string;
  file: string;
  mtime: number;
  summary: string;
  title?: string;
}

export interface SessionScanState {
  readonly cumulative: UsageAccumulator;
  records: UsageRecord[];
  last?: UsageSample;
  turnSeq: number;
  turnTotals: UsageSample;
  turnDeclaredTotal: number;
  tailOffset: number;
  lastUserText?: string;
  firstText?: string;
  lastAssistantText?: string;
  aiTitle?: string;
  recap?: string;
  compactCount: number;
  lastCompactPostTokens: number;
}

export interface SessionKernelSpec {
  agent: string;
  /** Candidate refs for cwd; the kernel owns sorting/pagination/caching. */
  refs(cwd: string): SessionFileRef[];
  /** Resolve the file for a session id, or null when it does not belong here. */
  fileFor(sessionId: string, cwd: string): string | null;
  /** Map one raw JSONL object to the kernel vocabulary. */
  parse(obj: Record<string, unknown>): ParsedSessionLine | null;
  /** Merge usage rows that share a key (Claude: streaming message id). */
  usageKey?(obj: Record<string, unknown>): string | undefined;
  mergeUsage?(prev: UsageSample, next: UsageSample): UsageSample;
  /** Post-process the generic usage snapshot (agent-specific zero/undefined rules). */
  finalizeUsage?(usage: AgentSessionUsage, state: SessionScanState): AgentSessionUsage;
  /** Post-process the whole content (CodeBuddy usage-log override). */
  finalizeContent?(
    content: SessionContent,
    ctx: { sessionId: string; cwd: string; state: SessionScanState },
  ): SessionContent;
  /** Display-title precedence; default aiTitle → last user → first fallback. */
  title?(state: SessionScanState): string | undefined;
  /** Active override; undefined falls back to the mtime freshness check. */
  active?(file: string, mtimeMs: number): boolean | undefined;
  /** Observability hook for a failed active-check stat. */
  statError?(file: string, err: unknown): void;
  /** Cwd guard for direct file lookups. */
  belongs?(file: string, cwd: string): boolean;
  cacheTtlMs?: number;
  /** Shared ref cache (module-level caches keep their previous lifetime). */
  refCache?: TtlCache<string, SessionFileRef[]>;
}

export interface UsageRecord {
  sample: UsageSample;
  turn: number;
  order: number;
}

function emptySample(): UsageSample {
  return { input: 0, output: 0, cacheRead: 0, cacheCreation: 0, total: 0 };
}

function addInto(target: UsageSample, sample: UsageSample): void {
  target.input += sample.input;
  target.output += sample.output;
  target.cacheRead += sample.cacheRead;
  target.cacheCreation += sample.cacheCreation;
  target.total = (target.total ?? 0) + (sample.total ?? 0);
}

function sumRecords(records: readonly UsageRecord[]): UsageSample {
  const total = emptySample();
  for (const record of records) addInto(total, record.sample);
  return total;
}

function emptyState(): SessionScanState {
  return {
    cumulative: new UsageAccumulator(),
    records: [],
    turnSeq: 0,
    turnTotals: emptySample(),
    turnDeclaredTotal: 0,
    tailOffset: -1,
    compactCount: 0,
    lastCompactPostTokens: 0,
  };
}

/** Pass 1: stream the file and collect turns, usage, titles and the tail offset. */
export function scanSessionFile(
  file: string,
  spec: SessionKernelSpec,
): { state: SessionScanState; error?: string } {
  const state = emptyState();
  const byKey = new Map<string, UsageRecord>();
  let order = 0;

  const scanned = scanJsonlOnce(file, (obj, line, offset) => {
    const parsed = spec.parse(obj);
    if (!parsed) return;

    if (parsed.tail || parsed.user) {
      state.tailOffset = tailOffsetAfter(line, offset);
    }
    if (parsed.user) {
      state.turnSeq++;
      const text = typeof parsed.user === 'object' ? parsed.user.text : undefined;
      if (text !== undefined) {
        state.lastUserText = text;
      }
    }
    if (parsed.titleText !== undefined) {
      state.lastUserText = parsed.titleText;
    }
    if (parsed.firstText !== undefined && state.firstText === undefined) {
      state.firstText = parsed.firstText;
    }
    if (parsed.compact) {
      state.compactCount++;
      if (typeof parsed.compact === 'object' && parsed.compact.postTokens !== undefined) {
        state.lastCompactPostTokens = parsed.compact.postTokens;
      }
    }
    if (parsed.aiTitle !== undefined) state.aiTitle = parsed.aiTitle;
    if (parsed.recap !== undefined) state.recap = parsed.recap;
    if (parsed.assistantText !== undefined) state.lastAssistantText = parsed.assistantText;

    const samples =
      parsed.usage === undefined ? [] : Array.isArray(parsed.usage) ? parsed.usage : [parsed.usage];
    if (samples.length === 0) return;

    const key = spec.usageKey?.(obj);
    for (const sample of samples) {
      if (key !== undefined) {
        const existing = byKey.get(key);
        if (existing) {
          existing.sample = spec.mergeUsage ? spec.mergeUsage(existing.sample, sample) : sample;
          continue;
        }
        byKey.set(key, { sample, turn: state.turnSeq, order: order++ });
      } else {
        const seq = order++;
        byKey.set(`#${seq}`, { sample, turn: state.turnSeq, order: seq });
      }
    }
  });

  state.records = [...byKey.values()];
  for (const record of state.records) state.cumulative.add(record.sample);
  state.last = state.records.at(-1)?.sample;
  if (state.turnSeq > 0) {
    const turnRecords = state.records.filter((record) => record.turn === state.turnSeq);
    state.turnTotals = sumRecords(turnRecords);
  } else if (state.last) {
    state.turnTotals = { ...state.last };
  }
  state.turnDeclaredTotal =
    state.turnSeq === 0
      ? (state.last?.total ?? 0)
      : state.records
          .filter((record) => record.turn === state.turnSeq)
          .reduce((sum, record) => sum + (record.sample.total ?? 0), 0);

  return scanned ? { state } : { state, error: `读取会话文件失败: ${file}` };
}

/** Assemble the unified usage snapshot from a completed scan. */
export function buildSessionUsage(
  state: SessionScanState,
  spec: SessionKernelSpec,
): AgentSessionUsage | undefined {
  const totals = state.cumulative.totals;
  if (totals.input + totals.output + totals.cacheRead + totals.cacheCreation === 0) {
    return undefined;
  }
  const turn = state.turnTotals;
  const last = state.last;
  const parts = turn.input + turn.output + turn.cacheRead + turn.cacheCreation;
  const usage: AgentSessionUsage = {
    inputTokens: turn.input,
    outputTokens: turn.output,
    contextLength: last ? contextWindowOccupancy(last) : 0,
    compactCount: state.compactCount > 0 ? state.compactCount : undefined,
    cacheReadTokens: turn.cacheRead > 0 ? turn.cacheRead : undefined,
    cacheCreationTokens: turn.cacheCreation > 0 ? turn.cacheCreation : undefined,
    totalTokens: parts > 0 ? parts : undefined,
    ...cumulativeUsageFields(totals),
  };
  return spec.finalizeUsage ? spec.finalizeUsage(usage, state) : usage;
}

/** `readdir → stat → cwd guard → summary` shared by flat `<cwd>/<id>.jsonl` layouts. */
export function collectSessionFiles(opts: {
  agent: string;
  dir: string;
  id(file: string): string;
  summary(file: string): string;
  belongs?(file: string): boolean;
  extensions?: readonly string[];
}): SessionFileRef[] {
  const extensions = opts.extensions ?? ['.jsonl'];
  let entries: string[];
  try {
    entries = fs.readdirSync(opts.dir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throwSessionListError(opts.agent, err);
  }

  const refs: SessionFileRef[] = [];
  for (const entry of entries) {
    if (!extensions.some((extension) => entry.endsWith(extension))) continue;
    const file = path.join(opts.dir, entry);
    let mtime: number;
    try {
      mtime = fs.statSync(file).mtimeMs;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        getLogger().debug(
          `[${opts.agent}-session-reader] stat ${file} failed: ${(err as Error).message}`,
        );
      }
      continue;
    }
    if (opts.belongs && !opts.belongs(file)) continue;
    let summary: string;
    try {
      summary = opts.summary(file);
    } catch (err) {
      getLogger().debug(
        `[${opts.agent}-session-reader] skipped ${file}: ${(err as Error).message}`,
      );
      continue;
    }
    refs.push({ sessionId: opts.id(file), file, mtime, summary });
  }

  refs.sort((a, b) => b.mtime - a.mtime || a.sessionId.localeCompare(b.sessionId));
  return refs;
}

/** AgentSessionReader backed by a JSONL schema. */
export class SessionKernel implements AgentSessionReader {
  private readonly cache: TtlCache<string, SessionFileRef[]>;

  constructor(private readonly spec: SessionKernelSpec) {
    this.cache =
      spec.refCache ?? new TtlCache<string, SessionFileRef[]>(spec.cacheTtlMs ?? 5_000, 64);
  }

  listSessions(
    cwd: string,
    opts?: { limit?: number; offset?: number },
  ): { sessions: AgentSession[]; total: number } {
    let refs = this.cache.get(cwd);
    if (!refs) {
      refs = this.spec.refs(cwd);
      this.cache.set(cwd, refs);
    }
    const { items, total } = paginate(refs, opts ?? {});
    return {
      sessions: items.map((ref) => ({
        sessionId: ref.sessionId,
        summary: ref.summary,
        mtime: ref.mtime,
        ...(ref.title ? { title: ref.title } : {}),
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
    const file = this.resolve(sessionId, cwd);
    if (!file) return { events: [] };

    const scan = scanSessionFile(file, this.spec);
    if (scan.error) return { events: [], error: scan.error };

    const state = scan.state;
    const events = scanTailEvents(
      file,
      state.tailOffset,
      (obj) => this.spec.parse(obj)?.events ?? null,
      opts?.maxEvents,
    );
    const displayTitle =
      this.spec.title?.(state) ?? state.aiTitle ?? state.lastUserText ?? state.firstText;

    const content: SessionContent = {
      events,
      usage: buildSessionUsage(state, this.spec),
      aiTitle: state.aiTitle,
      recap: state.recap,
      displayTitle,
    };
    return this.spec.finalizeContent
      ? this.spec.finalizeContent(content, { sessionId, cwd, state })
      : content;
  }

  isSessionActive(sessionId: string, cwd: string): boolean {
    const file = this.resolve(sessionId, cwd);
    if (!file) return false;
    let mtimeMs: number;
    try {
      mtimeMs = fs.statSync(file).mtimeMs;
    } catch (err) {
      this.spec.statError?.(file, err);
      return false;
    }
    const override = this.spec.active?.(file, mtimeMs);
    return override !== undefined ? override : !isStale(mtimeMs);
  }

  private resolve(sessionId: string, cwd: string): string | null {
    const file = this.spec.fileFor(sessionId, cwd);
    if (!file) return null;
    if (this.spec.belongs && !this.spec.belongs(file, cwd)) return null;
    return file;
  }
}
