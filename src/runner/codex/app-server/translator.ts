/**
 * CodexAppServerTranslator: translates protocol notifications and server
 * requests into AgentEvents.
 *
 * The translator is stateful per turn — it tracks the current turn's state,
 * accumulates deltas, and synthesizes the final ResultEvent when the turn
 * completes. Method names and parameter shapes follow the real Codex
 * app-server v2 protocol (see protocol-types.ts).
 */

import type {
  AgentEvent,
  FinalAnswerEvent,
  TokenUsage,
  ToolHint,
  TurnStartedEvent,
  TurnDiffEvent,
} from '../../types.js';
import type {
  ApprovalView,
  ApprovalRequestedEvent,
  ApprovalResolvedEvent,
  ApprovalViewUpdatedEvent,
  UserQuestion,
} from '../../types.js';
import { makeQuestionApprovalEvent } from '../../question-common.js';
import { renderPlanMarkdown } from '../../common/acp/base-translator.js';
import {
  NotificationMethod,
  ServerRequestMethod,
  type AgentMessageDeltaNotification,
  type ReasoningSummaryTextDeltaNotification,
  type ReasoningTextDeltaNotification,
  type CommandExecutionOutputDeltaNotification,
  type PlanDeltaNotification,
  type TurnCompletedNotification,
  type TurnStartedNotification,
  type ItemCompletedNotification,
  type ThreadTokenUsageUpdatedNotification,
  type ErrorNotification,
  type ServerRequestResolvedNotification,
  type ItemStartedNotification,
  type CommandExecutionRequestApprovalParams,
  type FileChangeRequestApprovalParams,
  type PermissionsRequestApprovalParams,
  type ToolRequestUserInputParams,
  type ToolRequestUserInputQuestion,
  type RequestPermissionProfile,
  type FileUpdateChange,
  type FileUpdateChangeKind,
  type CommandExecutionApprovalDecision,
  type ThreadItem,
  type WarningNotification,
  type ModelReroutedNotification,
  type TurnPlanUpdatedNotification,
  type McpToolCallItem,
  type DynamicToolCallItem,
  UNSUPPORTED_SERVER_REQUEST_METHODS,
} from './protocol-types.js';

export type TranslatorEvent =
  AgentEvent | TurnStartedEvent | TurnDiffEvent | ApprovalRequestedEvent | ApprovalResolvedEvent;

/** 工具型 item 的身份信息（随每帧 turn_diff 透传给 run-state）。 */
type ToolItemMeta = {
  toolName: string;
  toolInput?: Record<string, unknown>;
  toolHint?: ToolHint;
};

type UsageBreakdown = {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens?: number;
  totalTokens?: number;
};

function sameUsageBreakdown(a: UsageBreakdown, b: UsageBreakdown): boolean {
  return (
    a.inputTokens === b.inputTokens &&
    a.outputTokens === b.outputTokens &&
    (a.cachedInputTokens ?? 0) === (b.cachedInputTokens ?? 0) &&
    (a.totalTokens ?? 0) === (b.totalTokens ?? 0)
  );
}

/**
 * 上下文窗口哨兵：分量全 0、total 却是非 0（codex 会把它写成 model_context_window），
 * 表示窗口已打满，不是一次模型调用的用量。
 */
function isContextWindowSentinel(usage: UsageBreakdown): boolean {
  return (
    usage.inputTokens === 0 &&
    (usage.cachedInputTokens ?? 0) === 0 &&
    usage.outputTokens === 0 &&
    (usage.totalTokens ?? 0) > 0
  );
}

const CONTEXT_WINDOW_EXCEEDED_MESSAGE =
  '上下文窗口已满，本轮未执行（codex: context_window_exceeded）。请先压缩该会话或新建会话后重试。';

/**
 * codex 的上下文窗口错误。`codexErrorInfo` 在 v2 wire 里是 internally tagged
 * enum（`{type:'contextWindowExceeded'}`），也兼容旧版直接给字符串的形态；
 * 老数据只有 message 时按 codex 原文兜底识别。
 */
function isContextWindowExceededError(error: {
  message?: string;
  codexErrorInfo?: unknown;
}): boolean {
  const tag = codexErrorInfoTag(error.codexErrorInfo);
  if (tag !== undefined) {
    return tag === 'contextWindowExceeded' || tag === 'context_window_exceeded';
  }
  return (error.message ?? '').includes('ran out of room in the model');
}

/** v2 是 internally tagged enum（`{type:'...'}`），旧版可能是裸字符串。 */
function codexErrorInfoTag(info: unknown): string | undefined {
  if (typeof info === 'string') return info;
  if (info && typeof info === 'object') {
    const type = (info as { type?: unknown }).type;
    if (typeof type === 'string') return type;
  }
  return undefined;
}

/**
 * 终态错误文案：窗口打满给出可操作的中文提示，其余错误保持上游原文。
 * 不改 subtype —— 该错误仍是 error 终态，普通 run 卡仍保留 Compact 入口。
 */
function turnErrorMessage(
  error: { message?: string; codexErrorInfo?: unknown } | null | undefined,
): string | undefined {
  if (!error) return undefined;
  if (isContextWindowExceededError(error)) return CONTEXT_WINDOW_EXCEEDED_MESSAGE;
  return error.message;
}

// =============================================================================
// Translator
// =============================================================================

// =============================================================================
// 高 CC 翻译函数的模块级命名 handler（显式传状态快照，避免 this 绑定丢失）
// =============================================================================

type PermissionItem = {
  id: string;
  label: string;
  target: { kind: 'network' } | { kind: 'fsRead' | 'fsWrite'; path: string };
  selected: boolean;
};

/** 权限 profile → 去重后的权限项列表（entries 优先，legacy read/write 兜底）。 */
function pushFsEntries(items: PermissionItem[], profile: RequestPermissionProfile): void {
  // entries 是结构化形式（[{ path, access }]），read/write 是 legacy 字符串数组。
  for (const entry of profile.fileSystem?.entries ?? []) {
    if (entry.access === 'read' || entry.access === 'write') {
      items.push({
        id: `fs-${entry.access}:${entry.path}`,
        label: `${entry.access === 'read' ? 'Read' : 'Write'}: ${entry.path}`,
        target: { kind: entry.access === 'read' ? 'fsRead' : 'fsWrite', path: entry.path },
        selected: false,
      });
    }
  }
}

/** legacy read/write 字符串数组 → 权限项（按 id 去重，entries 优先）。 */
function pushLegacyPaths(
  items: PermissionItem[],
  profile: RequestPermissionProfile,
  access: 'read' | 'write',
): void {
  const paths = access === 'read' ? profile.fileSystem?.read : profile.fileSystem?.write;
  for (const path of paths ?? []) {
    const id = `fs-${access}:${path}`;
    if (!items.some((i) => i.id === id)) {
      items.push({
        id,
        label: `${access === 'read' ? 'Read' : 'Write'}: ${path}`,
        target: { kind: access === 'read' ? 'fsRead' : 'fsWrite', path },
        selected: false,
      });
    }
  }
}

/** network.enabled 整体开关 → 单条权限项。 */
function pushNetworkItem(items: PermissionItem[], profile: RequestPermissionProfile): void {
  if (profile.network?.enabled) {
    // 真实 AdditionalNetworkPermissions 只有 enabled 布尔开关（整体网络访问）。
    items.push({
      id: 'net:all',
      label: '网络访问',
      target: { kind: 'network' },
      selected: false,
    });
  }
}

/** 权限 profile → 去重后的权限项列表（entries 优先，legacy read/write 兜底）。 */
function permissionItemsOf(profile: RequestPermissionProfile): PermissionItem[] {
  const items: PermissionItem[] = [];
  pushFsEntries(items, profile);
  pushLegacyPaths(items, profile, 'read');
  pushLegacyPaths(items, profile, 'write');
  pushNetworkItem(items, profile);
  return items;
}

/** 把实例状态打包成模块级 handler 可用的显式快照（.bind 保留 this）。 */
interface TranslatorState {
  readonly fileChangeItems: Map<string, FileUpdateChange[]>;
  readonly reasoningByItem: Map<string, { content: Map<number, string>; summary: string }>;
  readonly toolOutputByItem: Map<string, string>;
  readonly toolItemMeta: Map<string, ToolItemMeta>;
  readonly startedToolItems: Set<string>;
  readonly textByItem: Map<string, string>;
  readonly finalTextItems: Set<string>;
  readonly planByItem: Map<string, string>;
  readonly usage: {
    inputTokens: number;
    outputTokens: number;
    cachedInputTokens?: number;
    totalTokens?: number;
    contextLimit?: number;
  };
  readonly threadId: string;
  readonly turnId: string;
  readonly turnDiff: (
    ids: { threadId: string; turnId: string },
    fields: Partial<TurnDiffEvent> & { itemId: string },
  ) => TurnDiffEvent;
  readonly now: () => string;
  readonly reasoningEntry: (itemId: string) => { content: Map<number, string>; summary: string };
  readonly reasoningSnapshotFor: (entry: {
    content: Map<number, string>;
    summary: string;
  }) => string;
}

/** turn.completed 的权威 items 与已流式内容不一致时补发 item 级快照。 */
type FallbackHandler = (
  state: TranslatorState,
  item: ThreadItem,
  ids: { threadId: string; turnId: string },
  events: TranslatorEvent[],
) => void;

/** agentMessage 权威全文与已流式内容不一致 → 补发快照。 */
function agentMessageFallback(
  state: TranslatorState,
  item: ThreadItem,
  ids: { threadId: string; turnId: string },
  events: TranslatorEvent[],
): void {
  const text = (item as { text?: string }).text ?? '';
  if (text && state.textByItem.get(item.id) !== text) {
    state.textByItem.set(item.id, text);
    const final = (item as { phase?: string | null }).phase === 'final_answer';
    events.push(
      final
        ? ({
            type: 'final_answer',
            text,
            itemId: item.id,
            complete: true,
            timestamp: state.now(),
          } as FinalAnswerEvent)
        : state.turnDiff(ids, { text, itemId: item.id, complete: true }),
    );
  }
}

/** plan 权威文本与已流式内容不一致 → 补发快照。 */
function planFallback(
  state: TranslatorState,
  item: ThreadItem,
  ids: { threadId: string; turnId: string },
  events: TranslatorEvent[],
): void {
  const planText = (item as { text?: string }).text ?? '';
  if (planText && state.planByItem.get(item.id) !== planText) {
    state.planByItem.set(item.id, planText);
    events.push(state.turnDiff(ids, { plan: planText, itemId: item.id, complete: true }));
  }
}

const TURN_COMPLETED_FALLBACK_HANDLERS: ReadonlyMap<string, FallbackHandler> = new Map([
  ['agentMessage', agentMessageFallback],
  ['plan', planFallback],
]);

/** turn.completed 的权威 items 与已流式内容不一致时补发 item 级快照。 */
function turnCompletedFallbackEvents(
  state: TranslatorState,
  params?: TurnCompletedNotification['params'],
): TranslatorEvent[] {
  const events: TranslatorEvent[] = [];
  const turn = params?.turn;
  const ids = {
    threadId: params?.threadId ?? state.threadId,
    turnId: params?.turn?.id ?? state.turnId,
  };
  for (const item of turn?.items ?? []) {
    TURN_COMPLETED_FALLBACK_HANDLERS.get(item.type)?.(state, item, ids, events);
  }
  return events;
}

/** 终态 ResultEvent：interrupted / failed / success 保持各自 subtype。 */
function resultEventOf(
  state: TranslatorState,
  params?: TurnCompletedNotification['params'],
): TranslatorEvent {
  const turn = params?.turn;
  const usage: TokenUsage = {
    input_tokens: state.usage.inputTokens,
    output_tokens: state.usage.outputTokens,
    cache_read_tokens: state.usage.cachedInputTokens,
    total_tokens: state.usage.totalTokens,
    context_limit: state.usage.contextLimit,
  };
  const subtype =
    turn?.status === 'failed'
      ? 'error'
      : turn?.status === 'interrupted'
        ? 'interrupted'
        : 'success';
  return {
    type: 'result',
    subtype,
    session_id: state.threadId,
    usage,
    errorMessage: turnErrorMessage(turn?.error),
  } as AgentEvent;
}

interface ItemCompletedResult {
  events: TranslatorEvent[];
  /** true = 该分支已定案（含「定案但不发事件」）；false = 继续走兜底。 */
  stop: boolean;
}

type ItemCompletedHandler = (
  state: TranslatorState,
  params: ItemCompletedNotification['params'],
) => ItemCompletedResult;

function fileChangeCompleted(
  state: TranslatorState,
  params: ItemCompletedNotification['params'],
): ItemCompletedResult {
  // 查表已按 type 分派；此处显式断言还原原分支内的类型收窄。
  const item = params.item as { id: string; changes: FileUpdateChange[] };
  if (!Array.isArray(item.changes)) return { events: [], stop: false };
  // 权威文件变更（含聚合后的 diff）；以快照语义替换本 item 的变更列表。
  state.fileChangeItems.set(item.id, item.changes);
  return {
    events: [
      state.turnDiff(params, {
        fileChanges: normalizeFileChanges(item.changes),
        itemId: item.id,
        complete: true,
      }),
    ],
    stop: true,
  };
}

function reasoningCompleted(
  state: TranslatorState,
  params: ItemCompletedNotification['params'],
): ItemCompletedResult {
  // 查表已按 type 分派；此处显式断言还原原分支内的类型收窄。
  const item = params.item as { id: string; content?: string[]; summary?: string[] };
  const content = Array.isArray(item.content) ? (item.content as string[]) : [];
  const summary = Array.isArray(item.summary) ? (item.summary as string[]) : [];
  if (content.length > 0 || summary.length > 0) {
    // 权威内容：summary 优先展示，content 段落保留（per-item 替换）。
    const entry = state.reasoningEntry(item.id);
    entry.content = new Map(content.map((c, i) => [i, c]));
    entry.summary = summary.join('\n');
    return {
      events: [
        state.turnDiff(params, {
          reasoning: state.reasoningSnapshotFor(entry),
          itemId: item.id,
          complete: true,
        }),
      ],
      stop: true,
    };
  }
  return { events: [], stop: false };
}

function commandExecutionCompleted(
  state: TranslatorState,
  params: ItemCompletedNotification['params'],
): ItemCompletedResult {
  const item = params.item;
  // 无 outputDelta 流时（短命令），用 item/completed 的聚合输出兜底；
  // 已流式输出则以累积快照收尾（complete 语义标记工具完成）。
  const accumulated = state.toolOutputByItem.get(item.id) ?? '';
  const aggregated = (item as { aggregatedOutput?: string | null }).aggregatedOutput;
  const authoritative = aggregated != null ? String(aggregated) : accumulated;
  // 从未 item/started 且无任何输出（如审批被拒的空命令）→ 不产生工具块，
  // 避免完成时刻凭空冒出一个空命令块。
  if (!authoritative && !state.startedToolItems.has(item.id)) {
    return { events: [], stop: true };
  }
  state.toolOutputByItem.set(item.id, authoritative);
  // 信息保真 完成事件同样携带身份，并在发出后释放 meta。
  const meta = state.toolItemMeta.get(item.id);
  state.toolItemMeta.delete(item.id);
  return {
    events: [
      state.turnDiff(params, {
        toolOutput: authoritative,
        ...meta,
        itemId: item.id,
        complete: true,
        toolStatus: commandExecutionStatusToToolStatus((item as { status?: string | null }).status),
      }),
    ],
    stop: true,
  };
}

function agentMessageCompleted(
  state: TranslatorState,
  params: ItemCompletedNotification['params'],
): ItemCompletedResult {
  const item = params.item;
  // item/completed 的 agentMessage 带权威全文（text 字段）；以 item 级
  // 快照收尾，run-state 按 itemId 原地替换，保证内容收敛到权威值。
  const text = (item as { text?: string }).text ?? '';
  const accumulated = state.textByItem.get(item.id) ?? '';
  // 空最终文本但已有流式内容（异常边界）→ 用累积内容收尾，补齐 completedAt；
  // 完全无内容则没有块可完成，不发事件。
  if (text || accumulated) {
    const finalText = text || accumulated;
    state.textByItem.set(item.id, finalText);
    if (
      (item as { phase?: string | null }).phase === 'final_answer' ||
      state.finalTextItems.has(item.id)
    ) {
      state.finalTextItems.delete(item.id);
      return {
        events: [
          {
            type: 'final_answer',
            text: finalText,
            itemId: item.id,
            complete: true,
            timestamp: state.now(),
          } as FinalAnswerEvent,
        ],
        stop: true,
      };
    }
    return {
      events: [state.turnDiff(params, { text: finalText, itemId: item.id, complete: true })],
      stop: true,
    };
  }
  return { events: [], stop: false };
}

function planCompleted(
  state: TranslatorState,
  params: ItemCompletedNotification['params'],
): ItemCompletedResult {
  const item = params.item;
  const text = (item as { text?: string }).text ?? '';
  if (text) {
    state.planByItem.set(item.id, text);
    return {
      events: [state.turnDiff(params, { plan: text, itemId: item.id, complete: true })],
      stop: true,
    };
  }
  return { events: [], stop: false };
}

/** 终态分支查表：命中且定案则直接返回，否则落到通用工具收尾。 */
const ITEM_COMPLETED_HANDLERS: ReadonlyMap<string, ItemCompletedHandler> = new Map([
  ['fileChange', fileChangeCompleted],
  ['reasoning', reasoningCompleted],
  ['commandExecution', commandExecutionCompleted],
  ['agentMessage', agentMessageCompleted],
  ['plan', planCompleted],
]);

/** 无专属 completed 分支的工具 item 也必须收尾（避免工具块永挂 running）。 */
function finalizeUnhandledToolItem(
  state: TranslatorState,
  params: ItemCompletedNotification['params'],
): TranslatorEvent[] {
  const item = params.item;
  if (state.startedToolItems.has(item.id)) {
    const meta = state.toolItemMeta.get(item.id);
    state.toolItemMeta.delete(item.id);
    state.startedToolItems.delete(item.id);
    return [
      state.turnDiff(params, {
        toolOutput: state.toolOutputByItem.get(item.id) ?? '',
        ...meta,
        itemId: item.id,
        complete: true,
      }),
    ];
  }
  return [];
}

export class CodexAppServerTranslator {
  private turnId: string = '';
  private threadId: string = '';
  /** Full agentMessage text per item id (item-scoped snapshot). */
  private textByItem = new Map<string, string>();
  /** agentMessage item ids whose protocol phase is `final_answer`. */
  private finalTextItems = new Set<string>();
  /**
   * Reasoning content per item id: paragraphs keyed by `contentIndex`
   * (textDelta) plus the summary stream (summaryTextDelta). Each reasoning
   * item is isolated so interleaved items keep their own chronology.
   */
  private reasoningByItem = new Map<string, { content: Map<number, string>; summary: string }>();
  /** Full command output per item id (item-scoped snapshot). */
  private toolOutputByItem = new Map<string, string>();
  /**
   * Tool identity per item id (信息保真): recorded at item/started, spread
   * into every toolOutput turn_diff, released at item/completed.
   */
  private toolItemMeta = new Map<string, ToolItemMeta>();
  /** Full plan text per item id (item-scoped snapshot). */
  private planByItem = new Map<string, string>();
  /** commandExecution items that emitted item/started (tool block position anchor). */
  private startedToolItems = new Set<string>();
  /** fileChange items seen this turn, keyed by item id (item/started). */
  private fileChangeItems = new Map<string, FileUpdateChange[]>();
  /** File approvals whose item/started has not arrived yet (out-of-order flow). */
  private pendingFileApprovalByItemId = new Map<
    string,
    { requestId: number | string; view: ApprovalView }
  >();
  private usage: {
    inputTokens: number;
    outputTokens: number;
    cachedInputTokens?: number;
    totalTokens?: number;
    contextLimit?: number;
  } = { inputTokens: 0, outputTokens: 0 };
  /**
   * 上一条被接受的采样（last + 会话累计 total）。codex 在 turn/压缩边界会把
   * 同一份用量重发一次，靠它识别并跳过。
   */
  private lastSampling?: { last: UsageBreakdown; total: UsageBreakdown };
  private operationKind: 'exec' | 'compact' = 'exec';

  /**
   * Handle a notification from the server and return events.
   */
  handleNotification(method: string, params: unknown): TranslatorEvent[] {
    switch (method) {
      case NotificationMethod.TURN_STARTED:
        return this.handleTurnStarted(params as TurnStartedNotification['params']);
      case NotificationMethod.ITEM_STARTED:
        return this.handleItemStarted(params as ItemStartedNotification['params']);
      case NotificationMethod.AGENT_MESSAGE_DELTA:
        return this.handleAgentMessageDelta(params as AgentMessageDeltaNotification['params']);
      case NotificationMethod.REASONING_SUMMARY_TEXT_DELTA:
        return this.handleReasoningDelta(params as ReasoningSummaryTextDeltaNotification['params']);
      case NotificationMethod.REASONING_SUMMARY_PART_ADDED:
        return this.handleReasoningPartAdded();
      case NotificationMethod.REASONING_TEXT_DELTA:
        return this.handleReasoningTextDelta(params as ReasoningTextDeltaNotification['params']);
      case NotificationMethod.ITEM_COMPLETED:
        return this.handleItemCompleted(params as ItemCompletedNotification['params']);
      case NotificationMethod.COMMAND_EXECUTION_OUTPUT_DELTA:
        return this.handleCommandOutputDelta(
          params as CommandExecutionOutputDeltaNotification['params'],
        );
      case NotificationMethod.PLAN_DELTA:
        return this.handlePlanUpdated(params as PlanDeltaNotification['params']);
      case NotificationMethod.TOKEN_USAGE_UPDATED:
        return this.handleTokenUsageUpdated(
          params as ThreadTokenUsageUpdatedNotification['params'],
        );
      case NotificationMethod.TURN_COMPLETED:
        return this.handleTurnCompleted(params as TurnCompletedNotification['params']);
      case NotificationMethod.WARNING:
        return this.handleWarning(params as WarningNotification['params']);
      case NotificationMethod.MODEL_REROUTED:
        return this.handleModelRerouted(params as ModelReroutedNotification['params']);
      case NotificationMethod.TURN_PLAN_UPDATED:
        return this.handleTurnPlanUpdated(params as TurnPlanUpdatedNotification['params']);
      case NotificationMethod.ERROR:
        return this.handleError(params as ErrorNotification['params']);
      case NotificationMethod.THREAD_COMPACTED:
        return this.handleThreadCompacted();
      case NotificationMethod.SERVER_REQUEST_RESOLVED:
        return this.handleServerRequestResolved(
          params as ServerRequestResolvedNotification['params'],
        );
      default:
        return [];
    }
  }

  /**
   * Handle a server request (incoming JSON-RPC request from server, e.g. approval).
   */
  handleServerRequest(id: number | string, method: string, params: unknown): TranslatorEvent[] {
    if (UNSUPPORTED_SERVER_REQUEST_METHODS.has(method)) {
      return [];
    }

    switch (method) {
      case ServerRequestMethod.COMMAND_EXECUTION_APPROVAL:
        return this.handleCommandApproval(id, params as CommandExecutionRequestApprovalParams);
      case ServerRequestMethod.FILE_CHANGE_APPROVAL:
        return this.handleFileApproval(id, params as FileChangeRequestApprovalParams);
      case ServerRequestMethod.PERMISSIONS_APPROVAL:
        return this.handlePermissionsApproval(id, params as PermissionsRequestApprovalParams);
      case ServerRequestMethod.REQUEST_USER_INPUT:
        return this.handleRequestUserInput(id, params as ToolRequestUserInputParams);
      default:
        return [];
    }
  }

  /**
   * Codex AskUserQuestion：item/tool/requestUserInput → question 审批事件。
   * 问题 id 保留在 UserQuestion.id（回编时文本 → id 映射），options 为
   * null/空 → 自由文本题（空数组驱动卡片渲染输入框）；autoResolutionMs
   * 透传为 per-request 超时（coordinator 优先使用）。
   */
  private handleRequestUserInput(
    requestId: number | string,
    params: ToolRequestUserInputParams,
  ): TranslatorEvent[] {
    const questions: UserQuestion[] = params.questions
      .map((q) => requestUserInputQuestionToUserQuestion(q))
      .filter((q): q is UserQuestion => q !== null);
    if (questions.length === 0) {
      // 无有效问题：不渲染空提问卡，返回 [] 由 runner 以 method-not-found
      // 拒绝（服务端视作请求失败，不会悬挂）。
      return [];
    }
    return [
      makeQuestionApprovalEvent(requestId, questions, params.threadId, {
        timeoutMs: params.autoResolutionMs ?? undefined,
      }),
    ];
  }

  /**
   * Synthesize a ResultEvent from the current turn state.
   * Called when the turn completes.
   */
  handleTurnCompleted(params?: TurnCompletedNotification['params']): TranslatorEvent[] {
    const state = this.translatorState();
    const events = turnCompletedFallbackEvents(state, params);
    events.push(resultEventOf(state, params));
    return events;
  }

  /**
   * Get the current usage stats.
   */
  getUsage(): { inputTokens: number; outputTokens: number } {
    return {
      inputTokens: this.usage.inputTokens,
      outputTokens: this.usage.outputTokens,
    };
  }

  /**
   * Set the operation kind (exec vs compact).
   */
  setOperationKind(kind: 'exec' | 'compact'): void {
    this.operationKind = kind;
  }

  // =========================================================================
  // Private notification handlers
  // =========================================================================

  private handleTurnStarted(params: TurnStartedNotification['params']): TranslatorEvent[] {
    this.threadId = params.threadId;
    this.turnId = params.turn.id;
    // 单 turn 用量从零开始累计：turn 内每次采样都会发一条
    // `thread/tokenUsage/updated`，本 run 的用量是这些增量之和（不是最后一条）。
    // resume 后服务端重放的上一 turn 用量若在此之后到达，由 handleTokenUsageUpdated
    // 的 turnId 闸门挡掉。
    this.usage = { inputTokens: 0, outputTokens: 0 };
    this.textByItem.clear();
    this.finalTextItems.clear();
    this.reasoningByItem.clear();
    this.toolOutputByItem.clear();
    this.toolItemMeta.clear();
    this.planByItem.clear();
    this.startedToolItems.clear();
    this.fileChangeItems.clear();
    this.pendingFileApprovalByItemId.clear();

    return [
      {
        type: 'turn_started',
        threadId: params.threadId,
        turnId: params.turn.id,
        operationKind: this.operationKind === 'compact' ? 'compaction' : 'turn',
        timestamp: this.now(),
      } as TurnStartedEvent,
    ];
  }

  private handleAgentMessageDelta(
    params: AgentMessageDeltaNotification['params'],
  ): TranslatorEvent[] {
    const prev = this.textByItem.get(params.itemId) ?? '';
    const next = prev + params.delta;
    this.textByItem.set(params.itemId, next);
    if (this.finalTextItems.has(params.itemId)) {
      return [
        {
          type: 'final_answer',
          text: next,
          itemId: params.itemId,
          complete: false,
          timestamp: this.now(),
        } as FinalAnswerEvent,
      ];
    }
    return [this.turnDiffEvent(params, { text: next, itemId: params.itemId })];
  }

  private handleReasoningDelta(
    params: ReasoningSummaryTextDeltaNotification['params'],
  ): TranslatorEvent[] {
    // summaryTextDelta 流的是摘要文本；与 content 段落分开累积，避免段落交错。
    const entry = this.reasoningEntry(params.itemId);
    entry.summary += params.delta;
    return [
      this.turnDiffEvent(params, {
        reasoning: this.reasoningSnapshotFor(entry),
        itemId: params.itemId,
      }),
    ];
  }

  private handleReasoningPartAdded(): TranslatorEvent[] {
    // 真实协议 `summaryPartAdded` 只携带 itemId/summaryIndex，不携带文本；
    // 摘要内容在 item/completed 的 reasoning item 里（handleItemCompleted）。
    // 此处保持 no-op，避免把 undefined 拼进推理快照。
    return [];
  }

  private handleItemCompleted(params: ItemCompletedNotification['params']): TranslatorEvent[] {
    const state = this.translatorState();
    const handler = ITEM_COMPLETED_HANDLERS.get(params.item.type);
    const result = handler?.(state, params);
    if (result?.stop) return result.events;
    return finalizeUnhandledToolItem(state, params);
  }

  private handleReasoningTextDelta(
    params: ReasoningTextDeltaNotification['params'],
  ): TranslatorEvent[] {
    const index = params.contentIndex ?? 0;
    const entry = this.reasoningEntry(params.itemId);
    const prev = entry.content.get(index) ?? '';
    entry.content.set(index, prev + params.delta);
    return [
      this.turnDiffEvent(params, {
        reasoning: this.reasoningSnapshotFor(entry),
        itemId: params.itemId,
      }),
    ];
  }

  private handleCommandOutputDelta(
    params: CommandExecutionOutputDeltaNotification['params'],
  ): TranslatorEvent[] {
    const prev = this.toolOutputByItem.get(params.itemId) ?? '';
    const next = prev + params.delta;
    this.toolOutputByItem.set(params.itemId, next);
    return [
      this.turnDiffEvent(params, {
        toolOutput: next,
        ...this.toolItemMeta.get(params.itemId),
        itemId: params.itemId,
      }),
    ];
  }

  private handlePlanUpdated(params: PlanDeltaNotification['params']): TranslatorEvent[] {
    // 真实协议 plan/delta 是纯文本增量（EXPERIMENTAL），不能假设拼接与最终
    // plan item 一致；item/completed 会带权威 plan item（handleItemCompleted）。
    const prev = this.planByItem.get(params.itemId) ?? '';
    const next = prev + params.delta;
    this.planByItem.set(params.itemId, next);
    return [
      this.turnDiffEvent(params, {
        plan: next,
        itemId: params.itemId,
      }),
    ];
  }

  private handleTokenUsageUpdated(
    params: ThreadTokenUsageUpdatedNotification['params'],
  ): TranslatorEvent[] {
    // 归属闸门：resume 之后服务端可能重放上一 turn 的 tokenUsage（turnId 不同），
    // 计入会把上一 turn 的消耗算成本 run。本轮 turnId 由 turn/started 确立。
    if (params.turnId && this.turnId && params.turnId !== this.turnId) {
      return [];
    }
    const last = params.tokenUsage.last;
    const total = params.tokenUsage.total;
    this.usage.contextLimit = params.tokenUsage.modelContextWindow ?? this.usage.contextLimit;

    // 一条通知不一定是新的模型请求：
    // - 重复上报：last 与 total 都和上一条逐字段相同（total 没有前进），重发。
    // - 压缩水位：分量全 0、只有 total（压缩后的窗口占用），不是模型调用。
    // 两者都不是新的模型调用，计入会让本 run 大于会话累计。
    const repeated =
      this.lastSampling !== undefined &&
      sameUsageBreakdown(last, this.lastSampling.last) &&
      total !== undefined &&
      sameUsageBreakdown(total, this.lastSampling.total);
    const watermark =
      last.inputTokens === 0 && (last.cachedInputTokens ?? 0) === 0 && last.outputTokens === 0;
    if (repeated || watermark) return [];
    if (total !== undefined && !isContextWindowSentinel(total)) {
      this.lastSampling = { last: { ...last }, total: { ...total } };
    }

    // 协议原生 inputTokens 含 cached（total = input + output），而 lark-remote 的
    // 卡片契约是 ccusage 口径「input_tokens 表示未命中缓存的输入」（design §9.21）。
    // 在入口归一，否则 done 卡 Input 会等于 Context、cache% 分母重复计数、
    // Total 被 max(total, input+output+cache) 抬高一倍（实测 364K → 727K）。
    // jsonl 链路有同一处减法（session/codex/rollout-reader.ts buildUsageFromScan）。
    // 单 turn 口径：一个 turn 内每次采样各发一条通知（实测 7 次工具往返 = 7 条），
    // 本 run 是这些增量之和——只取最后一条会把多步 run 低报（实测 3,648 output 显示成 679）。
    const cachedInputTokens =
      last.cachedInputTokens === undefined
        ? undefined
        : Math.min(last.cachedInputTokens, last.inputTokens);
    this.usage.inputTokens += last.inputTokens - (cachedInputTokens ?? 0);
    this.usage.outputTokens += last.outputTokens;
    if (cachedInputTokens !== undefined) {
      this.usage.cachedInputTokens = (this.usage.cachedInputTokens ?? 0) + cachedInputTokens;
    }
    if (last.totalTokens !== undefined) {
      this.usage.totalTokens = (this.usage.totalTokens ?? 0) + last.totalTokens;
    }
    return [];
  }

  /**
   * warning 通知 → notice 事件（信息保真 运行期告警不再静默丢弃）。
   */
  private handleWarning(params: WarningNotification['params']): AgentEvent[] {
    return [
      {
        type: 'notice',
        level: 'warn',
        text: params.message,
        timestamp: this.now(),
      },
    ];
  }

  /**
   * model/rerouted 通知 → notice 事件（模型重路由必须用户可见）。
   */
  private handleModelRerouted(params: ModelReroutedNotification['params']): AgentEvent[] {
    return [
      {
        type: 'notice',
        level: 'warn',
        code: 'model/rerouted',
        text: `模型已从 ${params.fromModel} 切换为 ${params.toModel}${params.reason ? `：${params.reason}` : ''}`,
        timestamp: this.now(),
      },
    ];
  }

  /**
   * turn/plan/updated 通知 → plan 事件（PlanStep[] 渲染为 markdown 清单）。
   * status 缺省或未知一律按 pending 处理（防御 wire 枚举漂移）。
   */
  private handleTurnPlanUpdated(params: TurnPlanUpdatedNotification['params']): AgentEvent[] {
    // 图标表 + status 归一与 ACP handlePlan 共用 renderPlanMarkdown
    // （未知/缺省 status 一律按 pending，防 wire 枚举漂移）。
    const plan = params.plan.map((entry) => ({
      title: entry.step,
      status: entry.status === 'inProgress' ? 'in_progress' : entry.status,
    }));
    return [{ type: 'plan', plan: renderPlanMarkdown(plan), timestamp: this.now() }];
  }

  private handleError(params: ErrorNotification['params']): AgentEvent[] {
    if (params.willRetry) {
      // 非终态错误：服务端会重试该 turn。提前结束 run 会造成桥与 server
      // 状态脱节（server 继续跑、卡片却已收场）。仅记录，等待后续通知。
      return [];
    }
    return [
      {
        type: 'result',
        subtype: 'error',
        session_id: this.threadId,
        errorMessage: turnErrorMessage(params.error) ?? 'Codex app-server error',
      } as AgentEvent,
    ];
  }

  private handleThreadCompacted(): AgentEvent[] {
    return [
      {
        type: 'result',
        subtype: 'success',
        session_id: this.threadId,
      } as AgentEvent,
    ];
  }

  private handleServerRequestResolved(
    params: ServerRequestResolvedNotification['params'],
  ): ApprovalResolvedEvent[] {
    // 真实协议 serverRequest/resolved 只携带 requestId/threadId，无 outcome；
    // 过期态由桥侧 ApprovalCoordinator 的 timer 单独产出（approval_expired）。
    // requestId 保留原始 wire 值（schema: string | integer），不 Number() 归一，
    // 避免非数字字符串 id 被转成 NaN 后与 pendingApprovals / 卡片对不上。
    return [
      {
        type: 'approval_resolved',
        requestId: params.requestId,
        outcome: 'resolved',
        timestamp: new Date().toISOString(),
      } as ApprovalResolvedEvent,
    ];
  }

  // =========================================================================
  // Private approval handlers
  // =========================================================================

  private handleCommandApproval(
    requestId: number | string,
    params: CommandExecutionRequestApprovalParams,
  ): ApprovalRequestedEvent[] {
    const { decisions, payloads } = normalizeCommandDecisions(params.availableDecisions);
    const view: ApprovalView = {
      requestId,
      kind: 'command',
      command: params.command ?? undefined,
      commandCwd: params.cwd ?? undefined,
      reason: params.reason ?? undefined,
      availableDecisions: decisions,
      ...(payloads ? { decisionPayloads: payloads } : {}),
    };

    return [
      {
        type: 'approval_requested',
        requestId,
        kind: 'command',
        threadId: params.threadId,
        turnId: params.turnId,
        itemId: params.itemId,
        view,
        timestamp: new Date().toISOString(),
      } as ApprovalRequestedEvent,
    ];
  }

  private handleFileApproval(
    requestId: number | string,
    params: FileChangeRequestApprovalParams,
  ): ApprovalRequestedEvent[] {
    // 真实协议：变更信息在 item/started 的 fileChange item（changes[]）里，
    // 审批请求只带 itemId（grantRoot/reason 实测为 null）。优先按 itemId 关联；
    // 关联不到时退回 grantRoot 合成条目（旧协议/兜底）。
    const storedChanges = this.fileChangeItems.get(params.itemId);
    const fileChanges = storedChanges
      ? normalizeFileChanges(storedChanges)
      : params.grantRoot
        ? [{ path: params.grantRoot, kind: 'update' as const, diff: '' }]
        : undefined;
    const view: ApprovalView = {
      requestId,
      kind: 'file',
      fileChanges,
      reason: params.reason ?? undefined,
      // 真实 FileChangeApprovalDecision 枚举：accept/acceptForSession/decline/cancel。
      availableDecisions: ['accept', 'acceptForSession', 'decline', 'cancel'],
    };

    // 乱序流：审批先到、item/started 后到。先出事件（回退信息），item 到达时
    // 以 approval_view_updated 补全，避免卡片永久空白。
    if (!storedChanges) {
      this.pendingFileApprovalByItemId.set(params.itemId, {
        requestId,
        view,
      });
    }

    return [
      {
        type: 'approval_requested',
        requestId,
        kind: 'file',
        threadId: params.threadId,
        turnId: params.turnId,
        itemId: params.itemId,
        view,
        timestamp: new Date().toISOString(),
      } as ApprovalRequestedEvent,
    ];
  }

  private handleItemStarted(params: ItemStartedNotification['params']): TranslatorEvent[] {
    const item = params.item;
    if (item.type === 'agentMessage') {
      const phase = (item as { phase?: string | null }).phase;
      if (phase === 'final_answer') {
        this.finalTextItems.add(item.id);
        const text = (item as { text?: string }).text ?? '';
        if (text) {
          this.textByItem.set(item.id, text);
          return [
            {
              type: 'final_answer',
              text,
              itemId: item.id,
              complete: false,
              timestamp: this.now(),
            } as FinalAnswerEvent,
          ];
        }
      }
      return [];
    }
    if (item.type === 'fileChange' && Array.isArray(item.changes)) {
      this.fileChangeItems.set(item.id, item.changes);
      const pending = this.pendingFileApprovalByItemId.get(item.id);
      if (pending) {
        this.pendingFileApprovalByItemId.delete(item.id);
        const fileChanges = normalizeFileChanges(item.changes);
        if (fileChanges.length > 0) {
          return [
            {
              type: 'approval_view_updated',
              requestId: pending.requestId,
              view: { ...pending.view, fileChanges },
              timestamp: new Date().toISOString(),
            } as ApprovalViewUpdatedEvent,
            this.turnDiffEvent(params, {
              fileChanges,
              itemId: item.id,
            }),
          ];
        }
      }
      return [
        this.turnDiffEvent(params, {
          fileChanges: normalizeFileChanges(item.changes),
          itemId: item.id,
        }),
      ];
    }
    if (item.type === 'commandExecution') {
      // item/started 锚定工具块位置（真实时序）：命令开始时即创建工具块，
      // 而不是等到首个输出 delta——否则后续 reasoning item 会插到 command 之前。
      return this.beginToolItem(item.id, params, {
        toolName: 'Bash',
        toolInput: { command: item.command, ...(item.cwd ? { cwd: item.cwd } : {}) },
        toolHint: 'shell',
      });
    }
    if (item.type === 'webSearch') {
      return this.beginToolItem(item.id, params, {
        toolName: 'WebSearch',
        toolInput: { query: item.query },
        toolHint: 'web',
      });
    }
    if (item.type === 'mcpToolCall') {
      // ThreadItem union 含 catch-all 成员，判别收窄会与泛型成员并集；
      // 显式断言到具体 interface（字段名已经 v2 schema 确认）。
      const mcpItem = item as McpToolCallItem;
      return this.beginToolItem(item.id, params, {
        toolName: `mcp__${mcpItem.server}__${mcpItem.tool}`,
        toolInput: mcpItem.arguments ?? {},
        toolHint: 'search',
      });
    }
    if (item.type === 'dynamicToolCall') {
      const dynItem = item as DynamicToolCallItem;
      return this.beginToolItem(item.id, params, {
        toolName: dynItem.tool,
        toolInput: dynItem.arguments ?? {},
      });
    }
    return [];
  }

  /**
   * turn_diff 的统一信封：`type` + threadId/turnId/timestamp 三个公共字段在此
   * 一次装配（十余个构造点原本各抄一遍，还得挂 `as TurnDiffEvent`）。
   */
  private turnDiffEvent(
    ids: { threadId: string; turnId: string },
    fields: Partial<TurnDiffEvent> & { itemId: string },
  ): TurnDiffEvent {
    return {
      type: 'turn_diff',
      ...fields,
      threadId: ids.threadId,
      turnId: ids.turnId,
      timestamp: this.now(),
    };
  }

  /**
   * 工具型 item 的 started 处理（commandExecution / webSearch / mcpToolCall /
   * dynamicToolCall 四个分支同形）：登记「已开始」锚点 + 记录工具身份 meta，
   * 再发一帧空的 turn_diff 把工具块按真实时序插进卡片。
   */
  private beginToolItem(
    itemId: string,
    params: ItemStartedNotification['params'],
    meta: ToolItemMeta,
  ): TranslatorEvent[] {
    this.startedToolItems.add(itemId);
    this.toolItemMeta.set(itemId, meta);
    return [this.turnDiffEvent(params, { toolOutput: '', ...meta, itemId })];
  }

  private handlePermissionsApproval(
    requestId: number | string,
    params: PermissionsRequestApprovalParams,
  ): ApprovalRequestedEvent[] {
    const permItems = this.buildPermissionItems(params.permissions);
    const view: ApprovalView = {
      requestId,
      kind: 'permissions',
      reason: params.reason ?? undefined,
      availableDecisions: ['accept', 'decline', 'cancel'],
      permissions: {
        items: permItems,
      },
    };

    return [
      {
        type: 'approval_requested',
        requestId,
        kind: 'permissions',
        threadId: params.threadId,
        turnId: params.turnId,
        itemId: params.itemId,
        view,
        timestamp: new Date().toISOString(),
      } as ApprovalRequestedEvent,
    ];
  }

  private buildPermissionItems(profile: RequestPermissionProfile): Array<{
    id: string;
    label: string;
    target: { kind: 'network' } | { kind: 'fsRead' | 'fsWrite'; path: string };
    selected: boolean;
  }> {
    return permissionItemsOf(profile);
  }

  /** Get (or lazily create) the reasoning accumulator for one item. */
  private reasoningEntry(itemId: string): { content: Map<number, string>; summary: string } {
    let entry = this.reasoningByItem.get(itemId);
    if (!entry) {
      entry = { content: new Map<number, string>(), summary: '' };
      this.reasoningByItem.set(itemId, entry);
    }
    return entry;
  }

  /** Compose the display snapshot for one reasoning item (content + summary). */
  private reasoningSnapshotFor(entry: { content: Map<number, string>; summary: string }): string {
    const content = [...entry.content.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([, text]) => text)
      .join('\n');
    return entry.summary ? `${content}\n${entry.summary}` : content;
  }

  /** Receive-time stamp, aligned with the exec JSONL parse path. */
  private now(): string {
    return new Date().toISOString();
  }

  /** 把实例状态打包成模块级 handler 可用的显式快照（.bind 保留 this 绑定）。 */
  private translatorState(): TranslatorState {
    return {
      fileChangeItems: this.fileChangeItems,
      reasoningByItem: this.reasoningByItem,
      toolOutputByItem: this.toolOutputByItem,
      toolItemMeta: this.toolItemMeta,
      startedToolItems: this.startedToolItems,
      textByItem: this.textByItem,
      finalTextItems: this.finalTextItems,
      planByItem: this.planByItem,
      usage: this.usage,
      threadId: this.threadId,
      turnId: this.turnId,
      turnDiff: this.turnDiffEvent.bind(this),
      now: this.now.bind(this),
      reasoningEntry: this.reasoningEntry.bind(this),
      reasoningSnapshotFor: this.reasoningSnapshotFor.bind(this),
    };
  }
}

/** Normalize protocol change kind to the ApprovalView kind vocabulary. */
function normalizeChangeKind(kind: FileUpdateChangeKind): 'add' | 'update' | 'delete' {
  if (kind.type === 'add') return 'add';
  if (kind.type === 'delete') return 'delete';
  // 'move' and 'update' both surface as an update in the approval view.
  return 'update';
}

/**
 * Map protocol commandExecution item.status to the card tool status.
 * 真实枚举值未在协议 schema 中约束；对已知失败语义做防御性映射，
 * 未知/空值一律视为成功（与旧行为一致）。
 */
function commandExecutionStatusToToolStatus(status?: string | null): 'ok' | 'error' {
  if (!status) return 'ok';
  const s = status.toLowerCase();
  return s === 'failed' ||
    s === 'error' ||
    s === 'cancelled' ||
    s === 'canceled' ||
    s === 'interrupted'
    ? 'error'
    : 'ok';
}

function normalizeFileChanges(
  changes: FileUpdateChange[],
): Array<{ path: string; kind: 'add' | 'update' | 'delete'; diff: string }> {
  return changes.map((change) => ({
    path: change.path,
    kind: normalizeChangeKind(change.kind),
    diff: change.diff,
  }));
}

/**
 * Normalize the real protocol decision list into canonical string keys plus
 * raw payloads for structured decisions (e.g. acceptWithExecpolicyAmendment).
 * Falls back to the legacy default when the server sends no list.
 */
function normalizeCommandDecisions(list?: CommandExecutionApprovalDecision[] | null): {
  decisions: string[];
  payloads?: Record<string, unknown>;
} {
  if (!list || list.length === 0) return { decisions: ['accept', 'decline', 'cancel'] };

  const decisions: string[] = [];
  const payloads: Record<string, unknown> = {};
  for (const decision of list) {
    if (typeof decision === 'string') {
      decisions.push(decision);
    } else if (decision && typeof decision === 'object') {
      const key = Object.keys(decision)[0];
      if (key) {
        decisions.push(key);
        payloads[key] = (decision as Record<string, unknown>)[key];
      }
    }
  }
  return {
    decisions,
    ...(Object.keys(payloads).length > 0 ? { payloads } : {}),
  };
}

/** Codex wire question → 统一 UserQuestion（options null/空 → 自由文本题）。 */
function requestUserInputQuestionToUserQuestion(
  q: ToolRequestUserInputQuestion,
): UserQuestion | null {
  const question = q.question?.trim();
  if (!question) return null;
  const options = (q.options ?? []).map((opt) => ({
    label: opt.label,
    ...(opt.description ? { description: opt.description } : {}),
  }));
  return {
    id: q.id,
    header: q.header || undefined,
    question,
    isOther: q.isOther,
    options,
    // Codex user_note：选项题渲染「补充说明（可选）」输入（live 验证模型理解
    // "user_note:" 条目）；自由文本题（options 空）不需要。
    ...(options.length > 0 ? { allowNote: true } : {}),
  };
}
