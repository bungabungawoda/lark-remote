/** CodexAppServerTranslator: translates protocol notifications and server requests into AgentEvents. */

import type {
  AgentEvent,
  ApprovalRequestedEvent,
  ApprovalResolvedEvent,
  ApprovalView,
  ApprovalViewUpdatedEvent,
  FinalAnswerEvent,
  TokenUsage,
  ToolHint,
  TurnDiffEvent,
  TurnStartedEvent,
  UserQuestion,
} from '../../types.js';
import { makeQuestionApprovalEvent } from '../../question-common.js';
import { renderPlanMarkdown } from '../../common/acp/base-translator.js';
import {
  isContextWindowSentinel,
  sameCodexUsage,
  splitCachedInput,
  type CodexTokenUsage,
} from '../../../common/codex-usage.js';
import {
  NotificationMethod,
  ServerRequestMethod,
  type AgentMessageDeltaNotification,
  type CommandExecutionApprovalDecision,
  type CommandExecutionOutputDeltaNotification,
  type CommandExecutionRequestApprovalParams,
  type DynamicToolCallItem,
  type ErrorNotification,
  type FileChangeRequestApprovalParams,
  type FileUpdateChange,
  type FileUpdateChangeKind,
  type ItemCompletedNotification,
  type ItemStartedNotification,
  type McpToolCallItem,
  type ModelReroutedNotification,
  type PermissionsRequestApprovalParams,
  type PlanDeltaNotification,
  type ReasoningSummaryTextDeltaNotification,
  type ReasoningTextDeltaNotification,
  type RequestPermissionProfile,
  type ServerRequestResolvedNotification,
  type ThreadItem,
  type ThreadTokenUsageUpdatedNotification,
  type ToolRequestUserInputParams,
  type ToolRequestUserInputQuestion,
  type TurnCompletedNotification,
  type TurnPlanUpdatedNotification,
  type TurnStartedNotification,
  type WarningNotification,
  UNSUPPORTED_SERVER_REQUEST_METHODS,
} from './protocol-types.js';

export type TranslatorEvent =
  AgentEvent | TurnStartedEvent | TurnDiffEvent | ApprovalRequestedEvent | ApprovalResolvedEvent;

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

type ReasoningEntry = { content: Map<number, string>; summary: string };
type Ids = { threadId: string; turnId: string };
type UsageState = UsageBreakdown & { contextLimit?: number };
type PermissionItem = NonNullable<ApprovalView['permissions']>['items'][number];

const CONTEXT_WINDOW_EXCEEDED_MESSAGE =
  '上下文窗口已满，本轮未执行（codex: context_window_exceeded）。请先压缩该会话或新建会话后重试。';

function toCodexUsage(usage: UsageBreakdown): CodexTokenUsage {
  return {
    input: usage.inputTokens,
    cached: usage.cachedInputTokens ?? 0,
    output: usage.outputTokens,
    total: usage.totalTokens ?? 0,
  };
}

function codexErrorInfoTag(info: unknown): string | undefined {
  if (typeof info === 'string') return info;
  if (info && typeof info === 'object') {
    const type = (info as { type?: unknown }).type;
    if (typeof type === 'string') return type;
  }
  return undefined;
}

function turnErrorMessage(
  error: { message?: string; codexErrorInfo?: unknown } | null | undefined,
): string | undefined {
  if (!error) return undefined;
  const tag = codexErrorInfoTag(error.codexErrorInfo);
  if (
    tag !== undefined
      ? tag === 'contextWindowExceeded' || tag === 'context_window_exceeded'
      : (error.message ?? '').includes('ran out of room in the model')
  ) {
    return CONTEXT_WINDOW_EXCEEDED_MESSAGE;
  }
  return error.message;
}

function normalizeChangeKind(kind: FileUpdateChangeKind): 'add' | 'update' | 'delete' {
  return kind.type === 'add' ? 'add' : kind.type === 'delete' ? 'delete' : 'update';
}

function normalizeFileChanges(changes: FileUpdateChange[]) {
  return changes.map((change) => ({
    path: change.path,
    kind: normalizeChangeKind(change.kind),
    diff: change.diff,
  }));
}

function commandStatus(status?: string | null): 'ok' | 'error' {
  if (!status) return 'ok';
  return ['failed', 'error', 'cancelled', 'canceled', 'interrupted'].includes(status.toLowerCase())
    ? 'error'
    : 'ok';
}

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
      continue;
    }
    const key = decision && typeof decision === 'object' ? Object.keys(decision)[0] : undefined;
    if (!key) continue;
    decisions.push(key);
    payloads[key] = (decision as Record<string, unknown>)[key];
  }
  return Object.keys(payloads).length > 0 ? { decisions, payloads } : { decisions };
}

function permissionItemsOf(profile: RequestPermissionProfile): PermissionItem[] {
  const items: PermissionItem[] = [];
  for (const entry of profile.fileSystem?.entries ?? []) {
    if (entry.access !== 'read' && entry.access !== 'write') continue;
    items.push({
      id: `fs-${entry.access}:${entry.path}`,
      label: `${entry.access === 'read' ? 'Read' : 'Write'}: ${entry.path}`,
      target: { kind: entry.access === 'read' ? 'fsRead' : 'fsWrite', path: entry.path },
      selected: false,
    });
  }
  for (const access of ['read', 'write'] as const) {
    const paths = access === 'read' ? profile.fileSystem?.read : profile.fileSystem?.write;
    for (const path of paths ?? []) {
      const id = `fs-${access}:${path}`;
      if (items.some((item) => item.id === id)) continue;
      items.push({
        id,
        label: `${access === 'read' ? 'Read' : 'Write'}: ${path}`,
        target: { kind: access === 'read' ? 'fsRead' : 'fsWrite', path },
        selected: false,
      });
    }
  }
  if (profile.network?.enabled) {
    items.push({ id: 'net:all', label: '网络访问', target: { kind: 'network' }, selected: false });
  }
  return items;
}

function questionOf(q: ToolRequestUserInputQuestion): UserQuestion | null {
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
    ...(options.length > 0 ? { allowNote: true } : {}),
  };
}

export class CodexAppServerTranslator {
  private threadId = '';
  private turnId = '';
  private textByItem = new Map<string, string>();
  private finalTextItems = new Set<string>();
  private reasoningByItem = new Map<string, ReasoningEntry>();
  private toolOutputByItem = new Map<string, string>();
  private toolItemMeta = new Map<string, ToolItemMeta>();
  private planByItem = new Map<string, string>();
  private startedToolItems = new Set<string>();
  private fileChangeItems = new Map<string, FileUpdateChange[]>();
  private pendingFileApprovalByItemId = new Map<
    string,
    { requestId: number | string; view: ApprovalView }
  >();
  private usage: UsageState = { inputTokens: 0, outputTokens: 0 };
  private lastSampling?: { last: CodexTokenUsage; total: CodexTokenUsage };
  private operationKind: 'exec' | 'compact' = 'exec';

  private readonly notifications = new Map<string, (params: unknown) => TranslatorEvent[]>([
    [
      NotificationMethod.TURN_STARTED,
      (p) => this.turnStarted(p as TurnStartedNotification['params']),
    ],
    [
      NotificationMethod.TURN_COMPLETED,
      (p) => this.handleTurnCompleted(p as TurnCompletedNotification['params']),
    ],
    [
      NotificationMethod.ITEM_STARTED,
      (p) => this.itemStarted(p as ItemStartedNotification['params']),
    ],
    [
      NotificationMethod.ITEM_COMPLETED,
      (p) => this.itemCompleted(p as ItemCompletedNotification['params']),
    ],
    [
      NotificationMethod.AGENT_MESSAGE_DELTA,
      (p) => this.agentMessageDelta(p as AgentMessageDeltaNotification['params']),
    ],
    [
      NotificationMethod.REASONING_SUMMARY_TEXT_DELTA,
      (p) => this.reasoningSummaryDelta(p as ReasoningSummaryTextDeltaNotification['params']),
    ],
    [NotificationMethod.REASONING_SUMMARY_PART_ADDED, () => []],
    [
      NotificationMethod.REASONING_TEXT_DELTA,
      (p) => this.reasoningTextDelta(p as ReasoningTextDeltaNotification['params']),
    ],
    [
      NotificationMethod.COMMAND_EXECUTION_OUTPUT_DELTA,
      (p) => this.commandOutputDelta(p as CommandExecutionOutputDeltaNotification['params']),
    ],
    [NotificationMethod.PLAN_DELTA, (p) => this.planDelta(p as PlanDeltaNotification['params'])],
    [
      NotificationMethod.TOKEN_USAGE_UPDATED,
      (p) => this.tokenUsageUpdated(p as ThreadTokenUsageUpdatedNotification['params']),
    ],
    [NotificationMethod.WARNING, (p) => this.warning(p as WarningNotification['params'])],
    [
      NotificationMethod.MODEL_REROUTED,
      (p) => this.modelRerouted(p as ModelReroutedNotification['params']),
    ],
    [
      NotificationMethod.TURN_PLAN_UPDATED,
      (p) => this.planUpdated(p as TurnPlanUpdatedNotification['params']),
    ],
    [NotificationMethod.ERROR, (p) => this.errorNotification(p as ErrorNotification['params'])],
    [NotificationMethod.THREAD_COMPACTED, () => [this.result('success')]],
    [
      NotificationMethod.SERVER_REQUEST_RESOLVED,
      (p) => this.requestResolved(p as ServerRequestResolvedNotification['params']),
    ],
  ]);

  private readonly serverRequests = new Map<
    string,
    (id: number | string, params: unknown) => TranslatorEvent[]
  >([
    [
      ServerRequestMethod.COMMAND_EXECUTION_APPROVAL,
      (id, p) => this.commandApproval(id, p as CommandExecutionRequestApprovalParams),
    ],
    [
      ServerRequestMethod.FILE_CHANGE_APPROVAL,
      (id, p) => this.fileApproval(id, p as FileChangeRequestApprovalParams),
    ],
    [
      ServerRequestMethod.PERMISSIONS_APPROVAL,
      (id, p) => this.permissionsApproval(id, p as PermissionsRequestApprovalParams),
    ],
    [
      ServerRequestMethod.REQUEST_USER_INPUT,
      (id, p) => this.requestUserInput(id, p as ToolRequestUserInputParams),
    ],
  ]);

  handleNotification(method: string, params: unknown): TranslatorEvent[] {
    return this.notifications.get(method)?.(params) ?? [];
  }

  handleServerRequest(id: number | string, method: string, params: unknown): TranslatorEvent[] {
    if (UNSUPPORTED_SERVER_REQUEST_METHODS.has(method)) return [];
    return this.serverRequests.get(method)?.(id, params) ?? [];
  }

  handleTurnCompleted(params?: TurnCompletedNotification['params']): TranslatorEvent[] {
    const ids = {
      threadId: params?.threadId ?? this.threadId,
      turnId: params?.turn?.id ?? this.turnId,
    };
    const events: TranslatorEvent[] = [];
    for (const item of params?.turn?.items ?? []) {
      if (item.type === 'agentMessage') this.agentMessageFallback(item, ids, events);
      else if (item.type === 'plan') this.planFallback(item, ids, events);
    }
    const turn = params?.turn;
    const subtype =
      turn?.status === 'failed'
        ? 'error'
        : turn?.status === 'interrupted'
          ? 'interrupted'
          : 'success';
    events.push({
      type: 'result',
      subtype,
      session_id: this.threadId,
      usage: this.tokenUsage(),
      errorMessage: turnErrorMessage(turn?.error),
    } as AgentEvent);
    return events;
  }

  getUsage(): { inputTokens: number; outputTokens: number } {
    return { inputTokens: this.usage.inputTokens, outputTokens: this.usage.outputTokens };
  }

  setOperationKind(kind: 'exec' | 'compact'): void {
    this.operationKind = kind;
  }

  private now(): string {
    return new Date().toISOString();
  }

  private tokenUsage(): TokenUsage {
    return {
      input_tokens: this.usage.inputTokens,
      output_tokens: this.usage.outputTokens,
      cache_read_tokens: this.usage.cachedInputTokens,
      total_tokens: this.usage.totalTokens,
      context_limit: this.usage.contextLimit,
    };
  }

  private result(subtype: 'success' | 'error' | 'interrupted'): AgentEvent {
    return {
      type: 'result',
      subtype,
      session_id: this.threadId,
      usage: this.tokenUsage(),
    } as AgentEvent;
  }

  private diff(ids: Ids, fields: Partial<TurnDiffEvent> & { itemId: string }): TurnDiffEvent {
    return {
      type: 'turn_diff',
      ...fields,
      threadId: ids.threadId,
      turnId: ids.turnId,
      timestamp: this.now(),
    };
  }

  private reasoningEntry(id: string): ReasoningEntry {
    let entry = this.reasoningByItem.get(id);
    if (!entry) {
      entry = { content: new Map(), summary: '' };
      this.reasoningByItem.set(id, entry);
    }
    return entry;
  }

  private reasoningSnapshot(entry: ReasoningEntry): string {
    const content = [...entry.content.entries()]
      .sort(([a], [b]) => a - b)
      .map(([, text]) => text)
      .join('\n');
    return entry.summary ? `${content}\n${entry.summary}` : content;
  }

  private reasoningDiff(ids: Ids, itemId: string, entry: ReasoningEntry): TurnDiffEvent {
    return this.diff(ids, { reasoning: this.reasoningSnapshot(entry), itemId });
  }

  private turnStarted(params: TurnStartedNotification['params']): TranslatorEvent[] {
    this.threadId = params.threadId;
    this.turnId = params.turn.id;
    this.usage = { inputTokens: 0, outputTokens: 0 };
    for (const map of [
      this.textByItem,
      this.reasoningByItem,
      this.toolOutputByItem,
      this.toolItemMeta,
      this.planByItem,
      this.fileChangeItems,
      this.pendingFileApprovalByItemId,
    ])
      map.clear();
    this.finalTextItems.clear();
    this.startedToolItems.clear();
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

  private agentMessageDelta(params: AgentMessageDeltaNotification['params']): TranslatorEvent[] {
    const next = (this.textByItem.get(params.itemId) ?? '') + params.delta;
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
    return [this.diff(params, { text: next, itemId: params.itemId })];
  }

  private reasoningSummaryDelta(
    params: ReasoningSummaryTextDeltaNotification['params'],
  ): TranslatorEvent[] {
    const entry = this.reasoningEntry(params.itemId);
    entry.summary += params.delta;
    return [this.reasoningDiff(params, params.itemId, entry)];
  }

  private reasoningTextDelta(params: ReasoningTextDeltaNotification['params']): TranslatorEvent[] {
    const entry = this.reasoningEntry(params.itemId);
    const index = params.contentIndex ?? 0;
    entry.content.set(index, (entry.content.get(index) ?? '') + params.delta);
    return [this.reasoningDiff(params, params.itemId, entry)];
  }

  private commandOutputDelta(
    params: CommandExecutionOutputDeltaNotification['params'],
  ): TranslatorEvent[] {
    const next = (this.toolOutputByItem.get(params.itemId) ?? '') + params.delta;
    this.toolOutputByItem.set(params.itemId, next);
    return [
      this.diff(params, {
        toolOutput: next,
        ...this.toolItemMeta.get(params.itemId),
        itemId: params.itemId,
      }),
    ];
  }

  private planDelta(params: PlanDeltaNotification['params']): TranslatorEvent[] {
    const next = (this.planByItem.get(params.itemId) ?? '') + params.delta;
    this.planByItem.set(params.itemId, next);
    return [this.diff(params, { plan: next, itemId: params.itemId })];
  }

  private tokenUsageUpdated(
    params: ThreadTokenUsageUpdatedNotification['params'],
  ): TranslatorEvent[] {
    if (params.turnId && this.turnId && params.turnId !== this.turnId) return [];
    const lastUsage = toCodexUsage(params.tokenUsage.last);
    const totalUsage = params.tokenUsage.total ? toCodexUsage(params.tokenUsage.total) : undefined;
    this.usage.contextLimit = params.tokenUsage.modelContextWindow ?? this.usage.contextLimit;
    const repeated =
      this.lastSampling !== undefined &&
      sameCodexUsage(lastUsage, this.lastSampling.last) &&
      totalUsage !== undefined &&
      sameCodexUsage(totalUsage, this.lastSampling.total);
    const watermark = lastUsage.input === 0 && lastUsage.cached === 0 && lastUsage.output === 0;
    if (repeated || watermark) return [];
    if (totalUsage !== undefined && !isContextWindowSentinel(totalUsage)) {
      this.lastSampling = { last: lastUsage, total: totalUsage };
    }
    if (params.tokenUsage.last.cachedInputTokens === undefined) {
      this.usage.inputTokens += lastUsage.input;
    } else {
      const parts = splitCachedInput(lastUsage);
      this.usage.inputTokens += parts.input;
      this.usage.cachedInputTokens = (this.usage.cachedInputTokens ?? 0) + parts.cached;
    }
    this.usage.outputTokens += lastUsage.output;
    this.usage.totalTokens = (this.usage.totalTokens ?? 0) + lastUsage.total;
    return [];
  }

  private warning(params: WarningNotification['params']): TranslatorEvent[] {
    return [{ type: 'notice', level: 'warn', text: params.message, timestamp: this.now() }];
  }

  private modelRerouted(params: ModelReroutedNotification['params']): TranslatorEvent[] {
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

  private planUpdated(params: TurnPlanUpdatedNotification['params']): TranslatorEvent[] {
    const plan = params.plan.map((entry) => ({
      title: entry.step,
      status: entry.status === 'inProgress' ? 'in_progress' : entry.status,
    }));
    return [{ type: 'plan', plan: renderPlanMarkdown(plan), timestamp: this.now() }];
  }

  private errorNotification(params: ErrorNotification['params']): TranslatorEvent[] {
    if (params.willRetry) return [];
    return [
      {
        type: 'result',
        subtype: 'error',
        session_id: this.threadId,
        errorMessage: turnErrorMessage(params.error) ?? 'Codex app-server error',
      } as AgentEvent,
    ];
  }

  private requestResolved(params: ServerRequestResolvedNotification['params']): TranslatorEvent[] {
    return [
      {
        type: 'approval_resolved',
        requestId: params.requestId,
        outcome: 'resolved',
        timestamp: this.now(),
      } as ApprovalResolvedEvent,
    ];
  }

  private itemStarted(params: ItemStartedNotification['params']): TranslatorEvent[] {
    const item = params.item;
    if (item.type === 'agentMessage') {
      if ((item as { phase?: string | null }).phase !== 'final_answer') return [];
      this.finalTextItems.add(item.id);
      const text = (item as { text?: string }).text ?? '';
      if (!text) return [];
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
    if (item.type === 'fileChange' && Array.isArray(item.changes)) {
      this.fileChangeItems.set(item.id, item.changes);
      const pending = this.pendingFileApprovalByItemId.get(item.id);
      const fileChanges = normalizeFileChanges(item.changes);
      if (pending) {
        this.pendingFileApprovalByItemId.delete(item.id);
        if (fileChanges.length > 0) {
          return [
            {
              type: 'approval_view_updated',
              requestId: pending.requestId,
              view: { ...pending.view, fileChanges },
              timestamp: this.now(),
            } as ApprovalViewUpdatedEvent,
            this.diff(params, { fileChanges, itemId: item.id }),
          ];
        }
      }
      return [this.diff(params, { fileChanges, itemId: item.id })];
    }
    const meta = this.toolMetaOf(item);
    if (!meta) return [];
    this.startedToolItems.add(item.id);
    this.toolItemMeta.set(item.id, meta);
    return [this.diff(params, { toolOutput: '', ...meta, itemId: item.id })];
  }

  private toolMetaOf(item: ThreadItem): ToolItemMeta | undefined {
    if (item.type === 'commandExecution') {
      return {
        toolName: 'Bash',
        toolInput: { command: item.command, ...(item.cwd ? { cwd: item.cwd } : {}) },
        toolHint: 'shell',
      };
    }
    if (item.type === 'webSearch') {
      return { toolName: 'WebSearch', toolInput: { query: item.query }, toolHint: 'web' };
    }
    if (item.type === 'mcpToolCall') {
      const mcp = item as McpToolCallItem;
      return {
        toolName: `mcp__${mcp.server}__${mcp.tool}`,
        toolInput: mcp.arguments ?? {},
        toolHint: 'search',
      };
    }
    if (item.type === 'dynamicToolCall') {
      const dynamic = item as DynamicToolCallItem;
      return { toolName: dynamic.tool, toolInput: dynamic.arguments ?? {} };
    }
    return undefined;
  }

  private itemCompleted(params: ItemCompletedNotification['params']): TranslatorEvent[] {
    const item = params.item;
    const events = this.completedEvents(item, params);
    if (events) return events;
    if (!this.startedToolItems.has(item.id)) return [];
    const meta = this.toolItemMeta.get(item.id);
    this.toolItemMeta.delete(item.id);
    this.startedToolItems.delete(item.id);
    return [
      this.diff(params, {
        toolOutput: this.toolOutputByItem.get(item.id) ?? '',
        ...meta,
        itemId: item.id,
        complete: true,
      }),
    ];
  }

  private completedEvents(
    item: ThreadItem,
    params: ItemCompletedNotification['params'],
  ): TranslatorEvent[] | undefined {
    if (item.type === 'fileChange') {
      const changes = (item as { changes?: FileUpdateChange[] }).changes;
      if (!Array.isArray(changes)) return undefined;
      this.fileChangeItems.set(item.id, changes);
      return [
        this.diff(params, {
          fileChanges: normalizeFileChanges(changes),
          itemId: item.id,
          complete: true,
        }),
      ];
    }
    if (item.type === 'reasoning') {
      const content = Array.isArray(item.content) ? item.content : [];
      const summary = Array.isArray(item.summary) ? item.summary : [];
      if (content.length === 0 && summary.length === 0) return undefined;
      const entry = this.reasoningEntry(item.id);
      entry.content = new Map(content.map((text, index) => [index, text]));
      entry.summary = summary.join('\n');
      return [
        this.diff(params, {
          reasoning: this.reasoningSnapshot(entry),
          itemId: item.id,
          complete: true,
        }),
      ];
    }
    if (item.type === 'commandExecution') {
      const accumulated = this.toolOutputByItem.get(item.id) ?? '';
      const aggregated = (item as { aggregatedOutput?: string | null }).aggregatedOutput;
      const authoritative = aggregated != null ? String(aggregated) : accumulated;
      if (!authoritative && !this.startedToolItems.has(item.id)) return [];
      this.toolOutputByItem.set(item.id, authoritative);
      const meta = this.toolItemMeta.get(item.id);
      this.toolItemMeta.delete(item.id);
      return [
        this.diff(params, {
          toolOutput: authoritative,
          ...meta,
          itemId: item.id,
          complete: true,
          toolStatus: commandStatus((item as { status?: string | null }).status),
        }),
      ];
    }
    if (item.type === 'agentMessage') {
      const text = (item as { text?: string }).text ?? '';
      const accumulated = this.textByItem.get(item.id) ?? '';
      if (!text && !accumulated) return undefined;
      const finalText = text || accumulated;
      this.textByItem.set(item.id, finalText);
      if (
        (item as { phase?: string | null }).phase === 'final_answer' ||
        this.finalTextItems.has(item.id)
      ) {
        this.finalTextItems.delete(item.id);
        return [
          {
            type: 'final_answer',
            text: finalText,
            itemId: item.id,
            complete: true,
            timestamp: this.now(),
          } as FinalAnswerEvent,
        ];
      }
      return [this.diff(params, { text: finalText, itemId: item.id, complete: true })];
    }
    if (item.type === 'plan') {
      const text = (item as { text?: string }).text ?? '';
      if (!text) return undefined;
      this.planByItem.set(item.id, text);
      return [this.diff(params, { plan: text, itemId: item.id, complete: true })];
    }
    return undefined;
  }

  private agentMessageFallback(item: ThreadItem, ids: Ids, events: TranslatorEvent[]): void {
    const text = (item as { text?: string }).text ?? '';
    if (!text || this.textByItem.get(item.id) === text) return;
    this.textByItem.set(item.id, text);
    if ((item as { phase?: string | null }).phase === 'final_answer') {
      events.push({
        type: 'final_answer',
        text,
        itemId: item.id,
        complete: true,
        timestamp: this.now(),
      } as FinalAnswerEvent);
    } else {
      events.push(this.diff(ids, { text, itemId: item.id, complete: true }));
    }
  }

  private planFallback(item: ThreadItem, ids: Ids, events: TranslatorEvent[]): void {
    const text = (item as { text?: string }).text ?? '';
    if (!text || this.planByItem.get(item.id) === text) return;
    this.planByItem.set(item.id, text);
    events.push(this.diff(ids, { plan: text, itemId: item.id, complete: true }));
  }

  private approvalEvent(
    requestId: number | string,
    kind: ApprovalView['kind'],
    params: { threadId: string; turnId: string; itemId: string },
    view: ApprovalView,
  ): ApprovalRequestedEvent {
    return {
      type: 'approval_requested',
      requestId,
      kind,
      threadId: params.threadId,
      turnId: params.turnId,
      itemId: params.itemId,
      view,
      timestamp: this.now(),
    } as ApprovalRequestedEvent;
  }

  private commandApproval(
    requestId: number | string,
    params: CommandExecutionRequestApprovalParams,
  ): TranslatorEvent[] {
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
    return [this.approvalEvent(requestId, 'command', params, view)];
  }

  private fileApproval(
    requestId: number | string,
    params: FileChangeRequestApprovalParams,
  ): TranslatorEvent[] {
    const stored = this.fileChangeItems.get(params.itemId);
    const fileChanges = stored
      ? normalizeFileChanges(stored)
      : params.grantRoot
        ? [{ path: params.grantRoot, kind: 'update' as const, diff: '' }]
        : undefined;
    const view: ApprovalView = {
      requestId,
      kind: 'file',
      fileChanges,
      reason: params.reason ?? undefined,
      availableDecisions: ['accept', 'acceptForSession', 'decline', 'cancel'],
    };
    if (!stored) {
      this.pendingFileApprovalByItemId.set(params.itemId, { requestId, view });
    }
    return [this.approvalEvent(requestId, 'file', params, view)];
  }

  private permissionsApproval(
    requestId: number | string,
    params: PermissionsRequestApprovalParams,
  ): TranslatorEvent[] {
    const view: ApprovalView = {
      requestId,
      kind: 'permissions',
      reason: params.reason ?? undefined,
      availableDecisions: ['accept', 'decline', 'cancel'],
      permissions: { items: permissionItemsOf(params.permissions) },
    };
    return [this.approvalEvent(requestId, 'permissions', params, view)];
  }

  private requestUserInput(
    requestId: number | string,
    params: ToolRequestUserInputParams,
  ): TranslatorEvent[] {
    const questions = params.questions
      .map(questionOf)
      .filter((question): question is UserQuestion => question !== null);
    if (questions.length === 0) return [];
    return [
      makeQuestionApprovalEvent(requestId, questions, params.threadId, {
        timeoutMs: params.autoResolutionMs ?? undefined,
      }),
    ];
  }
}
