/**
 * CodebuddyAcpTranslator: translates CodeBuddy ACP session/update notifications and session/request_permission
 * server req…
 */

import type { UserQuestion } from '../../types.js';
import type {
  AgentThoughtChunkEvent,
  RequestPermissionParams,
  ToolCallUpdateEvent,
  UsageUpdateEvent,
} from '../../common/acp/protocol-types.js';
import { makeQuestionApprovalEvent } from '../../question-common.js';
import {
  BaseAcpTranslator,
  textFromRawOutput,
  type AcpTranslatorEvent,
} from '../../common/acp/base-translator.js';

/** CodeBuddy AskUserQuestion 的 ACP 扩展方法（server → client 反向 RPC）。 */
export const CODEBUDDY_QUESTION_METHOD = '_codebuddy.ai/question';

export class CodebuddyAcpTranslator extends BaseAcpTranslator {
  protected readonly logTag = 'codebuddy-acp-translator';
  protected readonly toolArgsFromContent = false;

  /** 本 turn 的 live flow 累加器（translator 按 turn 新建 → 实例即 turn 生命周期）。 */
  private readonly turnFlow: TurnFlow = { input: 0, output: 0, cacheRead: 0, total: 0 };

  /**
   * thinking 增量的分块身份：CodeBuddy 真机（2.142.0）的 agent_thought_chunk
   * 不带 `messageId`，块身份藏在 `_meta['codebuddy.ai/messageId']`。
   */
  protected override thoughtItemId(event: AgentThoughtChunkEvent): string | undefined {
    return event.messageId ?? thoughtItemIdFromMeta(event);
  }

  /** CodeBuddy 私有扩展方法：AskUserQuestion 的结构化提问。 */
  protected override handleOtherServerRequest(
    requestId: number | string,
    method: string,
    params: unknown,
  ): AcpTranslatorEvent[] {
    if (method !== CODEBUDDY_QUESTION_METHOD) return [];
    const questions = codebuddyQuestionsFromParams(params);
    if (questions.length === 0) return [];
    return [makeQuestionApprovalEvent(requestId, questions, sessionIdFromParams(params))];
  }

  protected override handleRequestPermission(
    requestId: number | string,
    params: RequestPermissionParams,
  ): AcpTranslatorEvent[] {
    const toolCall = params.toolCall;
    const toolName = toolCall
      ? toolNameFromMeta(toolCall as { _meta?: Record<string, unknown> })
      : undefined;
    const question = toolCall ? codebuddyQuestionPermissionContext(params) : undefined;
    if (question) {
      return [makeQuestionApprovalEvent(requestId, question.questions, question.sessionId)];
    }
    return this.handleRawInputPermission(requestId, params, { toolName });
  }

  /**
   * tool_result 内容提取：CodeBuddy 的 rawOutput 是对象 `{type:'text', text:'Stdout: …'}`（真机 2.142.0
   * 实测），直接透传会把对象整个塞进卡片——取 `.text`；字…
   */
  protected override extractToolResultContent(event: ToolCallUpdateEvent): unknown {
    return textFromRawOutput(event.rawOutput);
  }

  /**
   * usage_update 的真量提取：CodeBuddy 的 `used/size` 恒为 0，token 明细在 `_meta.usage`（OpenAI
   * 风格，真机实测）。 — 一 turn 有多次模型请求 = 多条 usage_update，translator 按 turn 新建实例 →
   * 实例内累加即为本 turn flow （§9.21：多步 run 只取末条会低报）。
   */
  protected override onUsageSample(event: UsageUpdateEvent): void {
    const metaUsage = (event as { _meta?: { usage?: Record<string, unknown> } })._meta?.usage;
    if (!metaUsage || typeof metaUsage !== 'object') return;
    const flow = usageFromMeta(metaUsage);
    this.turnFlow.input += flow.input;
    this.turnFlow.cacheRead += flow.cacheRead;
    this.turnFlow.output += flow.output;
    this.turnFlow.total += flow.total;
    this.hasLiveUsage = true;
    this.liveUsage = {
      input_tokens: this.turnFlow.input,
      output_tokens: this.turnFlow.output,
      total_tokens: this.turnFlow.total,
      ...(event.size > 0 ? { context_limit: event.size } : {}),
      ...(this.turnFlow.cacheRead > 0 ? { cache_read_tokens: this.turnFlow.cacheRead } : {}),
    } as typeof this.liveUsage;
  }
}

/** 一 turn 内逐模型请求累加的 flow（translator 按 turn 新建 → 实例即 turn 生命周期）。 */
interface TurnFlow {
  input: number;
  output: number;
  cacheRead: number;
  total: number;
}

/**
 * E7：审批卡片 command / reason 的候选回退链实现单源于 base-translator；
 * 这里保留 re-export 维持 codebuddy 测试与调用方的导入路径。
 */
export { approvalCommandFrom, approvalReasonFrom } from '../../common/acp/base-translator.js';

/** E8：`_meta.usage`（OpenAI 风格）归一化成本 turn 一条 flow。 */
export function usageFromMeta(metaUsage: Record<string, unknown>): TurnFlow {
  const num = (key: string): number => {
    const v = metaUsage[key];
    return typeof v === 'number' && Number.isFinite(v) ? v : 0;
  };
  const prompt = num('prompt_tokens');
  const cacheHit =
    num('prompt_cache_hit_tokens') ||
    ((metaUsage.prompt_tokens_details as { cached_tokens?: unknown } | null)?.cached_tokens as
      number | undefined) ||
    0;
  const input = num('prompt_cache_miss_tokens') || Math.max(0, prompt - cacheHit);
  return {
    input,
    output: num('completion_tokens'),
    cacheRead: cacheHit,
    total: num('total_tokens'),
  };
}

/** request_permission.toolCall 的 `_meta['codebuddy.ai/toolName']`（真名优先于 title）。 */
function toolNameFromMeta(toolCall: { _meta?: Record<string, unknown> }): string | undefined {
  const value = toolCall._meta?.['codebuddy.ai/toolName'];
  return typeof value === 'string' && value ? value : undefined;
}

/** `_codebuddy.ai/question` 的入参形状（除 schema 外的字段按需读取）。 */
interface CodebuddyQuestionParams {
  sessionId?: unknown;
  schema?: { questions?: unknown };
}

/** sessionId 缺失时回空串（threadId 是诊断字段，不影响提问卡）。 */
function sessionIdFromParams(params: unknown): string {
  const sessionId = (params as CodebuddyQuestionParams | null)?.sessionId;
  return typeof sessionId === 'string' ? sessionId : '';
}

/**
 * `session/request_permission` 里的 AskUserQuestion 识别。 — 只有真名/title 命中、题目可解析且 sessionId +
 * toolCallId 齐全时才返回上下文；否则按普通命令审批处理，避免渲染一张无法回传答案的假提问卡。
 */
export function codebuddyQuestionPermissionContext(params: RequestPermissionParams): {
  sessionId: string;
  toolCallId: string;
  questions: UserQuestion[];
} | null {
  const toolCall = params.toolCall;
  if (!toolCall) return null;
  const toolName = toolNameFromMeta(toolCall as { _meta?: Record<string, unknown> });
  const isAsk =
    toolName === 'AskUserQuestion' ||
    (toolName === undefined && toolCall.title === 'AskUserQuestion');
  if (!isAsk) return null;
  const questions = codebuddyQuestionsFromInput(toolCall.rawInput);
  if (questions.length === 0) return null;
  const sessionId = typeof params.sessionId === 'string' ? params.sessionId : '';
  const toolCallId = typeof toolCall.toolCallId === 'string' ? toolCall.toolCallId : '';
  if (!sessionId || !toolCallId) return null;
  return { sessionId, toolCallId, questions };
}

/** toolCall.rawInput 是模型原始入参（对象或 JSON 字符串），题目在 .questions。 */
function codebuddyQuestionsFromInput(rawInput: unknown): UserQuestion[] {
  return codebuddyQuestionsFromArray(parseRecord(rawInput)?.questions);
}

/** `_codebuddy.ai/question` 的题目在 `schema.questions`。 */
function codebuddyQuestionsFromParams(params: unknown): UserQuestion[] {
  const raw = (params as CodebuddyQuestionParams | null)?.schema?.questions;
  return codebuddyQuestionsFromArray(raw);
}

/** rawInput 兼容 JSON 字符串（老 agent 契约）。 */
function parseRecord(raw: unknown): Record<string, unknown> | undefined {
  let parsed = raw;
  if (typeof parsed === 'string') {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      return undefined;
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
  return parsed as Record<string, unknown>;
}

/** 解析题目数组为公共 UserQuestion[]；缺题干/非对象的条目跳过。 */
function codebuddyQuestionsFromArray(raw: unknown): UserQuestion[] {
  if (!Array.isArray(raw)) return [];
  const questions: UserQuestion[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const q = item as Record<string, unknown>;
    const question = typeof q.question === 'string' ? q.question.trim() : '';
    if (!question) continue;
    const header = typeof q.header === 'string' && q.header.trim() ? q.header.trim() : undefined;
    const options = Array.isArray(q.options)
      ? q.options
          .filter(
            (opt): opt is Record<string, unknown> =>
              !!opt && typeof opt === 'object' && !Array.isArray(opt),
          )
          .map((opt) => ({
            label: typeof opt.label === 'string' ? opt.label : '',
            ...(typeof opt.description === 'string' && opt.description
              ? { description: opt.description }
              : {}),
          }))
          .filter((opt) => opt.label.length > 0)
      : [];
    questions.push({
      ...(typeof q.id === 'string' && q.id ? { id: q.id } : {}),
      question,
      ...(header ? { header } : {}),
      options,
      ...(q.multiSelect === true ? { multiSelect: true } : {}),
    });
  }
  return questions;
}

/** `_meta['codebuddy.ai/messageId']` → thinking 块身份（字段缺失/类型不对 → undefined）。 */
function thoughtItemIdFromMeta(event: AgentThoughtChunkEvent): string | undefined {
  const meta = (event as { _meta?: Record<string, unknown> })._meta;
  const value = meta?.['codebuddy.ai/messageId'];
  return typeof value === 'string' && value ? value : undefined;
}
