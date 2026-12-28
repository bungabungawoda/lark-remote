/**
 * 入站消息结构化解码。
 *
 * 唯一真值是飞书原始 `msg_type`（`rawContentType`）与原始 `message.content` JSON：
 * - `text` 等纯文本类型直接取原文，不剥任何 `<...>`（用户手打 HTML 与 SDK 占位符同形，
 *   渲染成字符串后不可区分，所以不做字符串猜测）；
 * - `post` 按富文本 JSON 元素结构提取文本；
 * - 纯媒体类型由 `resources` 驱动，文本侧为空；
 * - `merge_forward` 只解 SDK 渲染好的 `<forwarded_messages>` 树包装；
 * - 不支持/未知类型按 `msg_type` 表分派，与正文内容无关。
 *
 * 渲染串 `rendered` 只在没有原始 JSON 时作为 post/text/merge_forward 的兜底输入，
 * 且兜底剥离只认 SDK 已知结构标记，不把未知标签当占位符。
 */

import type { InboundRejection, RejectionKind } from './event.js';
import { rejectionFor } from './receipt.js';

/** 只有资源、没有用户文本的消息类型（文本侧不产出任何内容）。 */
const MEDIA_ONLY_TYPES: ReadonlySet<string> = new Set([
  'image',
  'file',
  'audio',
  'video',
  'media',
  'sticker',
]);

/** 固定不支持的 msg_type → 拒绝分类（文案由 `rejectionFor` 统一生成）。 */
const UNSUPPORTED_TYPE_KINDS: Readonly<Record<string, RejectionKind>> = {
  interactive: 'unsupported',
  folder: 'folder',
  share_chat: 'share',
  share_user: 'share',
  location: 'location',
  vote: 'vote',
  todo: 'todo',
  video_chat: 'meeting',
  calendar: 'calendar',
  general_calendar: 'calendar',
  share_calendar_event: 'calendar',
  hongbao: 'hongbao',
};

export interface MentionLike {
  key: string;
  name?: string;
  openId?: string;
  isBot?: boolean;
}

export interface DecodeInboundInput {
  /** 飞书原始 msg_type（`text` / `post` / `image` / `merge_forward` …）。 */
  rawContentType: string;
  /** SDK 渲染串（text 即用户原文；merge_forward 为子消息树；无原始 JSON 时的兜底）。 */
  rendered: string;
  /** 原始事件 `message.content` JSON 字符串（有则优先按结构解析）。 */
  rawContent?: string;
  /** SDK 归一化出的资源是否非空（纯媒体类型缺 key 的降级态据此判拒绝）。 */
  hasResources: boolean;
  /** 资源 fileKey 集合（用于 post `md` 元素里过滤对应的图片标记）。 */
  resourceKeys?: ReadonlySet<string>;
  /** SDK 归一化出的提及（解析 post `at` 元素与剔除机器人提及）。 */
  mentions?: readonly MentionLike[];
}

export interface DecodedInbound {
  /** 交给 agent 的用户文本（空串表示该消息文本侧无内容）。 */
  text: string;
  /** 明确拒绝项（由 msg_type/结构判定，与文本内容无关）。 */
  rejection?: InboundRejection;
  /** 需要打 warn 日志的消息（未知 msg_type）。 */
  warn?: string;
}

const LOCALE_PRIORITY = ['zh_cn', 'en_us', 'ja_jp'] as const;

/** SDK 渲染串里的已知资源/结构标记（只用于无原始 JSON 的兜底与 forwarded 树清理）。 */
const RENDERED_IMAGE_RE = /!\[(?:image)?\]\([^)]*\)/g;
const RENDERED_SELF_CLOSING_RULES: readonly RegExp[] = [
  /<file(?:\s[^<>]*)?\/>/g,
  /<video(?:\s[^<>]*)?\/>/g,
  /<audio(?:\s[^<>]*)?\/>/g,
  /<sticker(?:\s[^<>]*)?\/>/g,
  /<folder(?:\s[^<>]*)?\/>/g,
  /<group_card(?:\s[^<>]*)?\/>/g,
  /<contact_card(?:\s[^<>]*)?\/>/g,
  /<location(?:\s[^<>]*)?\/>/g,
  /<hongbao(?:\s[^<>]*)?\/>/g,
];
const RENDERED_BLOCK_RULES: readonly RegExp[] = [
  /<vote>[\s\S]*?<\/vote>/g,
  /<todo>[\s\S]*?<\/todo>/g,
  /<meeting>[\s\S]*?<\/meeting>/g,
  /<calendar_invite>[\s\S]*?<\/calendar_invite>/g,
  /<calendar_share>[\s\S]*?<\/calendar_share>/g,
  /<calendar>[\s\S]*?<\/calendar>/g,
];
const RENDERED_AT_RE = /<at(?:\s[^<>]*)?>([\s\S]*?)<\/at>/g;
const RENDERED_BRACKET_FALLBACK_RE =
  /\[(?:unsupported message|rich text message|interactive card|image|file|video|audio|sticker|system message|folder)\]/g;

/**
 * 清理 SDK 渲染串里的已知结构标记：保留用户可见文本与未知标签（用户 HTML），
 * 只移除 SDK 自己生成的资源/结构标记，并压掉行尾空白。
 */
function stripKnownRenderedMarkers(text: string): string {
  let working = text;
  working = working.replace(RENDERED_IMAGE_RE, '');
  for (const re of RENDERED_SELF_CLOSING_RULES) {
    working = working.replace(re, '');
  }
  for (const re of RENDERED_BLOCK_RULES) {
    working = working.replace(re, '');
  }
  working = working.replace(RENDERED_AT_RE, (_match, inner: string) => inner);
  working = working.replace(RENDERED_BRACKET_FALLBACK_RE, '');
  const lines = working.split('\n').map((line) => line.trimEnd());
  return lines
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function isFallbackBracketToken(rendered: string): boolean {
  return /^\[(?:unsupported message|rich text message|system message)\]$/.test(rendered.trim());
}

function applyStyle(text: string, style: unknown): string {
  if (!Array.isArray(style) || style.length === 0) return text;
  let out = text;
  for (const item of style) {
    if (item === 'bold') out = `**${out}**`;
    else if (item === 'italic') out = `*${out}*`;
    else if (item === 'underline') out = `<u>${out}</u>`;
    else if (item === 'lineThrough' || item === 'strikethrough') out = `~~${out}~~`;
    else if (item === 'codeInline' || item === 'code') out = `\`${out}\``;
  }
  return out;
}

function unwrapPostLocale(parsed: Record<string, unknown>): Record<string, unknown> | undefined {
  if ('title' in parsed || 'content' in parsed) return parsed;
  for (const loc of LOCALE_PRIORITY) {
    const hit = parsed[loc];
    if (hit != null && typeof hit === 'object' && !Array.isArray(hit)) {
      return hit as Record<string, unknown>;
    }
  }
  const firstKey = Object.keys(parsed)[0];
  if (firstKey) {
    const first = parsed[firstKey];
    if (first != null && typeof first === 'object' && !Array.isArray(first)) {
      return first as Record<string, unknown>;
    }
  }
  return undefined;
}

function renderPostAt(el: Record<string, unknown>, mentions: readonly MentionLike[]): string {
  const userId = typeof el.user_id === 'string' ? el.user_id : '';
  if (userId === 'all' || userId === 'all_members') return '@all';
  const info = mentions.find((m) => m.openId === userId || m.key === userId);
  if (info) {
    if (info.isBot) return '';
    return info.name ? `@${info.name}` : info.key;
  }
  if (typeof el.user_name === 'string' && el.user_name) return `@${el.user_name}`;
  return userId ? `@${userId}` : '';
}

function renderPostMd(
  text: string,
  mentions: readonly MentionLike[],
  resourceKeys: ReadonlySet<string> | undefined,
): string {
  const parts = text.split('```');
  for (let i = 0; i < parts.length; i += 1) {
    const inside = i % 2 === 1 && !(parts.length % 2 === 0 && i === parts.length - 1);
    if (inside) continue;
    let segment = parts[i] ?? '';
    // `<at user_id="…">name</at>`：与 SDK processMdText 同口径转成 @name / @all。
    segment = segment.replace(
      /<at(\s+)user_id(\s*)=(\s*)"(.*?)">(.*?)<\/at>/g,
      (_m, _s1, _s2, _s3, userId: string, name: string) => {
        if (userId === 'all' || userId === 'all_members') return '@all';
        return name ? `@${name}` : `@${userId}`;
      },
    );
    // 富文本 md 元素里随资源一起落盘的图片标记：只移除资源键匹配的，不误删用户手打链接。
    if (resourceKeys) {
      segment = segment.replace(/!\[[^\]]*\]\(([^)]+)\)/g, (match, key: string) =>
        resourceKeys.has(key) ? '' : match,
      );
    }
    parts[i] = segment;
  }
  return parts.join('```');
}

function renderPostElement(
  el: unknown,
  mentions: readonly MentionLike[],
  resourceKeys: ReadonlySet<string> | undefined,
): string {
  if (el == null || typeof el !== 'object') return '';
  const node = el as Record<string, unknown>;
  const tag = typeof node.tag === 'string' ? node.tag : '';
  const text = typeof node.text === 'string' ? node.text : '';
  switch (tag) {
    case 'text':
      return applyStyle(text, node.style);
    case 'a': {
      const href = typeof node.href === 'string' ? node.href : '';
      const label = text || href;
      return href ? `[${label}](${href})` : label;
    }
    case 'at':
      return renderPostAt(node, mentions);
    case 'img':
    case 'media':
      return '';
    case 'code_block': {
      const language = typeof node.language === 'string' ? node.language : '';
      return `\n\`\`\`${language}\n${text}\n\`\`\`\n`;
    }
    case 'hr':
      return '\n---\n';
    case 'md':
      return renderPostMd(text, mentions, resourceKeys);
    default:
      return text;
  }
}

function decodePostFromJson(
  rawContent: string,
  input: DecodeInboundInput,
): DecodedInbound | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawContent);
  } catch {
    return undefined;
  }
  if (parsed == null || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
  const body = unwrapPostLocale(parsed as Record<string, unknown>);
  if (!body) {
    return input.hasResources ? { text: '' } : { text: '', rejection: rejectionFor('unsupported') };
  }
  const contentV2 = body.content_v2;
  const paragraphs =
    Array.isArray(contentV2) && contentV2.length > 0
      ? contentV2
      : Array.isArray(body.content)
        ? body.content
        : [];
  const lines: string[] = [];
  const title = typeof body.title === 'string' ? body.title : '';
  if (title) {
    lines.push(`**${title}**`, '');
  }
  for (const paragraph of paragraphs) {
    if (!Array.isArray(paragraph)) continue;
    let line = '';
    for (const el of paragraph) {
      line += renderPostElement(el, input.mentions ?? [], input.resourceKeys);
    }
    lines.push(line);
  }
  return { text: lines.join('\n').trim() };
}

function decodePost(input: DecodeInboundInput): DecodedInbound {
  if (input.rawContent) {
    const fromJson = decodePostFromJson(input.rawContent, input);
    if (fromJson) return fromJson;
  }
  if (isFallbackBracketToken(input.rendered)) {
    return input.hasResources ? { text: '' } : { text: '', rejection: rejectionFor('unsupported') };
  }
  return { text: stripKnownRenderedMarkers(input.rendered) };
}

function decodeMergeForward(rendered: string): DecodedInbound {
  const match = /^<forwarded_messages(?:\s[^<>]*)?>([\s\S]*?)<\/forwarded_messages>$/.exec(
    rendered.trim(),
  );
  const inner = match?.[1] ?? '';
  const text = stripKnownRenderedMarkers(inner);
  if (!text) return { text: '', rejection: rejectionFor('forwarded') };
  return { text };
}

/**
 * 按飞书原始 msg_type 解码入站消息。
 *
 * 不变量：
 * - `text` 类型不剥任何标签、不产生拒绝项（只做首尾空白裁剪）；
 * - 拒绝项与文本内容无关，只看 `rawContentType` / 结构化资源有无；
 * - 未知 msg_type 一律 warn 真实类型名，且默认拒绝（带资源时仍由媒体通道下载）。
 */
export function decodeInboundMessage(input: DecodeInboundInput): DecodedInbound {
  const { rawContentType, rendered, hasResources } = input;

  if (rawContentType === 'text') {
    return { text: rendered.trim() };
  }
  if (rawContentType === 'post') {
    return decodePost(input);
  }
  if (rawContentType === 'merge_forward') {
    return decodeMergeForward(rendered);
  }
  if (rawContentType === 'system') {
    if (rendered.trim() === '' || isFallbackBracketToken(rendered)) {
      return { text: '', rejection: rejectionFor('unsupported') };
    }
    return { text: rendered.trim() };
  }
  if (MEDIA_ONLY_TYPES.has(rawContentType)) {
    if (hasResources) return { text: '' };
    return { text: '', rejection: rejectionFor('unsupported') };
  }
  const kind = UNSUPPORTED_TYPE_KINDS[rawContentType];
  if (kind) {
    return { text: '', rejection: rejectionFor(kind) };
  }
  const warn = `[inbound] unrecognized msg_type="${rawContentType}" (hasResources=${String(hasResources)})`;
  if (hasResources) return { text: '', warn };
  return { text: '', rejection: rejectionFor('unsupported'), warn };
}
