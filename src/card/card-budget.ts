import {
  dropOldestMarkdownTables,
  countMarkdownTables,
  FEISHU_MAX_TABLES,
  CARD_BUDGET_BYTES,
} from './text-truncate.js';
import { truncateUtf8 } from '../common/truncate.js';
import { cardWithHeader } from './card-shared.js';
import { neutralizeFeishuMarkdownTags } from './markdown-neutralize.js';

/** 飞书单卡「元素」总量上限（实测）。 */
export const MAX_CARD_ELEMENTS = 90;
/** 飞书单卡「组件」总量上限（实测，含）。 */
const FEISHU_MAX_CARD_COMPONENTS = 200;
/** 渲染前的保守组件预算（相对实测 200 留 5% 余量）。 */
export const MAX_CARD_COMPONENTS = FEISHU_MAX_CARD_COMPONENTS - 10;

interface CardCounts {
  elements: number;
  components: number;
}

function countCardTree(card: unknown): CardCounts {
  const counts: CardCounts = { elements: 0, components: 0 };
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) walk(item);
      return;
    }
    if (!value || typeof value !== 'object') return;
    if (typeof (value as { tag?: unknown }).tag === 'string') counts.components++;
    const rec = value as { elements?: unknown; columns?: unknown };
    if (Array.isArray(rec.elements)) {
      counts.elements += rec.elements.length;
      walk(rec.elements);
    }
    if (Array.isArray(rec.columns)) walk(rec.columns);
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      if (key !== 'elements' && key !== 'columns') walk(child);
    }
  };
  walk(card);
  return counts;
}

export function countCardElements(card: unknown): number {
  return countCardTree(card).elements;
}

export function countCardComponents(card: unknown): number {
  return countCardTree(card).components;
}

interface CardBudgetOptions {
  maxEventPanels?: number;
  maxPanelContentBytes?: number;
  truncationHint?: string;
}

interface CardText {
  tag?: string;
  content?: string;
}

interface CardSelectOption {
  text?: CardText;
  value?: string;
}

interface CardElementNode {
  tag?: string;
  text?: CardText;
  elements?: CardElementNode[];
  columns?: { elements?: CardElementNode[] }[];
  options?: CardSelectOption[];
  initial_option?: string;
}

interface CardNode {
  body?: { elements?: CardElementNode[] };
}

type BudgetResult = {
  card: object;
  wasTruncated: boolean;
  reason?: string;
  bytesBefore: number;
  bytesAfter: number;
};

function cardBytes(card: unknown): number {
  return Buffer.byteLength(JSON.stringify(card), 'utf8');
}

function fitsBudget(bytes: number, elements: number, components: number): boolean {
  return (
    bytes <= CARD_BUDGET_BYTES && elements <= MAX_CARD_ELEMENTS && components <= MAX_CARD_COMPONENTS
  );
}

/** 已序列化卡片是否同时满足飞书的字节、元素、组件三轴预算。 */
export function fitsCardBudget(card: unknown): boolean {
  const counts = countCardTree(card);
  return fitsBudget(cardBytes(card), counts.elements, counts.components);
}

function getPanelIndices(elements: CardElementNode[]): number[] {
  const indices: number[] = [];
  for (let i = 0; i < elements.length; i++) {
    if (elements[i].tag === 'collapsible_panel') indices.push(i);
  }
  return indices;
}

function walkCardElements(elements: CardElementNode[], visit: (el: CardElementNode) => void): void {
  for (const el of elements) {
    visit(el);
    if (Array.isArray(el.elements)) walkCardElements(el.elements, visit);
    if (Array.isArray(el.columns)) {
      for (const col of el.columns) {
        if (Array.isArray(col.elements)) walkCardElements(col.elements, visit);
      }
    }
  }
}

function tableFields(card: object): Array<{ el: CardElementNode; tables: number }> {
  const fields: Array<{ el: CardElementNode; tables: number }> = [];
  walkCardElements((card as CardNode)?.body?.elements ?? [], (el) => {
    if (el.text?.tag === 'lark_md' && typeof el.text.content === 'string') {
      const tables = countMarkdownTables(el.text.content);
      if (tables > 0) fields.push({ el, tables });
    }
  });
  return fields;
}

/**
 * 按整卡预算删除 markdown table：超出预算的最旧 table 整块删除、保留最新 `maxTables` 张。
 */
export function capCardMarkdownTables(card: object, maxTables = FEISHU_MAX_TABLES): number {
  const fields = tableFields(card);
  const total = fields.reduce((sum, f) => sum + f.tables, 0);
  let dropped = 0;
  for (const { el, tables } of fields) {
    const toDrop = total - dropped - maxTables;
    if (toDrop <= 0) break;
    const content = el.text!.content!;
    el.text!.content = dropOldestMarkdownTables(content, Math.min(toDrop, tables));
    dropped += tables - countMarkdownTables(el.text!.content!);
  }
  return dropped;
}

interface BudgetCtx {
  card: CardNode;
  elements: CardElementNode[];
  reasons: string[];
  omitted: number;
  optionsTrimmed: number;
  modifications: number;
  textTruncations: number;
  maxEventPanels: number;
  maxPanelContentBytes: number;
  truncationHint: string;
  bytesBefore: number;
}

function makeContext(card: CardNode, opts: CardBudgetOptions, bytesBefore: number): BudgetCtx {
  return {
    card,
    elements: card.body?.elements ?? [],
    reasons: [],
    omitted: 0,
    optionsTrimmed: 0,
    modifications: 0,
    textTruncations: 0,
    maxEventPanels: opts.maxEventPanels ?? 5,
    maxPanelContentBytes: opts.maxPanelContentBytes ?? 2000,
    truncationHint: opts.truncationHint ?? '📜 还有 {count} 个事件未显示',
    bytesBefore,
  };
}

function done(ctx: BudgetCtx, wasTruncated: boolean): BudgetResult {
  return {
    card: ctx.card,
    wasTruncated,
    reason: ctx.reasons.join('+') || undefined,
    bytesBefore: ctx.bytesBefore,
    bytesAfter: cardBytes(ctx.card),
  };
}

function quantityExceeded(ctx: BudgetCtx): boolean {
  const counts = countCardTree(ctx.card);
  const hasHint = ctx.omitted > 0 || ctx.optionsTrimmed > 0;
  return (
    counts.elements + (hasHint ? 1 : 0) > MAX_CARD_ELEMENTS ||
    counts.components + (hasHint ? 2 : 0) > MAX_CARD_COMPONENTS
  );
}

function fitsByteBudget(ctx: BudgetCtx): boolean {
  return cardBytes(ctx.card) <= CARD_BUDGET_BYTES && !quantityExceeded(ctx);
}

function dropPanels(ctx: BudgetCtx, count: number, countOmitted: boolean): void {
  const indices = getPanelIndices(ctx.elements)
    .slice(0, count)
    .sort((a, b) => b - a);
  for (const idx of indices) {
    ctx.elements.splice(idx, 1);
    if (countOmitted) ctx.omitted++;
  }
}

function insertOmittedHint(ctx: BudgetCtx): void {
  const optionNote = ctx.optionsTrimmed > 0 ? `${ctx.optionsTrimmed} 个选项` : '';
  let content: string | undefined;
  if (ctx.omitted <= 0) {
    content = optionNote ? `📜 还有 ${optionNote}未显示` : undefined;
  } else {
    const base = ctx.truncationHint.replace('{count}', String(ctx.omitted));
    content = optionNote ? `${base}（另有 ${optionNote}未显示）` : base;
  }
  if (content) {
    ctx.elements.unshift({
      tag: 'div',
      text: { tag: 'lark_md', content: neutralizeFeishuMarkdownTags(content) },
    });
  }
}

function tryFinish(ctx: BudgetCtx, wasTruncated: boolean): BudgetResult | undefined {
  if (!fitsByteBudget(ctx)) return undefined;
  insertOmittedHint(ctx);
  return done(ctx, wasTruncated);
}

function truncateDivText(el: CardElementNode, ctx: BudgetCtx): boolean {
  if (el.tag !== 'div' || !el.text?.content) return false;
  const content = el.text.content;
  if (Buffer.byteLength(content, 'utf8') <= ctx.maxPanelContentBytes) return false;
  el.text.content = truncateUtf8(content, ctx.maxPanelContentBytes);
  return true;
}

function trimSelectOptions(ctx: BudgetCtx): void {
  const selects: CardElementNode[] = [];
  walkCardElements(ctx.elements, (el) => {
    if (el.tag === 'select_static' && el.options && el.options.length > 0) selects.push(el);
  });
  selects.sort((a, b) => (b.options?.length ?? 0) - (a.options?.length ?? 0));
  for (const sel of selects) {
    while (quantityExceeded(ctx)) {
      const options = sel.options!;
      if (options.length <= 1) break;
      const last = options.length - 1;
      if (options[last].value === sel.initial_option && last > 0) options.splice(last - 1, 1);
      else options.pop();
      ctx.optionsTrimmed++;
    }
  }
  if (ctx.optionsTrimmed > 0) ctx.reasons.push('select_options_trimmed');
}

function enforceByteBudget(
  card: CardNode,
  opts: CardBudgetOptions,
  bytesBefore: number,
): BudgetResult {
  const ctx = makeContext(card, opts, bytesBefore);

  for (const el of ctx.elements) {
    if (el.tag !== 'collapsible_panel') continue;
    for (const inner of el.elements ?? []) {
      if (truncateDivText(inner, ctx)) ctx.modifications++;
    }
  }
  if (ctx.modifications > 0) ctx.reasons.push('panel_content_truncated');

  const panelCount = getPanelIndices(ctx.elements).length;
  if (panelCount > ctx.maxEventPanels) {
    dropPanels(ctx, panelCount - ctx.maxEventPanels, true);
    ctx.reasons.push('event_count_limited');
  }
  let result = tryFinish(ctx, ctx.modifications > 0 || ctx.omitted > 0);
  if (result) return result;

  dropPanels(ctx, getPanelIndices(ctx.elements).length, true);
  if (ctx.omitted > 0) ctx.reasons.push('panels_dropped');
  result = tryFinish(ctx, true);
  if (result) return result;

  for (const el of ctx.elements) {
    if (truncateDivText(el, ctx)) ctx.textTruncations++;
  }
  if (ctx.textTruncations > 0) ctx.reasons.push('text_truncated');
  result = tryFinish(ctx, true);
  if (result) return result;

  trimSelectOptions(ctx);
  result = tryFinish(ctx, true);
  if (result) return result;

  if (quantityExceeded(ctx)) {
    while (quantityExceeded(ctx) && ctx.elements.length > 3) {
      ctx.elements.shift();
      ctx.omitted++;
    }
    ctx.reasons.push('element_budget_elements_dropped');
    result = tryFinish(ctx, true);
    if (result) return result;
  }

  const minimalCard = cardWithHeader({
    template: 'orange',
    title: '⚠️ 内容已截断',
    elements: [
      {
        tag: 'div',
        text: {
          tag: 'lark_md',
          content: '会话内容过大，已自动截断。\n\n请使用 `/active` 查看完整列表。',
        },
      },
    ],
  });
  return {
    card: minimalCard,
    wasTruncated: true,
    reason: 'extreme_fallback',
    bytesBefore,
    bytesAfter: cardBytes(minimalCard),
  };
}

function enforceElementBudget(
  card: CardNode,
  opts: CardBudgetOptions,
  bytesBefore: number,
): BudgetResult {
  const reasons: string[] = [];
  const elements = card.body?.elements ?? [];
  const exceeded = (): boolean => {
    const counts = countCardTree(card);
    return counts.elements > MAX_CARD_ELEMENTS || counts.components > MAX_CARD_COMPONENTS;
  };
  let dropped = 0;
  while (exceeded()) {
    const index = getPanelIndices(elements)[0];
    if (index === undefined) break;
    elements.splice(index, 1);
    dropped++;
  }
  if (dropped > 0) reasons.push('element_budget_panels_dropped');
  if (!exceeded() && cardBytes(card) <= CARD_BUDGET_BYTES) {
    return {
      card,
      wasTruncated: true,
      reason: reasons.join('+') || undefined,
      bytesBefore,
      bytesAfter: cardBytes(card),
    };
  }
  return enforceByteBudget(card, opts, bytesBefore);
}

export function enforceCardBudget(card: object, opts: CardBudgetOptions = {}): BudgetResult {
  const cardStr = JSON.stringify(card);
  const bytesBefore = Buffer.byteLength(cardStr, 'utf8');
  const parsed = JSON.parse(cardStr) as CardNode;
  const countsBefore = countCardTree(parsed);
  const droppedTables = capCardMarkdownTables(parsed, FEISHU_MAX_TABLES);
  if (droppedTables > 0) {
    const fixedCounts = countCardTree(parsed);
    const fixedBytes = cardBytes(parsed);
    if (fitsBudget(fixedBytes, fixedCounts.elements, fixedCounts.components)) {
      return {
        card: parsed,
        wasTruncated: true,
        reason: 'table_count_limited',
        bytesBefore,
        bytesAfter: fixedBytes,
      };
    }
    return enforceElementBudget(parsed, opts, bytesBefore);
  }
  if (fitsBudget(bytesBefore, countsBefore.elements, countsBefore.components)) {
    return { card, wasTruncated: false, bytesBefore, bytesAfter: bytesBefore };
  }
  if (
    bytesBefore <= CARD_BUDGET_BYTES &&
    (countsBefore.elements > MAX_CARD_ELEMENTS || countsBefore.components > MAX_CARD_COMPONENTS)
  ) {
    return enforceElementBudget(parsed, opts, bytesBefore);
  }
  return enforceByteBudget(parsed, opts, bytesBefore);
}
