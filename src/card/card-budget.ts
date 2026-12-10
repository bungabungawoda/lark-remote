import {
  dropOldestMarkdownTables,
  countMarkdownTables,
  FEISHU_MAX_TABLES,
  CARD_BUDGET_BYTES,
} from './text-truncate.js';
import { truncateUtf8 } from '../common/truncate.js';
import { cardWithHeader } from './card-shared.js';

/**
 * 静态卡片体积保护用于：auto-resume, /active, completion notification 等静态卡片不适用于：run-renderer
 * 的流式卡片（已有独立保护） Docs: https://open.feishu…
 */

/** 飞书单卡「元素」总量上限（实测）。 */
export const MAX_CARD_ELEMENTS = 90;

/** 飞书单卡「组件」总量上限（实测，含）。 */
const FEISHU_MAX_CARD_COMPONENTS = 200;

/**
 * 渲染前的保守组件预算（相对实测 200 留 5% 余量）。 — 必须高于「纯 div 卡片按 `MAX_CARD_ELEMENTS` 裁到
 * 90」时的组件数（90 个 div + 90 个文本 + header 标题 = 181），否则元素预算与组件预算会互相打架。
 */
export const MAX_CARD_COMPONENTS = FEISHU_MAX_CARD_COMPONENTS - 10; // 实测 200 留 5% 余量

/** 卡片递归的 `elements` 数组成员数（`columns` 不计数）——与飞书实测边界对齐。 */
interface CardCounts {
  elements: number;
  components: number;
}

/** 单次遍历同时统计 elements 成员数与带 tag 组件数（两个预算共用一棵树）。 */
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
    if (Array.isArray(rec.columns)) {
      walk(rec.columns);
    }
    // 继续下潜其余字段（`body`、`header` 等）：卡片根对象本身没有 elements，
    // 不遍历字段就永远数到 0（曾因此让整条元素预算静默失效）。
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      if (key === 'elements' || key === 'columns') continue;
      walk(child);
    }
  };
  walk(card);
  return counts;
}

export function countCardElements(card: unknown): number {
  return countCardTree(card).elements;
}

/** 卡片递归的「带 tag 节点」总数——与飞书 11310 的真实边界对齐。 */
export function countCardComponents(card: unknown): number {
  return countCardTree(card).components;
}

interface CardBudgetOptions {
  /** 最大事件面板数量（保留最新的） */
  maxEventPanels?: number;
  /** 单个面板内容最大字节数 */
  maxPanelContentBytes?: number;
  /** 截断提示文本 */
  truncationHint?: string;
}

/** CardKit 2.0 卡片 JSON 的最小结构（仅本模块裁剪关心的字段）。 */
interface CardText {
  tag?: string;
  content?: string;
}

interface CardElementNode {
  tag?: string;
  text?: CardText;
  elements?: CardElementNode[];
  columns?: { elements?: CardElementNode[] }[];
  /** select_static 的可选项：每项带一个 `plain_text`，是组件预算的大户。 */
  options?: CardSelectOption[];
  /** 当前选中项（value）；裁剪时必须保留，否则下拉显示成占位符。 */
  initial_option?: string;
}

interface CardSelectOption {
  text?: CardText;
  value?: string;
}

interface CardNode {
  body?: { elements?: CardElementNode[] };
}

/**
 * 静态卡片体积保护
 *
 * @param card - 原始卡片 JSON
 * @param opts - 裁剪选项
 * @returns 裁剪后的卡片 + 是否发生了裁剪 + 原因 + 截断前后字节数
 */
export function enforceCardBudget(
  card: object,
  opts: CardBudgetOptions = {},
): {
  card: object;
  wasTruncated: boolean;
  reason?: string;
  bytesBefore: number;
  bytesAfter: number;
} {
  // ========== 阶段0：table 数量保护（独立于字节预算） ==========
  // 飞书 11310 限制：单卡 markdown table >5 就报错。此维度与字节数正交——
  // 小体积可以含很多 table，大体积可以没有 table。必须在字节检查之前独立判断。
  const cardStr = JSON.stringify(card);
  const bytesBefore = Buffer.byteLength(cardStr, 'utf8');
  const parsed = JSON.parse(cardStr) as CardNode;
  const countsBefore = countCardTree(parsed);
  const droppedTables = capCardMarkdownTables(parsed, FEISHU_MAX_TABLES);
  if (droppedTables > 0) {
    const fixedStr = JSON.stringify(parsed);
    const fixedCounts = countCardTree(parsed);
    // table 截断后可能仍超预算（字节、元素总数或组件总数），继续走后续阶段
    if (
      fitsBudget(Buffer.byteLength(fixedStr, 'utf8'), fixedCounts.elements, fixedCounts.components)
    ) {
      return {
        card: parsed,
        wasTruncated: true,
        reason: 'table_count_limited',
        bytesBefore,
        bytesAfter: Buffer.byteLength(fixedStr, 'utf8'),
      };
    }
    return enforceElementBudget(parsed, opts, bytesBefore);
  }

  if (fitsBudget(bytesBefore, countsBefore.elements, countsBefore.components)) {
    return { card, wasTruncated: false, bytesBefore, bytesAfter: bytesBefore };
  }

  // 元素总数或组件总数超限：table 与字节可能都正常，必须先按数量裁剪。
  if (
    bytesBefore <= CARD_BUDGET_BYTES &&
    (countsBefore.elements > MAX_CARD_ELEMENTS || countsBefore.components > MAX_CARD_COMPONENTS)
  ) {
    return enforceElementBudget(parsed, opts, bytesBefore);
  }

  // 字节超限但 table 不超限
  return enforceByteBudget(JSON.parse(cardStr) as CardNode, opts, bytesBefore);
}

/** 同时满足字节、元素总数、组件总数三个预算。 */
function fitsBudget(bytes: number, elements: number, components: number): boolean {
  return (
    bytes <= CARD_BUDGET_BYTES && elements <= MAX_CARD_ELEMENTS && components <= MAX_CARD_COMPONENTS
  );
}

/** 已序列化卡片是否同时满足飞书的字节、元素、组件三轴预算。 */
export function fitsCardBudget(card: unknown): boolean {
  const counts = countCardTree(card);
  return fitsBudget(
    Buffer.byteLength(JSON.stringify(card), 'utf8'),
    counts.elements,
    counts.components,
  );
}

/** 元素总数或组件总数是否超预算。 */
function cardQuantityExceeded(card: CardNode): boolean {
  const counts = countCardTree(card);
  return counts.elements > MAX_CARD_ELEMENTS || counts.components > MAX_CARD_COMPONENTS;
}

/** 元素总数超限时的裁剪：先丢最老的面板，再交给字节路径继续降级。 */
function enforceElementBudget(
  card: CardNode,
  opts: CardBudgetOptions = {},
  bytesBefore?: number,
): BudgetResult {
  const reasons: string[] = [];
  const elements: CardElementNode[] = card.body?.elements ?? [];
  const size = () => Buffer.byteLength(JSON.stringify(card), 'utf8');
  const done = (wasTruncated: boolean): BudgetResult => ({
    card,
    wasTruncated,
    reason: reasons.join('+') || undefined,
    bytesBefore: bytesBefore ?? size(),
    bytesAfter: size(),
  });

  const dropPanels = (count: number): number => {
    const indices = getPanelIndices(elements)
      .slice(0, count)
      .sort((a, b) => b - a);
    for (const idx of indices) elements.splice(idx, 1);
    return indices.length;
  };

  // 阶段1：面板按数量砍（面板是节点大户：一个面板外壳 + 内容）
  const panelCount = getPanelIndices(elements).length;
  if (panelCount > 0) {
    let dropped = 0;
    while (cardQuantityExceeded(card) && getPanelIndices(elements).length > 0) {
      dropped += dropPanels(1);
    }
    if (dropped > 0) reasons.push('element_budget_panels_dropped');
  }
  if (!cardQuantityExceeded(card) && size() <= CARD_BUDGET_BYTES) {
    return done(true);
  }

  // 阶段2：仍超限（既不是面板、或字节同时超）→ 交给字节路径继续降级，
  // 它最终会落到最小卡（节点数固定很小）。
  return enforceByteBudget(card, opts, bytesBefore);
}

type BudgetResult = {
  card: object;
  wasTruncated: boolean;
  reason?: string;
  bytesBefore: number;
  bytesAfter: number;
};

/**
 * Byte-budget enforcement, extracted so table-limit fix can delegate to it when table truncation alone doesn't
 * bring the…
 */
/** 字节预算降级各阶段共享的可变状态。 */
interface ByteBudgetContext {
  truncated: CardNode;
  elements: CardElementNode[];
  reasons: string[];
  /** 被整块丢弃的面板 / 顶层元素数（会渲染成「还有 N 个事件未显示」）。 */
  omitted: number;
  /** 被裁掉的下拉选项数（控件行保留，只收缩可选项）。 */
  optionsTrimmed: number;
  modifications: number;
  textTruncations: number;
  maxEventPanels: number;
  maxPanelContentBytes: number;
  truncationHint: string;
  bytesBefore?: number;
}

function makeByteBudgetContext(
  truncated: CardNode,
  opts: CardBudgetOptions,
  bytesBefore: number | undefined,
): ByteBudgetContext {
  const {
    maxEventPanels = 5,
    maxPanelContentBytes = 2000,
    truncationHint = '📜 还有 {count} 个事件未显示',
  } = opts;
  return {
    truncated,
    elements: truncated.body?.elements ?? [],
    reasons: [],
    omitted: 0,
    optionsTrimmed: 0,
    modifications: 0,
    textTruncations: 0,
    maxEventPanels,
    maxPanelContentBytes,
    truncationHint,
    bytesBefore,
  };
}

/** 原 size 闭包：当前卡片序列化字节数。 */
function byteBudgetSize(ctx: ByteBudgetContext): number {
  return Buffer.byteLength(JSON.stringify(ctx.truncated), 'utf8');
}

/** 原 done 闭包：构造结果对象（reason 由各阶段累积）。 */
function byteBudgetDone(ctx: ByteBudgetContext, wasTruncated: boolean): BudgetResult {
  return {
    card: ctx.truncated,
    wasTruncated,
    reason: ctx.reasons.join('+') || undefined,
    bytesBefore: ctx.bytesBefore ?? byteBudgetSize(ctx),
    bytesAfter: byteBudgetSize(ctx),
  };
}

/** 原 elementsWithinBudgetWithHint 闭包（含 hint 预留位）。 */
function byteBudgetElementsWithin(ctx: ByteBudgetContext): boolean {
  return !elementBudgetExceeded(ctx);
}

/** 元素总数或组件总数是否超预算——把「裁剪后要补的省略提示」算进去。 */
function elementBudgetExceeded(ctx: ByteBudgetContext): boolean {
  const hasHint = ctx.omitted > 0 || ctx.optionsTrimmed > 0;
  const hintElements = hasHint ? 1 : 0;
  const hintComponents = hasHint ? 2 : 0;
  const counts = countCardTree(ctx.truncated);
  return (
    counts.elements + hintElements > MAX_CARD_ELEMENTS ||
    counts.components + hintComponents > MAX_CARD_COMPONENTS
  );
}

/** 原 `size() <= ... && elementsWithinBudgetWithHint()` 达标判定。 */
function byteBudgetFits(ctx: ByteBudgetContext): boolean {
  return byteBudgetSize(ctx) <= CARD_BUDGET_BYTES && byteBudgetElementsWithin(ctx);
}

function comparePanelIndexDesc(a: number, b: number): number {
  return b - a;
}

/** 原 dropOldestPanels 闭包：按文档顺序删最旧的 count 个面板。 */
function dropOldestPanels(ctx: ByteBudgetContext, count: number): void {
  const indices = getPanelIndices(ctx.elements).slice(0, count).sort(comparePanelIndexDesc);
  for (const idx of indices) {
    ctx.elements.splice(idx, 1);
    ctx.omitted++;
  }
}

/** 达标则插入 hint 并返回结果；未达标返回 undefined，交给下一阶段继续降级。 */
function byteBudgetTryFinish(
  ctx: ByteBudgetContext,
  wasTruncated: boolean,
): BudgetResult | undefined {
  if (!byteBudgetFits(ctx)) return undefined;
  insertOmittedHint(ctx);
  return byteBudgetDone(ctx, wasTruncated);
}

// ========== 阶段1：裁剪所有面板的内容 ==========
/** 超预算则截断该 div 文本；返回是否发生截断（面板/顶层骨架共用）。 */
function truncateDivText(el: CardElementNode, ctx: ByteBudgetContext): boolean {
  if (el.tag !== 'div' || !el.text?.content) return false;
  const content = el.text.content;
  if (Buffer.byteLength(content, 'utf8') <= ctx.maxPanelContentBytes) return false;
  el.text.content = truncateUtf8(content, ctx.maxPanelContentBytes);
  return true;
}

function truncatePanelContents(ctx: ByteBudgetContext): void {
  for (const el of ctx.elements) {
    if (el.tag !== 'collapsible_panel') continue;
    for (const inner of el.elements ?? []) {
      if (truncateDivText(inner, ctx)) ctx.modifications++;
    }
  }
  if (ctx.modifications > 0) {
    ctx.reasons.push('panel_content_truncated');
  }
}

// ========== 阶段2：限制面板数量（删除最老） ==========
function limitPanelCount(ctx: ByteBudgetContext): void {
  const panelCount = getPanelIndices(ctx.elements).length;
  if (panelCount > ctx.maxEventPanels) {
    dropOldestPanels(ctx, panelCount - ctx.maxEventPanels);
    ctx.reasons.push('event_count_limited');
  }
}

// ========== 阶段3：丢弃全部面板，保留卡片骨架 ==========
// header（cwd/sessionId/标题）、usage、操作按钮等信息量高、体积小的元素
// 必须保留——整卡替换为一句话是信息损失最大的降级方式。
function dropAllPanels(ctx: ByteBudgetContext): void {
  dropOldestPanels(ctx, getPanelIndices(ctx.elements).length);
  if (ctx.omitted > 0) {
    ctx.reasons.push('panels_dropped');
  }
}

// ========== 阶段4：截断剩余顶层 div 文本 ==========
// 骨架元素（header/usage 等）自身超限的情况（如超大 displayTitle）。
function truncateTopLevelDivs(ctx: ByteBudgetContext): void {
  for (const el of ctx.elements) {
    if (truncateDivText(el, ctx)) ctx.textTruncations++;
  }
  if (ctx.textTruncations > 0) {
    ctx.reasons.push('text_truncated');
  }
}

// ========== 阶段5：裁下拉选项（最长列表先裁） ==========
// 配置卡的组件数几乎全在 select 的选项上：`pi --list-models` 单个 provider 就能
// 列出上百个模型，每个选项占 1 个 `plain_text` 节点。整行丢弃会把控件一起删掉
// （默认 Agent 选择器曾因此从卡片上消失，只留一句「还有 N 个事件未显示」）；
// 裁选项只收缩可选项，行结构、标签与回调全部保留。
function trimSelectOptions(ctx: ByteBudgetContext): void {
  const selects = collectSelectNodes(ctx.truncated).sort(
    (a, b) => (b.options?.length ?? 0) - (a.options?.length ?? 0),
  );
  for (const sel of selects) {
    while (elementBudgetExceeded(ctx) && dropOneSelectOption(sel)) ctx.optionsTrimmed++;
  }
  if (ctx.optionsTrimmed > 0) ctx.reasons.push('select_options_trimmed');
}

/** 收集整卡的下拉（含 column_set 内嵌），按选项数降序裁。 */
function collectSelectNodes(card: CardNode): CardElementNode[] {
  const found: CardElementNode[] = [];
  walkCardElements(card.body?.elements ?? [], (el) => {
    if (el.tag === 'select_static' && Array.isArray(el.options) && el.options.length > 0) {
      found.push(el);
    }
  });
  return found;
}

/** 删一个选项：从尾部删，但绝不删选中项（选中项在尾部时改删它前一个）。 */
function dropOneSelectOption(sel: CardElementNode): boolean {
  const options = sel.options;
  if (!options || options.length <= 1) return false;
  const lastIndex = options.length - 1;
  if (options[lastIndex].value === sel.initial_option && lastIndex > 0) {
    options.splice(lastIndex - 1, 1);
  } else {
    options.pop();
  }
  return true;
}

// ========== 阶段6：元素数兜底（无面板可删的元素超限） ==========
// 阶段1-5 只会裁内容/删面板/收缩下拉；元素超限且这些手段都不够时，在此按序
// 丢弃最旧的顶层元素直到达标（与 table/panel 的「删最旧、留最新」口径一致，
// 尾部操作按钮保留）。留 ≥3 个元素兜底，仍不达标则交给阶段7 的最小卡。
//
// 达标判定必须用 `elementBudgetExceeded`（含省略提示预留位）：只按裸元素
// 数裁到恰好 MAX 时，补提示后变成 MAX+1，判定不达标且本阶段不再重试，
// 整卡被换成最小卡（元素数刚超限的配置卡曾整卡变成「⚠️ 内容已截断」）。
function dropExcessElements(ctx: ByteBudgetContext): BudgetResult | undefined {
  if (elementBudgetExceeded(ctx)) {
    while (elementBudgetExceeded(ctx) && ctx.elements.length > 3) {
      ctx.elements.shift();
      ctx.omitted++;
    }
    ctx.reasons.push('element_budget_elements_dropped');
    return byteBudgetTryFinish(ctx, true);
  }
  return undefined;
}

// ========== 阶段7：最终兜底（原 extreme_fallback） ==========
function byteBudgetMinimalCard(ctx: ByteBudgetContext): BudgetResult {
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
    bytesBefore: ctx.bytesBefore ?? byteBudgetSize(ctx),
    bytesAfter: Buffer.byteLength(JSON.stringify(minimalCard), 'utf8'),
  };
}

function enforceByteBudget(
  truncated: CardNode,
  opts: CardBudgetOptions = {},
  bytesBefore?: number,
): BudgetResult {
  const ctx = makeByteBudgetContext(truncated, opts, bytesBefore);

  truncatePanelContents(ctx);
  limitPanelCount(ctx);
  let result = byteBudgetTryFinish(ctx, ctx.modifications > 0 || ctx.omitted > 0);
  if (result) return result;

  dropAllPanels(ctx);
  result = byteBudgetTryFinish(ctx, true);
  if (result) return result;

  truncateTopLevelDivs(ctx);
  result = byteBudgetTryFinish(ctx, true);
  if (result) return result;

  trimSelectOptions(ctx);
  result = byteBudgetTryFinish(ctx, true);
  if (result) return result;

  result = dropExcessElements(ctx);
  if (result) return result;

  return byteBudgetMinimalCard(ctx);
}

/** 在卡片头部插入一条「省略了什么」的提示；没有任何省略时什么都不插。 */
function insertOmittedHint(ctx: ByteBudgetContext): void {
  const content = omittedHintContent(ctx);
  if (!content) return;
  ctx.elements.unshift({ tag: 'div', text: { tag: 'lark_md', content } });
}

function omittedHintContent(ctx: ByteBudgetContext): string | undefined {
  const optionNote = ctx.optionsTrimmed > 0 ? `${ctx.optionsTrimmed} 个选项` : '';
  if (ctx.omitted <= 0) return optionNote ? `📜 还有 ${optionNote}未显示` : undefined;
  const base = ctx.truncationHint.replace('{count}', String(ctx.omitted));
  return optionNote ? `${base}（另有 ${optionNote}未显示）` : base;
}

/** 获取所有 collapsible_panel 的索引（结构化判定，不看标题文本）。 */
function getPanelIndices(elements: CardElementNode[]): number[] {
  const indices: number[] = [];
  for (let i = 0; i < elements.length; i++) {
    if (elements[i].tag === 'collapsible_panel') {
      indices.push(i);
    }
  }
  return indices;
}

/** 遍历卡片元素树（含 collapsible_panel.elements 与 column_set.columns[].elements）。 */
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

/** 卡片里含 markdown table 的 lark_md 字段，按**文档顺序**（计数与裁剪共用同一份遍历，避免两套递归漂移）。 */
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
 * 按**整卡**预算删除 markdown table：`maxTables` 是整张卡的上限，不是每个字段的。
 *
 * 逐字段各限 5 张是空操作（11310 红线失效）：table 分散在多个字段时，每个字段
 * 都「没超限」，一张都不会被删，而守卫照样上报 `table_count_limited`。
 * 这里按文档顺序累计，超出预算的**最旧** table 整块删除、保留最新 `maxTables`
 * 张——与 `truncateMarkdownTables()` 的「删最旧、留最新」口径一致。
 *
 * @returns 实际删除的 table 数（0 = 无需处理，未改动 card）
 */
function capCardMarkdownTables(card: CardNode, maxTables: number): number {
  const fields = tableFields(card);
  const total = fields.reduce((sum, f) => sum + f.tables, 0);

  let dropped = 0;
  for (const { el, tables } of fields) {
    // 每轮按「还差几张」重算：某字段的分隔行数可能多于可删块（畸形表），
    // 只按声明数删会漏。
    const toDrop = total - dropped - maxTables;
    if (toDrop <= 0) break;
    const content = el.text!.content!;
    el.text!.content = dropOldestMarkdownTables(content, Math.min(toDrop, tables));
    dropped += tables - countMarkdownTables(el.text!.content!);
  }
  return dropped;
}
