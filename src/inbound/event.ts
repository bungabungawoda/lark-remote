/**
 * 装配器事件（设计依据见 `docs/zh/architecture/inbound-unified-input-design.md`）。 — 因此媒体事件携带一个
 * **outcome promise**：装配器立刻知道「本 turn 还有 in-flight 下载」，窗口到期后等它落定再 commit（§5.2）。
 *
 * 事件由 connector 的 `decodeInboundMessage()` 按飞书原始 msg_type 解码产出：
 * 用户文本、拒绝项（不支持的消息类型）都在解码层定型，装配器不再从文本里猜占位符。
 */

import type { MediaOutcome } from './turn.js';

/** 拒绝项分类：只决定回执文案与排障字段，由 msg_type/结构化字段决定，与消息正文无关。 */
export type RejectionKind =
  | 'image'
  | 'file'
  | 'video'
  | 'audio'
  | 'sticker'
  | 'share'
  | 'location'
  | 'folder'
  | 'vote'
  | 'todo'
  | 'meeting'
  | 'calendar'
  | 'hongbao'
  | 'forwarded'
  | 'unsupported';

/** 解码层给出的拒绝项：面向人的说明 + 分类。 */
export interface InboundRejection {
  kind: RejectionKind;
  reason: string;
}

interface InboundEventBase {
  userId: string;
  chatId: string;
  messageId: string;
  replyToMessageId?: string;
  /** 飞书原始 msg_type（`text` / `image` / `post` / `merge_forward` …）。 */
  rawContentType: string;
}

interface TextInboundEvent extends InboundEventBase {
  kind: 'text';
  /** 解码后的用户文本（可为空串：整条消息只有拒绝项）。 */
  text: string;
  /** 该消息类型的明确拒绝项（由 `decodeInboundMessage` 按 msg_type 给出）。 */
  rejection?: InboundRejection;
}

interface MediaInboundEvent extends InboundEventBase {
  kind: 'media';
  /** 下载 + 落盘结果；装配器在窗口到期后等它落定才 commit。 */
  outcome: Promise<MediaOutcome>;
}

interface RejectedInboundEvent extends InboundEventBase {
  kind: 'rejected';
  /** 面向人的说明（如「入站媒体保存已关闭」）。 */
  reason: string;
  /** 拒绝项的 kind（默认 `unsupported`）。 */
  rejectedKind?: RejectionKind;
}

export type InboundEvent = TextInboundEvent | MediaInboundEvent | RejectedInboundEvent;
