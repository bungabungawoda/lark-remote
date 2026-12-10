/** AskUserQuestion 公共工厂与映射（agent 无关）。 */

import type { ApprovalRequestedEvent, ApprovalView, UserQuestion } from './types.js';

interface QuestionEventOptions {
  /** Per-request 审批超时覆盖（Codex autoResolutionMs）。 */
  timeoutMs?: number;
}

/** 构造标准 question approval_requested 事件。 */
export function makeQuestionApprovalEvent(
  requestId: number | string,
  questions: UserQuestion[],
  threadId: string,
  opts?: QuestionEventOptions,
): ApprovalRequestedEvent {
  const view: ApprovalView = {
    requestId,
    kind: 'question',
    questions,
    availableDecisions: [],
  };
  return {
    type: 'approval_requested',
    requestId,
    kind: 'question',
    threadId,
    turnId: '',
    itemId: '',
    view,
    ...(opts?.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
    timestamp: new Date().toISOString(),
  };
}

/** 按问题顺序把 coordinator 回传的 {问题文本: 值} 展开成索引对齐数组。 */
export function mapAnswersByIndex(
  questions: UserQuestion[],
  answers: Record<string, string | string[]>,
): Array<string | string[] | undefined> {
  return questions.map((q) => answers[q.question]);
}

/**
 * 按问题顺序把答案编码成协议载荷，键名由 keyFor 决定（各 agent
 * 协议不同）：多选题值过滤空串后回数组（全空则整题跳过），单选题取首个字符串。
 */
export function encodeAnswersByIndex(
  questions: UserQuestion[],
  answers: Record<string, string | string[]>,
  keyFor: (index: number) => string,
): Record<string, string | string[]> {
  const byIndex = mapAnswersByIndex(questions, answers);
  const result: Record<string, string | string[]> = {};
  for (let i = 0; i < questions.length; i++) {
    const value = byIndex[i];
    if (value === undefined) continue;
    if (questions[i]!.multiSelect) {
      const values = (Array.isArray(value) ? value : [value]).filter(
        (v): v is string => typeof v === 'string' && v.length > 0,
      );
      if (values.length > 0) result[keyFor(i)] = values;
    } else {
      const single = Array.isArray(value) ? value[0] : value;
      if (typeof single === 'string' && single.length > 0) result[keyFor(i)] = single;
    }
  }
  return result;
}
