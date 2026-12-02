/**
 * OpencodeSessionReader: CLI-based session reader using `opencode session list`
 * and `opencode session export` (v2) / `opencode export` (v1).
 *
 * Design:
 * - Uses official CLI commands instead of HTTP API.
 * - `opencode session list --format json` returns sessions with `directory` field (first-class citizen).
 * - `opencode session export <sessionID>` (v2) or `opencode export <sessionID>`
 *   (v1) returns full session content.
 * - Independent of runner (no setRunner circular dependency).
 *
 * Key features:
 * - listSessions: filter by directory field (the canonical session metadata).
 * - readSessionContent: extract catch-up tail from export messages.
 * - isSessionActive: use `updated` timestamp with 1 hour stale window.
 * - Simple memory cache with TTL.
 */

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
  /** Path to the opencode binary. Defaults to `opencode`. */
  binary?: string;
  /** Cache TTL for session list (ms). Default: 10_000. */
  cacheTtlMs?: number;
  /**
   * Override the raw export capture (returns the JSON string).
   * Default routes stdout to a temp file fd to bypass opencode's ~128KB pipe
   * truncation on large sessions. Injectable for testing.
   */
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

/** v1 export 单条消息（外部 JSON 契约，导出供扫描累积器单测构造）。 */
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
    /** v1 export shape. */
    directory?: string;
    /** v2 export shape. */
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

/**
 * v2 `session export` messages are flattened: `{type, text, content}` rather
 * than v1's `{info, parts}` envelope. Keep the v2 types local to this reader —
 * they are an external JSON contract, not an internal model.
 */
/** v2 export 单条消息（外部 JSON 契约，导出供扫描累积器单测构造）。 */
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

/** v2 CLI defaults `session list` to 100 entries; keep the reader's historical
 *  "all sessions in this cwd" contract by asking for a high explicit limit. */
const MAX_SESSION_LIST_COUNT = 10_000;

function isV2Export(data: OpencodeExportData | OpencodeV2ExportData): data is OpencodeV2ExportData {
  if (data.info && 'location' in data.info) return true;
  const messages = (data as { messages?: unknown }).messages;
  if (!Array.isArray(messages)) return false;
  return messages.some(
    (m) =>
      m !== null &&
      typeof m === 'object' &&
      typeof (m as { type?: unknown }).type === 'string' &&
      !('info' in (m as object)),
  );
}

/** v1 stores the cwd at `info.directory`; v2 moved it under `info.location`. */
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

/** v2 export tool state carries results in `content[]` (text parts) or
 *  `error.message`; `result` is model/tool-specific and only used as a
 *  last-resort string. */
function v2ToolOutput(state: OpencodeV2ContentPart['state']): string | undefined {
  if (!state) return undefined;
  const texts: string[] = [];
  for (const item of Array.isArray(state.content) ? state.content : []) {
    if (typeof item?.text === 'string') {
      texts.push(item.text);
    } else if (item?.content?.type === 'text' && typeof item.content.text === 'string') {
      texts.push(item.content.text);
    }
  }
  if (texts.length > 0) return texts.join('\n');
  if (typeof state.error === 'string') return state.error;
  if (state.error && typeof state.error.message === 'string') return state.error.message;
  if (typeof state.result === 'string') return state.result;
  return undefined;
}

/** 一次模型请求的用量采样（v2：一条 assistant 消息 = 一次请求）。 */
interface OpencodeUsageSample {
  input: number;
  output: number;
  cacheRead: number;
  cacheCreation: number;
  /** 该次请求的声明总量：input+output+reasoning+cache（与 tokens.total 同语义）。 */
  total: number;
}

/**
 * v2 assistant 消息 → 用量采样。total 为 0 的退化消息（模型在 reasoning 中被
 * 截断）不算采样：信任它会抹掉整轮真实用量。
 */
function usageSample(msg: OpencodeV2Message | undefined): OpencodeUsageSample | undefined {
  if (msg?.type !== 'assistant' || !msg.tokens) return undefined;
  const input = msg.tokens.input ?? 0;
  const output = msg.tokens.output ?? 0;
  const cacheRead = msg.tokens.cache?.read ?? 0;
  const cacheCreation = msg.tokens.cache?.write ?? 0;
  const total = input + output + (msg.tokens.reasoning ?? 0) + cacheRead + cacheCreation;
  if (total === 0) return undefined;
  return { input, output, cacheRead, cacheCreation, total };
}

/**
 * 末个 turn 的起点（其后才是"本 run"的采样）。
 *
 * `idle` 是 opencode 自带的 turn 结束标记（真实 export 里每个 idle 前一条是
 * assistant、后一条是 user/synthetic/system）。取「最后一个其后仍有采样的 idle」：
 * - 文件以 idle 收尾（/resume 常态）时，末个 idle 之后没有采样，边界自动落到
 *   再上一个 idle，即最后那个完整 turn；
 * - 文件停在 turn 中间（run 收尾读盘）时，末个 idle 就是当前 turn 的起点。
 *
 * 老数据没有 idle：退回最后一个 turn 起跑标记（user/synthetic/system），与
 * codex/dsh「无 turn 标记则退回末条采样」的既有兜底一致。
 */
function lastTurnStartIndex(messages: OpencodeV2Message[]): number {
  let lastSample = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (usageSample(messages[i]) !== undefined) {
      lastSample = i;
      break;
    }
  }
  if (lastSample < 0) return -1;
  // 末条采样之后又出现 user：这是新 turn 的起点，但还没有采样（空 turn）。
  // 返回该 user 下标，让 flow 汇总范围为空 → 本 run = 0，而不是上一轮。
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

interface OpencodeCliResult {
  status: number | null;
  stdout?: string | Buffer;
  stderr?: string | Buffer;
  error?: Error;
}

/**
 * 把会话级累计 token 落到 usage 上（v1 export 与 v2 export 两条读取路径共用）。
 *
 * 已有 usage 就地补累计字段；没有 usage 但累计非零（例如只有 cache 计数）时，
 * 构造一条只带累计的，避免"会话有消耗却显示无 usage"。
 */
function withCumulativeUsage(
  usage: AgentSessionUsage | undefined,
  cum: {
    total: number;
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
  },
): AgentSessionUsage | undefined {
  if (usage) {
    usage.cumulativeTotalTokens = cum.total;
    usage.cumulativeInputTokens = cum.input;
    usage.cumulativeOutputTokens = cum.output;
    usage.cumulativeCacheReadTokens = cum.cacheRead;
    usage.cumulativeCacheCreationTokens = cum.cacheWrite;
    return usage;
  }
  if (!(cum.input || cum.output || cum.total || cum.cacheRead || cum.cacheWrite)) {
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
    cumulativeCacheCreationTokens: cum.cacheWrite,
  };
}

// --- readSessionContent 装配函数（纯函数：产生结果、依赖入参、不改外部状态） ---

/** flow 累计的五个字段（v1 step-finish tokens 与 v2 message tokens 同形）。 */
interface OpencodeUsageFlow {
  input: number;
  output: number;
  cacheRead: number;
  cacheCreation: number;
  total: number;
}

function emptyFlow(): OpencodeUsageFlow {
  return { input: 0, output: 0, cacheRead: 0, cacheCreation: 0, total: 0 };
}

/** v1 扫描累积器结果（纯数据）。 */
interface OpencodeV1Scan {
  /** 末条 user 消息下标（catch-up tail 起点）；整份 export 无 user 消息 = -1。 */
  lastUserIndex: number;
  /** tail 内首条 user 文本（displayTitle 首选）。 */
  tailDisplayTitle: string | undefined;
  /** tail 内最后一次非零 step-finish 采样（contextLength 水位来源）。 */
  latest: AgentSessionUsage | undefined;
  /** tail 内非零 step-finish 求和（本 run flow）。 */
  turn: OpencodeUsageFlow;
  /** 全会话 step-finish 求和（cumulative；零 total 的退化 step 字段照加）。 */
  cum: OpencodeUsageFlow;
}

/**
 * v1 扫描累积器（纯函数）：单遍扫过全部 export 消息，产出 catch-up tail 的
 * 位置（末条 user 消息）、本 run flow（tail 内非零 step-finish 求和）、末条
 * 非零采样（contextLength 水位）与全会话累计。
 *
 * 产生：OpencodeV1Scan。依赖：入参 messages。不改任何外部状态。
 *
 * 口径（勿改）：cumulative 对**所有** step-finish 逐字段求和、不设零 total
 * 门槛；turn/latest 只认 tail 内非零 total 的 step（模型在 reasoning 中被
 * 截断的退化 step 不算采样）。
 */
type OpencodeV1Part = OpencodeExportMessage['parts'][number];

/** 末条 user 消息下标（catch-up tail 起点）；无 user 消息 = -1。 */
function lastV1UserIndex(messages: OpencodeExportMessage[]): number {
  let lastUserIndex = -1;
  for (let i = 0; i < messages.length; i++) {
    if (messages[i].info.role === 'user') {
      lastUserIndex = i;
    }
  }
  return lastUserIndex;
}

type OpencodeV1Tokens = NonNullable<OpencodeV1Part['tokens']>;

/** cumulative：全会话逐字段求和，含零 total 的退化 step（字段 0 不改变和）。 */
function addV1Cumulative(tokens: OpencodeV1Tokens, cum: OpencodeUsageFlow): void {
  cum.input += tokens.input ?? 0;
  cum.output += tokens.output ?? 0;
  cum.total += tokens.total ?? 0;
  cum.cacheRead += tokens.cache?.read ?? 0;
  cum.cacheCreation += tokens.cache?.write ?? 0;
}

/** 单次非零采样：累加本 run flow 并返回 latest 快照。 */
function addV1TurnSample(tokens: OpencodeV1Tokens, turn: OpencodeUsageFlow): AgentSessionUsage {
  // ccusage-aligned: cache.write -> cacheCreationTokens.
  // contextLength = input + output + cacheRead + cacheCreation —
  // the unified context-window occupancy contract across all readers
  // (§9.21：末轮 output 已进入历史、下一 prompt 全量携带，与 compact
  // postTokens 水位同语义).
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

/**
 * 单条 step-finish part：cum 对全会话逐字段求和（含零 total 退化 step），
 * inTail 且非零 total 时把本 run flow 累加到 turn 并返回新的 latest 采样。
 */
function accumulateV1StepPart(
  part: OpencodeV1Part,
  inTail: boolean,
  turn: OpencodeUsageFlow,
  cum: OpencodeUsageFlow,
): AgentSessionUsage | undefined {
  if (part.type !== 'step-finish' || !part.tokens) return undefined;
  addV1Cumulative(part.tokens, cum);
  if (!inTail) return undefined;
  // Skip zero-total steps（模型在 reasoning 中被截断）——它们没有消耗，
  // 也不该把本次请求当成一条真实采样。
  if ((part.tokens.total ?? 0) === 0) return undefined;
  return addV1TurnSample(part.tokens, turn);
}

/** 一条 user 消息里的首个 text part（tail displayTitle 首选）。 */
function firstV1TextPart(parts: OpencodeV1Part[]): string | undefined {
  for (const part of parts) {
    if (part.type === 'text' && part.text) return part.text;
  }
  return undefined;
}

export function scanV1Messages(messages: OpencodeExportMessage[]): OpencodeV1Scan {
  // Find the last user message position (for catch-up tail).
  // messages are already parsed objects — scan directly.
  const lastUserIndex = lastV1UserIndex(messages);

  // Process messages from last user message onwards (catch-up tail)
  const startIndex = lastUserIndex >= 0 ? lastUserIndex : 0;
  const turn = emptyFlow();
  const cum = emptyFlow();
  let latest: AgentSessionUsage | undefined;
  let tailDisplayTitle: string | undefined;

  for (let i = 0; i < messages.length; i++) {
    const inTail = i >= startIndex;
    const msg = messages[i];

    // Track usage from step-finish parts. v1 没有 idle 标记，turn 边界就是
    // 末条 user 消息；同一 turn 可能有多个 step-finish（每次模型请求一条），
    // flow 要全加起来，只留末条会把多步 run 低报。
    for (const part of msg.parts) {
      const stepLatest = accumulateV1StepPart(part, inTail, turn, cum);
      if (stepLatest) latest = stepLatest;
    }

    // First user text after last user message is displayTitle
    if (inTail && !tailDisplayTitle && msg.info.role === 'user') {
      tailDisplayTitle = firstV1TextPart(msg.parts);
    }
  }

  return { lastUserIndex, tailDisplayTitle, latest, turn, cum };
}

/**
 * v1 catch-up tail 装配（纯函数）：把 [startIndex, 末尾) 的消息映射为展示
 * 事件（text / thinking / tool_use / tool_result）。tool 在同一 part 上先发
 * use（有 callID+input）再发 result（有 callID+output）。
 */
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
        events.push({
          type: 'text',
          content: part.text ?? '',
          timestamp,
        });
      } else if (part.type === 'reasoning') {
        events.push({
          type: 'thinking',
          content: part.text ?? '',
          timestamp,
        });
      } else if (part.type === 'tool') {
        // Tool use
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
        // Tool result (completed or error)
        if (part.callID && part.state?.output) {
          const isError = part.state.status === 'error';
          const rawOut = isError
            ? (part.state.error ?? part.state.output)
            : (part.state.output ?? '');
          // pre-fold pathological tool_results (e.g. a 500KB file
          // listing) via the shared truncateUtf8 primitive, reusing the
          // same …（已截断） suffix as the live renderer / card budget.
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

/** 全会话首条 user 文本（displayTitle 兜底；纯函数）。 */
function firstV1UserText(messages: OpencodeExportMessage[]): string | undefined {
  for (const msg of messages) {
    if (msg.info.role === 'user') {
      for (const part of msg.parts) {
        if (part.type === 'text' && part.text) {
          return part.text;
        }
      }
    }
  }
  return undefined;
}

/**
 * usage 装配（v1/v2 共用，同 readSessionContent 内的既有共享粒度）：
 * flow 覆盖末条采样值（contextLength 保留末条——水位不求和），再落会话累计。
 */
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
  return withCumulativeUsage(latest, {
    total: cum.total,
    input: cum.input,
    output: cum.output,
    cacheRead: cum.cacheRead,
    cacheWrite: cum.cacheCreation,
  });
}

/** v2 usage 扫描累积器结果（纯数据）。 */
interface OpencodeV2UsageScan {
  /** 末条采样（contextLength 水位来源）。 */
  latest: AgentSessionUsage | undefined;
  /** 末个 turn（末个 turn 起点之后）的采样求和（本 run flow）。 */
  turn: OpencodeUsageFlow;
  /** 全会话采样求和（cumulative）。 */
  cum: OpencodeUsageFlow;
}

/**
 * v2 扫描累积器（纯函数）：usageSample 已滤掉零 total 的退化消息；turn 边界
 * 由 lastTurnStartIndex 判定（idle / user / synthetic / system，见其注释）。
 *
 * 产生：OpencodeV2UsageScan。依赖：入参 messages。不改任何外部状态。
 */
export function scanV2Usage(messages: OpencodeV2Message[]): OpencodeV2UsageScan {
  const turn = emptyFlow();
  const cum = emptyFlow();
  let latest: AgentSessionUsage | undefined;
  // 本 turn（= 本 run）的 flow：末个 turn 内每次模型请求之和。contextLength
  // 仍取末次请求的窗口水位（水位不可求和）。只取末条会把多步 run 低报
  // （实测一条 25 请求的 run：input 20,040 显示成 543、output 10,358 显示成 1,250）。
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
      // §9.21 口径：含末轮 output（与 postTokens 水位同语义）。
      contextLength: sample.input + sample.output + sample.cacheRead + sample.cacheCreation,
      cacheReadTokens: sample.cacheRead,
      cacheCreationTokens: sample.cacheCreation,
      totalTokens: sample.total,
    };
  }

  return { latest, turn, cum };
}

/** v2 catch-up tail 装配结果（纯数据）。 */
interface OpencodeV2TailScan {
  events: AgentSessionContentEvent[];
  /** tail 内首条 user 文本；tail 无 user 文本时已回退全会话首条。 */
  displayTitle: string | undefined;
}

/**
 * v2 catch-up tail 装配（纯函数）：末条 user 消息起的消息映射为展示事件
 * （user / assistant / shell / compaction）；displayTitle 取 tail 内首条
 * user 文本，tail 无 user 文本（如附件-only）时回退全会话首条。
 */
/** v2 catch-up tail 装配的可变状态（显式传参给各命名 handler）。 */
interface V2TailState {
  events: AgentSessionContentEvent[];
  displayTitle?: string;
}

type V2TailHandler = (
  msg: OpencodeV2Message,
  timestamp: string | undefined,
  state: V2TailState,
) => void;

function v2UserHandler(
  msg: OpencodeV2Message,
  timestamp: string | undefined,
  state: V2TailState,
): void {
  if (typeof msg.text === 'string' && msg.text.length > 0) {
    if (!state.displayTitle) state.displayTitle = msg.text;
    state.events.push({ type: 'text', content: msg.text, timestamp });
  }
}

function pushV2ToolPart(
  part: OpencodeV2ContentPart,
  timestamp: string | undefined,
  state: V2TailState,
): void {
  const toolId = part.id;
  const toolName = part.name ?? '';
  const input = parseToolInput(part.state?.input);
  if (toolId) {
    state.events.push({
      type: 'tool_use',
      content: JSON.stringify({ id: toolId, name: toolName, input }),
      timestamp,
    });
  }

  const output = v2ToolOutput(part.state);
  if (toolId && output !== undefined) {
    state.events.push({
      type: 'tool_result',
      content: truncateUtf8(output, TOOL_RESULT_MAX_BYTES),
      timestamp,
    });
  }
}

function v2AssistantHandler(
  msg: OpencodeV2Message,
  timestamp: string | undefined,
  state: V2TailState,
): void {
  for (const part of Array.isArray(msg.content) ? msg.content : []) {
    if (part?.type === 'text' && typeof part.text === 'string') {
      state.events.push({ type: 'text', content: part.text, timestamp });
      continue;
    }
    if (part?.type === 'reasoning' && typeof part.text === 'string') {
      state.events.push({ type: 'thinking', content: part.text, timestamp });
      continue;
    }
    if (part?.type === 'tool') pushV2ToolPart(part, timestamp, state);
  }
}

/** User-invoked shell messages are a first-class message type in v2. */
function v2ShellHandler(
  msg: OpencodeV2Message,
  timestamp: string | undefined,
  state: V2TailState,
): void {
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
}

/** 只保留 compact summary；system/synthetic/切换类控制消息是噪声。 */
function v2CompactionHandler(
  msg: OpencodeV2Message,
  timestamp: string | undefined,
  state: V2TailState,
): void {
  if (typeof msg.summary === 'string' && msg.summary) {
    state.events.push({ type: 'text', content: msg.summary, timestamp });
  }
}

/**
 * 消息类型 → 命名 handler。用 Map 而非对象字面量 / 长串 if：
 * `constructor` / `toString` 这类外来 type 会命中 Object.prototype。
 */
const V2_TAIL_HANDLERS = new Map<string, V2TailHandler>([
  ['user', v2UserHandler],
  ['assistant', v2AssistantHandler],
  ['shell', v2ShellHandler],
  ['compaction', v2CompactionHandler],
]);

/** 全会话首条 user 文本（tail 无 user 文本时的 displayTitle 兜底）。 */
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
    const handler = V2_TAIL_HANDLERS.get(msg.type);
    if (handler) handler(msg, timestamp, state);
  }

  // If the last user message had no text (e.g. attachment-only), fall back to
  // the first human text anywhere in the session for the card title.
  if (!state.displayTitle) state.displayTitle = firstV2UserText(messages);

  return { events: state.events, displayTitle: state.displayTitle };
}

export class OpencodeSessionReader implements AgentSessionReader {
  private readonly binary: string;
  private readonly cacheTtlMs: number;
  /** opencode export 没有 compactCount；compact 收尾不应因此重试 export。 */
  readonly supportsCompactCount = false;
  /** Optional raw-export capture override (testing / alt transport). */
  private readonly captureExportOverride?: (sessionId: string) => string;
  /** cwd → 列表缓存（TTL 由 cacheTtlMs 决定）。 */
  private listCache: TtlCache<string, OpencodeSessionListEntry[]>;

  constructor(opts: OpencodeSessionReaderOptions = {}) {
    this.binary = opts.binary ?? 'opencode';
    this.cacheTtlMs = opts.cacheTtlMs ?? 10_000;
    this.listCache = new TtlCache(this.cacheTtlMs);
    this.captureExportOverride = opts.captureExport;
  }

  /**
   * List sessions in a given cwd, using directory field for matching.
   * Uses realpath for macOS /tmp -> /private/tmp compatibility.
   * Passes user cwd to execFileSync so opencode CLI returns sessions for the correct directory.
   */
  listSessions(
    cwd: string,
    opts?: { limit?: number; offset?: number },
  ): { sessions: AgentSession[]; total: number } {
    const realCwd = this.realpath(cwd);
    const entries = this.fetchSessionList(realCwd);

    // Filter by directory === realpath(cwd)
    const filtered = entries.filter((e) => samePath(e.directory, realCwd));

    // Sort by updated descending; same-updated ties use id as a deterministic
    // secondary key so CLI/list-cache rebuilds never reorder the page.
    sortByRecencyDesc(
      filtered,
      (s) => s.updated,
      (s) => s.id,
    );

    // Compute total over the full sorted set, then paginate.
    const { items, total } = paginate(filtered, opts ?? {});

    return {
      sessions: items.map((e) => ({
        sessionId: e.id,
        // CLI title 字段形状不保证恒为 string（null/缺字段时 router 的
        // s.summary.trim() 会 TypeError）——非 string 给空串（Review）。
        summary: typeof e.title === 'string' ? e.title : '',
        mtime: e.updated,
      })),
      total,
    };
  }

  /**
   * Get the newest session in a given cwd.
   */
  getNewestSession(cwd: string): AgentSession | null {
    return newestOf(this, cwd);
  }

  /**
   * Read session content: extract catch-up tail (last user message + everything after).
   *
   * 编排：定位会话文件（captureExport + parse）→ directory 精确匹配（与
   * cwd-scoped list 同口径）→ 按 export 版本分发到 v1/v2 装配。
   */
  readSessionContent(
    sessionId: string,
    cwd: string,
    opts?: { maxEvents?: number },
  ): SessionContent {
    const realCwd = this.realpath(cwd);

    // capture raw export via the injectable seam, then parse. Distinguish
    // a truly-missing session (empty capture) from a truncated/corrupt one
    // (non-empty but unparseable) so we never show the misleading "未找到" for
    // a session whose content is merely too large to pipe through stdout.
    let raw: string;
    try {
      raw = this.captureExport(sessionId);
    } catch (err) {
      getLogger().warn(`[opencode-session-reader] captureExport failed: ${err}`);
      return { events: [], error: `opencode export 失败: ${(err as Error).message}` };
    }
    const trimmed = raw?.trim() ?? '';
    if (!trimmed) {
      return { events: [] };
    }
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
      // 与 listSessions 的过滤同口径（PathKit.samePath）：export 里的 directory
      // 形态由 opencode 自行记录，裸 !== 会让会话列得出却读不出（win32 常态）
      const directory = exportDirectory(data);
      if (!directory || !samePath(directory, realCwd)) {
        return { events: [] };
      }

      if (isV2Export(data)) {
        return this.readV2SessionContent(data, opts);
      }
      return this.readV1SessionContent(data, opts);
    } catch (err) {
      getLogger().warn(`[opencode-session-reader] readSessionContent build failed: ${err}`);
      return { events: [], error: `opencode 会话装配失败: ${(err as Error).message}` };
    }
  }

  /**
   * v1 export（`{info, parts}` 信封 + step-finish 用量 part）的 catch-up tail
   * 装配：扫描累积器（scanV1Messages）出 tail 位置与本 run/累计 usage，事件
   * 装配（assembleV1TailEvents）出展示流，这里只做组装。
   */
  private readV1SessionContent(
    data: OpencodeExportData,
    opts?: { maxEvents?: number },
  ): SessionContent {
    const scan = scanV1Messages(data.messages);
    const startIndex = scan.lastUserIndex >= 0 ? scan.lastUserIndex : 0;

    return {
      // Apply maxEvents cap: keep the LAST N events (most recent), matching
      // CodexSessionReader's slice(-maxEvents). maxEvents limits the catch-up
      // tail so auto-resume cards don't load the entire session.
      events: capEvents(assembleV1TailEvents(data.messages, startIndex), opts?.maxEvents),
      usage: finalizeTurnUsage(scan.latest, scan.turn, scan.cum),
      // opencode run doesn't have background tasks
      aiTitle: data.info.title || undefined,
      // tail 无 user 文本时回退全会话首条 user 文本
      displayTitle: scan.tailDisplayTitle ?? firstV1UserText(data.messages),
    };
  }

  /**
   * v2 export: messages are flat (`type` + `text`/`content`) and assistant
   * usage lives on the message instead of a `step-finish` part. Keep this
   * mapping isolated from the v1 parser so v1 behaviour stays unchanged.
   *
   * turnStart 可能落在末条采样之后（新 turn 尚无采样）→ turn 全 0；latest
   * 仍是上一轮末条采样，contextLength 保留水位。turnStart 小于最后一个采样
   * 下标时，flow 覆盖末条值，只有 contextLength 保留末条（finalizeTurnUsage）。
   */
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

  /**
   * Check if a session is active (updated within 1 hour).
   * Passes cwd to fetchSessionList so it returns sessions for the correct directory.
   */
  isSessionActive(sessionId: string, cwd: string): boolean {
    const realCwd = this.realpath(cwd);

    try {
      const entries = this.fetchSessionList(realCwd);
      const entry = entries.find((e) => e.id === sessionId && samePath(e.directory, realCwd));
      if (!entry) return false;

      // Check if updated within STALE_MS
      return !isStale(entry.updated);
    } catch (err) {
      getLogger().debug(
        `[opencode-session-reader] isSessionActive failed session=${sessionId}: ${
          (err as Error)?.message ?? String(err)
        }`,
      );
      return false;
    }
  }
  // --- Private helpers ---

  /** realpath 归一化（public：测试直接调用，替代 as unknown as）。 */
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
    if (cached) {
      return cached;
    }

    try {
      // spawnProcessSync（cross-spawn）而非 execFileSync：opencode 是 npm 安装
      // 的 .cmd 垫片，win32 上 execFileSync 不做 PATHEXT 解析会直接 ENOENT，
      // 会话列表永远为空；cross-spawn 走与 runner spawn 相同的垫片执行路径
      // （posix 为 child_process.spawnSync 直通，行为不变）。
      // Pass cwd to the CLI so opencode returns sessions for the correct directory.
      //
      // v2 runs CLI commands through a shared daemon and defaults the list to
      // 100 entries. `--standalone` keeps this read-only path independent from
      // the user's daemon state; `--max-count` preserves the reader's "all
      // sessions in this cwd" contract. v1 accepts the same list/flags but not
      // `--standalone`, so a failed first attempt falls back to the bare form.
      const listOpts = {
        encoding: 'utf-8',
        timeout: 10000,
        // default maxBuffer is 1MiB — a large session list (>1MiB JSON)
        // throws ENOBUFS, which the catch below silently turns into [] and the
        // user sees "no sessions" even though the CLI returned healthy data.
        maxBuffer: 64 * 1024 * 1024,
        cwd: realCwd, // Key fix: pass user cwd to CLI
        windowsHide: true, // opencode 是 npm .cmd 垫片：不隐藏会闪 cmd.exe 控制台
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
      // `--standalone` is v2-only and can also fail if the private server is
      // temporarily unavailable. Retry once without it: this is the exact v1
      // command shape and also uses the shared daemon on v2.
      if (res.error || res.status !== 0) {
        res = spawnProcessSync(this.binary, v1Args, listOpts) as OpencodeCliResult;
      }
      if (res.error) {
        const enoent = (res.error as NodeJS.ErrnoException).code === 'ENOENT';
        if (enoent) return [];
        throw res.error;
      }
      if (res.status !== 0) {
        const stderr = String(res.stderr ?? '').trim();
        throw new Error(`exit ${res.status}${stderr ? `: ${stderr}` : ''}`);
      }
      const output = String(res.stdout ?? '').trim();
      // CLI returns empty string when no sessions exist - treat as empty array
      if (!output) {
        return [];
      }
      const data = JSON.parse(output) as OpencodeSessionListEntry[];

      // Update cache keyed by cwd
      this.listCache.set(realCwd, data);

      return data;
    } catch (err) {
      // 区分「读取失败」与「真空/陈旧 cwd」。
      // - ENOENT（cwd 已删除或 binary 缺失）：沿用既有契约返回 []——/resume 对
      //   陈旧 cwd 保持优雅（sessions.test.ts「Stale-cwd coverage gap」+ round10
      //   探针的跨 reader 空目录不变量都钉死此行为）。
      // - 其余失败（exit≠0 / ENOBUFS / JSON 解析错误）：上抛可诊断错误，router
      //   显示「读取失败」——静默 [] 会让用户误以为没有 session，与真空不可区分。
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return [];
      }
      throwSessionListError('opencode', err);
    }
  }

  /**
   * Capture raw export output (JSON string). Injectable
   * via the constructor; the default routes stdout to a temp file fd to bypass
   * opencode's ~128KB pipe truncation on large sessions.
   */
  /** 导出会话内容（public：测试直接调用，替代 as unknown as）。 */
  captureExport(sessionId: string): string {
    if (this.captureExportOverride) return this.captureExportOverride(sessionId);
    return this.captureExportViaFileFd(sessionId);
  }

  /**
   * default transport: run the version-appropriate export command with stdout
   * pointed at a
   * regular-file fd (NOT a pipe). opencode truncates piped stdout at ~128KB for
   * large sessions (huge tool_results), breaking JSON.parse; a file fd receives
   * the full output (verified: 1.3MB parses OK). spawnProcessSync returns null
   * stdout when it is redirected to a file fd, so we read the file instead.
   */
  private captureExportViaFileFd(sessionId: string): string {
    // sessionId 经 path.basename 净化：它来自用户 /resume <id> 输入或畸形 CLI
    // 数据，含 / 或 .. 时 path.join 会归一化出 tmpdir 之外的路径（写入内容为
    // CLI stdout，可能截断/覆盖目标文件）。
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
        // stderr is piped here; without maxBuffer a chatty CLI (>1MiB
        // stderr) would throw ENOBUFS and lose the export. Keep the default
        // stdout file-fd transport unaffected by raising the pipe cap.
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

      // v2 moved export under `session`; v1 only has the top-level command.
      let res = run(['session', 'export', '--standalone', sessionId]);
      if (res.error || res.status !== 0) {
        // v2 without a private server may still work through the shared
        // daemon; on v1 this is another unknown-subcommand response.
        res = run(['session', 'export', sessionId]);
      }
      // Last resort: v1's top-level command. Skip only when the server has
      // already told us the session does not exist (a syntax fallback cannot
      // help and would only add another spawn).
      if ((res.error || res.status !== 0) && !/Session not found/i.test(String(res.stderr ?? ''))) {
        res = run(['export', sessionId]);
      }
      if (res.error) {
        throw res.error;
      }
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
