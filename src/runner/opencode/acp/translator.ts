/**
 * OpencodeAcpTranslator: translates opencode ACP session/update notifications
 * and session/request_permission server requests into AgentEvents.
 *
 * Extends BaseAcpTranslator (shared envelope dispatch, prompt-response
 * stopReason mapping, tool_call normalization, usage occupancy). opencode's
 * divergence from kimi is the content channel: wire `content.text` IS an
 * incremental delta (opencode acp/event.ts:231-258 handlePartDelta sends
 * `props.delta` verbatim), so text/thinking chunks go straight onto the
 * `assistant` incremental channel — NO accumulation, NO turn_diff snapshot.
 * (Contrast kimi: same field is also a delta but kimi's contract accumulates
 * into turn_diff snapshots. Both end as verbatim text in run-state: the
 * assistant channel appends deltas sharing one `itemId`, the snapshot channel
 * replaces by itemId. opencode's `agent_thought_chunk.messageId`
 * (`<msg>:reasoning:<ordinal>`) IS that block identity — pass it through.)
 *
 * Event mapping (source: opencode acp/service.ts + event.ts + tool.ts,
 * dev@1c965451b5):
 *   agent_message_chunk   → assistant/text delta (content.text passthrough)
 *   agent_thought_chunk   → assistant/thinking delta (content.text passthrough)
 *   tool_call / tool_call_update / usage_update / plan / control-plane noise →
 *                         base class (BaseAcpTranslator; opencode overrides
 *                         tool_result content extraction + session cost)
 *   prompt stopReason:'end_turn'   → result success
 *   prompt stopReason:'cancelled'  → result interrupted (独立终态)
 *   prompt other stopReason/error  → result error
 *   session/request_permission     → approval_requested (optionId echo)
 */

import type { AgentEvent, ApprovalView, UserQuestion } from '../../types.js';
import type {
  ElicitationCreateParams,
  ElicitationEnumOption,
  ElicitationPropertySchema,
  RequestPermissionParams,
  ToolCallUpdateEvent,
} from '../../common/acp/protocol-types.js';
import {
  deriveAcpAvailableDecisions,
  truncateWithEllipsis,
} from '../../common/acp/acp-approval.js';
import { getLogger } from '../../../logger/index.js';
import {
  acpStringify,
  BaseAcpTranslator,
  type AcpTranslatorEvent,
} from '../../common/acp/base-translator.js';

// =============================================================================
// Translator
// =============================================================================

export class OpencodeAcpTranslator extends BaseAcpTranslator {
  protected readonly logTag = 'opencode-acp-translator';
  protected readonly toolArgsFromContent = false;

  // =========================================================================
  // Content channel: wire deltas → assistant incremental channel
  // =========================================================================

  // =========================================================================
  // opencode-specific hooks
  // =========================================================================

  /**
   * opencode rawOutput is an OBJECT (tool.ts): completed →
   * {output, metadata?}; failed → {error, metadata}; in_progress →
   * content[] with shell output snapshot.
   */
  protected override extractToolResultContent(event: ToolCallUpdateEvent): unknown {
    const rawOutput = event.rawOutput;
    if (rawOutput && typeof rawOutput === 'object') {
      const rec = rawOutput as { output?: unknown; error?: unknown };
      if (typeof rec.output === 'string') return rec.output;
      if (typeof rec.error === 'string') return rec.error;
    }
    if (typeof rawOutput === 'string') return rawOutput;
    const content = event.content;
    if (Array.isArray(content)) {
      const texts = content
        .map((item) => {
          const c = (item as { content?: { type?: string; text?: unknown } })?.content;
          return c?.type === 'text' && typeof c.text === 'string' ? c.text : '';
        })
        .filter((t) => t.length > 0);
      if (texts.length > 0) return texts.join('\n');
    }
    return '';
  }

  /**
   * opencode tool args always arrive as rawInput (`XC`/`BP`), never as content
   * text. A tool_call_update's content is the shell OUTPUT snapshot (`WP`), so
   * inheriting the base args-tracking would record output as if it were the
   * command — the corruption this override prevents. Return undefined: nothing
   * to track from content (rawInput tracking in the base still applies).
   */
  /**
   * opencode emits the tool_call while args are still streaming: the part is
   * created with `state:{status:'pending',input:{}}` (decompiled acp service),
   * so the initial title falls back to the tool name (e.g. `bash`) and the card
   * shows no command. The real identity arrives in later tool_call_updates:
   *   - running (`BP`): full rawInput + title = command/path
   *   - completed (`HP`): title only (no kind, no rawInput)
   * Emit a tool_use patch when either carries usable data; the reducer merges
   * it into the existing block by id. Name resolves from kind (`BP`) or the
   * name recorded at tool_call time (`HP`).
   */
  protected override buildToolUseUpdate(event: ToolCallUpdateEvent): AgentEvent | null {
    const raw = event.rawInput;
    let input: unknown = {};
    if (raw !== undefined && raw !== null) {
      if (typeof raw === 'string') {
        try {
          input = JSON.parse(raw);
        } catch {
          input = raw;
        }
      } else {
        input = raw;
      }
    }
    const inputHasKeys =
      input !== null && typeof input === 'object' && Object.keys(input as object).length > 0;
    const title =
      typeof event.title === 'string' && event.title.length > 0 ? event.title : undefined;
    if (!inputHasKeys && !title) return null;

    const kind = typeof event.kind === 'string' ? event.kind : undefined;
    const name = this.toolNameFromKind(kind) ?? this.getToolCallName(event.toolCallId) ?? '';
    const summary = title && title !== name ? title : undefined;
    return {
      type: 'assistant',
      timestamp: new Date().toISOString(),
      message: {
        content: [
          {
            type: 'tool_use',
            id: event.toolCallId,
            name,
            input: inputHasKeys ? input : {},
            ...(summary !== undefined ? { summary } : {}),
          },
        ],
      },
    };
  }

  // =========================================================================
  // Approval
  // =========================================================================

  protected override handleRequestPermission(
    requestId: number | string,
    params: RequestPermissionParams,
  ): AcpTranslatorEvent[] {
    // opencode always sends a toolCall (permission.ts:62-70 — built via
    // permissionToolCall) and has no question elicitation; absent toolCall
    // is treated as unsupported and left to the runner's reject fallback.
    if (!params.toolCall) {
      getLogger().info(
        `[opencode-acp-translator] permission request without toolCall, leaving to runner fallback (requestId=${requestId})`,
      );
      return [];
    }

    const rawInput: unknown = params.toolCall.rawInput;
    const view: ApprovalView = {
      requestId,
      kind: 'command',
      command: params.toolCall.title ?? undefined,
      reason: rawInput ? truncateWithEllipsis(acpStringify(rawInput), 200) : undefined,
      // 从服务端 options kind 派生——带 allow_always（或 approve_always）
      // 才提供「本会话总是允许」（acceptForSession）。
      availableDecisions: deriveAcpAvailableDecisions(params.options ?? []),
    };

    return this.approvalRequestedEvents(requestId, params.sessionId, view);
  }

  /**
   * AskUserQuestion form (initialize declared `elicitation.form`). opencode
   * uses the standard schema: enum values in `oneOf[].const` /
   * `items.anyOf[].const`, `title` as the short header. When a description is
   * present its first line is the full question (qoder/kimi shape); otherwise
   * the title is the question. Unparseable forms are answered `cancel` by the
   * runner.
   */
  protected override handleElicitationCreate(
    requestId: number | string,
    params: ElicitationCreateParams,
  ): AcpTranslatorEvent[] {
    return this.buildElicitationQuestionEvent(requestId, params, opencodeQuestionFromProperty);
  }
}

function opencodeQuestionFromProperty(prop: ElicitationPropertySchema): UserQuestion | null {
  const title = prop.title?.trim();
  if (!title) return null;
  const multiSelect = prop.type === 'array';
  const rawOptions = multiSelect ? prop.items?.anyOf : prop.oneOf;
  const options = (rawOptions ?? [])
    .filter((opt): opt is ElicitationEnumOption => typeof opt?.const === 'string')
    .map((opt) => ({
      label: opt.title?.trim() || opt.const,
      ...(opt.description ? { description: opt.description } : {}),
    }));
  if (options.length === 0) return null;
  const firstLine = prop.description?.split('\n')[0]?.trim();
  const question = firstLine && firstLine !== title ? firstLine : title;
  return { question, header: title, multiSelect, isOther: false, options };
}
