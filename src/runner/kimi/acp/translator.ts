/**
 * KimiAcpTranslator: translates ACP session/update notifications and session/request_permission server
 * requests into Agen…
 */

import type { ApprovalView, UserQuestion } from '../../types.js';
import { makeQuestionApprovalEvent } from '../../question-common.js';
import {
  type RequestPermissionParams,
  type ElicitationCreateParams,
  type AgentMessageChunkEvent,
  type AgentThoughtChunkEvent,
} from '../../common/acp/protocol-types.js';
import {
  deriveAcpAvailableDecisions,
  truncateWithEllipsis,
} from '../../common/acp/acp-approval.js';
import { getLogger } from '../../../logger/index.js';
import { BaseAcpTranslator, type AcpTranslatorEvent } from '../../common/acp/base-translator.js';

/**
 * Fixed snapshot item ids: ACP has exactly one text stream and one thinking stream per turn (no itemId on the
 * wire), so t…
 */
const TEXT_ITEM_ID = 'text';
const THINKING_ITEM_ID = 'thinking';

// =============================================================================
// Translator
// =============================================================================

export class KimiAcpTranslator extends BaseAcpTranslator {
  protected readonly logTag = 'kimi-acp-translator';

  /**
   * 非终态 tool_call_update 不附带空 tool_result：kimi 非 Bash 工具的 in-progress 只带流式 args（rawOutput
   * 缺省 → content ''），空 tool_result 会让…
   */
  protected override emitToolResultForNonTerminalUpdate(content: unknown): boolean {
    return !(content === undefined || content === null || content === '');
  }

  /** Accumulated text per tool-call or message (keyed by a logical item id). */
  private textByItem = new Map<string, string>();
  /** Accumulated thinking per item. */
  private thinkingByItem = new Map<string, string>();

  // =========================================================================
  // Content channel: wire deltas → turn_diff snapshots
  // =========================================================================

  protected override handleAgentMessageChunk(
    event: AgentMessageChunkEvent,
    sessionId: string,
  ): AcpTranslatorEvent[] {
    // kimi 无 itemId，固定 'text' 单流；wire 是 delta，必须累积成 turn_diff 快照
    // （reducer 原地替换）。按 assistant/text 发全文会被追加，卡片重复。
    return this.appendTurnDiffSnapshot(TEXT_ITEM_ID, 'text', event.content.text, sessionId);
  }

  protected override handleAgentThoughtChunk(
    event: AgentThoughtChunkEvent,
    sessionId: string,
  ): AcpTranslatorEvent[] {
    // 与正文同口径：delta 累积成 reasoning 快照，避免 thinking 被追加。
    return this.appendTurnDiffSnapshot(
      THINKING_ITEM_ID,
      'reasoning',
      event.content.text,
      sessionId,
    );
  }

  /**
   * delta→snapshot 公共机制（text / reasoning 两通道共用）：按 itemId 累积 wire delta，emit 整段 turn_diff
   * 快照（reducer 原地替换而非追加）。
   */
  private appendTurnDiffSnapshot(
    itemId: string,
    field: 'text' | 'reasoning',
    delta: string,
    sessionId: string,
  ): AcpTranslatorEvent[] {
    const store = field === 'text' ? this.textByItem : this.thinkingByItem;
    const next = (store.get(itemId) ?? '') + delta;
    store.set(itemId, next);
    const base = {
      type: 'turn_diff' as const,
      itemId,
      threadId: sessionId,
      turnId: this.currentTurnId,
      timestamp: new Date().toISOString(),
      refreshTimestamp: true,
    };
    return [field === 'text' ? { ...base, text: next } : { ...base, reasoning: next }];
  }

  // =========================================================================
  // Approval + question elicitation
  // =========================================================================

  protected override handleRequestPermission(
    requestId: number | string,
    params: RequestPermissionParams,
  ): AcpTranslatorEvent[] {
    // §5.4 升级：question elicitation 识别（isQuestion 标记 / AskUserQuestion
    // toolCall 标题 / q{n}_opt_* 选项命名空间）→ 渲染为提问卡；无法解析的
    // 退化形态（无 toolCall 也无选项）仍返回 [] 由 runner 自动响应 cancelled。
    const toolCall = params.toolCall;
    const questionMarker =
      params.isQuestion === true ||
      toolCall?.title === 'AskUserQuestion' ||
      optionIdsMatchQuestionNamespace(params.options);
    if (questionMarker) {
      return this.handlePermissionQuestion(requestId, params);
    }
    // §5.4：无 toolCall 且无提问标记 → 无法构成审批视图，返回 [] 由 runner
    // 自动响应 cancelled（服务端不会悬挂）。
    if (!toolCall) {
      getLogger().info(
        `[kimi-acp-translator] permission request without toolCall, auto-responding cancelled (requestId=${requestId})`,
      );
      return [];
    }

    // 命令恢复（kimi 0.42.0）：审批门在 tool.call.started
    // 之前触发，request_permission 的 toolCall 只有 title（"Bash"）+ content
    // 里一句截断摘要（"Requesting approval to Running: <cmd>…"），无 rawInput；
    // 完整命令只从审批前的 tool_call/tool_call_update 流式 args 累积文本拿到
    // （基类按 toolCallId 追踪）。解析顺序：流式 args JSON 的 command 字段 →
    // title；流式缺失时退回 content 摘要放进 reason（旧版 kimi 不推 delta）。
    const tracked =
      typeof toolCall.toolCallId === 'string'
        ? this.getTrackedToolCallArgs(toolCall.toolCallId)
        : undefined;
    const argsCommand = tracked ? extractCommandFromArgsText(tracked) : undefined;
    const rawInput =
      typeof toolCall.rawInput === 'string' && toolCall.rawInput.length > 0
        ? toolCall.rawInput
        : undefined;
    const summary = extractPermissionSummaryText(toolCall.content);

    const view: ApprovalView = {
      requestId,
      kind: 'command',
      command: argsCommand ?? toolCall.title ?? undefined,
      reason: argsCommand
        ? undefined
        : rawInput
          ? truncateWithEllipsis(rawInput, 200)
          : summary
            ? truncateWithEllipsis(summary, 200)
            : undefined,
      // 从服务端 options kind 派生——带 approve_always（或 allow_always）
      // 才提供「本会话总是允许」（acceptForSession）；否则与旧行为一致。
      availableDecisions: deriveAcpAvailableDecisions(params.options ?? []),
    };

    return this.approvalRequestedEvents(requestId, params.sessionId, view);
  }

  /**
   * Kimi elicitation form 的属性解析：type:array → 多选；oneOf/anyOf const →选项 label；title →
   * header??question。 — form 会丢弃非声明选项值 → isOther=false（卡片隐藏自定义答案输入）。
   */
  protected override handleElicitationCreate(
    requestId: number | string,
    params: ElicitationCreateParams,
  ): AcpTranslatorEvent[] {
    return this.buildElicitationQuestionEvent(requestId, params, (prop) =>
      this.elicitationPropertyToQuestion(prop, { optionDescriptions: true }),
    );
  }

  /**
   * request_permission 兜底桥（elicitation/create 失败或旧版 kimi）：选项为 q{n}_opt_{i}（allow_once，label
   * 直取 name）+ q{n}_skip（reject_once…
   */
  private handlePermissionQuestion(
    requestId: number | string,
    params: RequestPermissionParams,
  ): AcpTranslatorEvent[] {
    const selectable = (params.options ?? []).filter((opt) => /^q\d+_opt_\d+$/.test(opt.optionId));
    if (selectable.length === 0) {
      getLogger().info(
        `[kimi-acp-translator] question elicitation unparseable, auto-responding cancelled (requestId=${requestId})`,
      );
      return [];
    }
    const questionText = extractQuestionText(params.toolCall);
    const questions: UserQuestion[] = [
      {
        question: questionText,
        isOther: false,
        options: selectable.map((opt) => ({ label: opt.name })),
      },
    ];
    return [makeQuestionApprovalEvent(requestId, questions, params.sessionId)];
  }
}

// =============================================================================
// Helpers
// =============================================================================

/** elicitation schema property → UserQuestion（无法解析返回 null）。 */
/** 选项命名空间是否匹配 kimi question 桥（q{n}_opt_{i} / q{n}_skip）。 */
function optionIdsMatchQuestionNamespace(options?: Array<{ optionId: string }>): boolean {
  return (options ?? []).some((opt) => /^q\d+_(opt_\d+|skip)$/.test(opt.optionId));
}

/** 从 AskUserQuestion toolCall 提取题面（content 文本优先，标题兜底）。 */
function extractQuestionText(toolCall: RequestPermissionParams['toolCall']): string {
  const content = toolCall?.content;
  if (Array.isArray(content)) {
    for (const block of content) {
      const text = (block as { content?: { text?: string } }).content?.text;
      if (typeof text === 'string' && text.trim()) return text.trim();
    }
  }
  return toolCall?.title?.trim() || '请选择';
}

/**
 * 从流式累积的 args 文本恢复命令：完整 JSON 且含 string command 字段时取该
 * 字段；否则（非 Bash 工具 / 防御性半截 JSON）返回原文。
 */
function extractCommandFromArgsText(argsText: string): string {
  try {
    const parsed: unknown = JSON.parse(argsText);
    if (parsed && typeof parsed === 'object') {
      const command = (parsed as { command?: unknown }).command;
      if (typeof command === 'string' && command.length > 0) return command;
    }
  } catch {
    // 半截 JSON（审批正常在 args 流式完成后才到，此处纯防御）——用原文。
  }
  return argsText;
}

/**
 * request_permission toolCall.content 里的摘要文本（kimi 0.42："Requesting approval to Running: <cmd>…"，约 64
 * 字符截断）。
 */
function extractPermissionSummaryText(content: unknown): string | undefined {
  if (!Array.isArray(content)) return undefined;
  let text = '';
  let found = false;
  for (const block of content) {
    const t = (block as { type?: string; content?: { type?: string; text?: unknown } })?.content
      ?.text;
    if (typeof t === 'string' && t.length > 0) {
      text += t;
      found = true;
    }
  }
  return found ? text : undefined;
}
