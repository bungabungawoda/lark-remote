/**
 * QoderAcpTranslator: translates Qoder ACP session/update notifications, session/request_permission server
 * requests and e…
 */

import type {
  ElicitationCreateParams,
  RequestPermissionParams,
  ToolCallUpdateEvent,
} from '../../common/acp/protocol-types.js';
import {
  BaseAcpTranslator,
  questionFromDescription,
  textFromRawOutput,
  type AcpTranslatorEvent,
} from '../../common/acp/base-translator.js';

export class QoderAcpTranslator extends BaseAcpTranslator {
  protected readonly logTag = 'qoder-acp-translator';
  protected readonly toolArgsFromContent = false;

  protected override handleRequestPermission(
    requestId: number | string,
    params: RequestPermissionParams,
  ): AcpTranslatorEvent[] {
    return this.handleRawInputPermission(requestId, params);
  }

  /**
   * tool_result 内容提取：rawOutput 为对象时取 `.text`（qoder 形状未实测，
   * 沿用 codebuddy 已验证的兜底链），字符串原样，其余空串。
   */
  protected override extractToolResultContent(event: ToolCallUpdateEvent): unknown {
    return textFromRawOutput(event.rawOutput);
  }

  /**
   * Qoder elicitation form 的属性解析：字段 title 是短 header （`header || question`），完整题干在 description
   * 第一行（后续行是 `label: description`…
   */
  protected override handleElicitationCreate(
    requestId: number | string,
    params: ElicitationCreateParams,
  ): AcpTranslatorEvent[] {
    return this.buildElicitationQuestionEvent(requestId, params, (prop) =>
      this.elicitationPropertyToQuestion(prop, {
        question: questionFromDescription,
        optionLabel: (opt) => opt.const,
      }),
    );
  }
}
