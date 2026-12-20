import {
  isLiveBackgroundJob,
  isRunActive,
  isRunTerminal,
  type RunBlock,
  type RunNotice,
  type RunState,
  type RunTerminal,
  type ToolEntry,
} from './run-state.js';
import type { GoalView } from '../runner/index.js';
import { goalWillAutoContinue } from '../runner/types.js';
import {
  terminalToColor,
  terminalToLabel,
  newSessionButton,
  stopButton,
  compactButton,
  cardButton,
  agentDisplayName,
} from './card-shared.js';
import { collapsibleMarkdownPanel, markdownDiv, type PanelBorder } from './collapsible.js';
import { toolBodyMd, toolHeaderText } from './tool-render.js';
import { truncateMarkdownTables } from './text-truncate.js';
import { truncateUtf8, truncateUtf8WithOmissionMarker } from '../common/truncate.js';
import { fitsCardBudget, MAX_CARD_ELEMENTS } from './card-budget.js';
import { displayWidth, truncateToDisplayWidth } from '../common/text-width.js';
import { isContentFilterFailure } from '../common/turn-failure.js';
import { formatClock, formatElapsed, formatTimestamp } from './time.js';
import { formatTokenK, formatUsageStats } from './usage-format.js';
import { mkNonce, renderApprovalArea, renderApprovalAreaCompact } from './approval-render.js';
import { formatRunCardGitLine } from '../git/index.js';

const REASONING_BYTES = 4_500;
const TEXT_BYTES = 10_000;
const DEGRADED_THINKING_KEEP = 2;
const DEGRADED_TEXT_BYTES = 5_000;
const DEGRADED_THINKING_BYTES = 1_000;
const DEGRADED_TOOL_KEEP = 3; // Degraded: keep last 3 tool panels
const EXTREME_TOOL_KEEP = 1; // Extreme: keep last 1 tool panel

/** Compact 按钮可见性：到达任意终态即可压缩。 */
function shouldShowCompactButton(state: RunState, options: RunCardRenderOptions): boolean {
  if (state.operationKind === 'compaction') return false;
  if (options.compactSupported === false) return false;
  // 没有可反查的会话 = 点了必然失败：「/stop 落在 init 之前」的那类卡
  // 上会留一个注定回「该任务已结束」的死按钮。本轮 sessionId 优先；没有时看
  // bridge 在开跑前探到的 store 会话（`sessionFallbackAvailable`，缺省视为可用
  // 以保持渲染层独立调用方的既有语义）。
  if (!state.sessionId && options.sessionFallbackAvailable === false) return false;
  // goal 仍会自动续跑 = 会话永远不 idle，压缩必被拒（DSH 的手动压缩要求 agent
  // 空闲）。给按钮就是给一个注定失败的点击：用户点 compact 只会拿到"还有一轮
  // 在跑"。disarmed 的 active goal 不会续跑（宿主重启 / /stop 之后），会话是
  // 空闲的——这类"最后一张卡"必须照常给按钮，否则用户没有压缩入口。
  if (goalWillAutoContinue(state.goal)) return false;
  return isRunTerminal(state.terminal);
}

/**
 * goal 区块：目标是什么、跑到第几轮、当前什么状态。 — goal
 * 是解释"这轮为什么结束却没收尾/为什么不能压缩"的唯一线索，必须靠前。
 */
const GOAL_INLINE_WIDTH = 64;
const GOAL_FULL_MAX_BYTES = 2_400;

/** 目标阶段的短标签。 */
function goalPhaseLabel(goal: GoalView): string {
  if (goal.phase === 'active') return '目标进行中';
  if (goal.phase === 'paused') return '目标已暂停';
  if (goal.phase === 'blocked') return '目标被阻断';
  return '目标已完成';
}

/** Build the goal block (empty when the session has no goal). */
function buildGoalSection(state: RunState): object[] {
  const goal = state.goal;
  if (!goal) return [];
  const elements: object[] = [];
  const round = `第 ${goal.roundsStarted}/${goal.maxGoalRounds} 轮`;
  elements.push(markdownDiv(`🎯 **${goalPhaseLabel(goal)}** · ${round}`));

  // 目标全文可能有换行/超长：行内压成单行并截断，全文进折叠面板。
  const singleLine = goal.objective.replace(/\s+/gu, ' ').trim();
  const inline =
    displayWidth(singleLine) <= GOAL_INLINE_WIDTH
      ? singleLine
      : truncateToDisplayWidth(singleLine, GOAL_INLINE_WIDTH);
  elements.push(markdownDiv(`目标：${inline}`, 'notation'));
  if (inline !== singleLine) {
    elements.push(
      collapsibleMarkdownPanel({
        title: '🎯 目标全文',
        expanded: false,
        border: 'grey',
        content: truncateUtf8(goal.objective, GOAL_FULL_MAX_BYTES),
        textSize: 'notation',
      }),
    );
  }

  if (goal.phase === 'blocked' && goal.blockedReason) {
    elements.push(
      markdownDiv(
        `⛔ 阻断：${goal.blockedReason.code} — ${goal.blockedReason.message}`,
        'notation',
      ),
    );
  }
  if (goal.phase === 'active' && state.terminal === 'goal_continuing') {
    // 这句话就是整张卡的核心信息：本轮结束 ≠ 任务结束。但"会不会自动起下一轮"
    // 取决于宿主进程内的 activation——disarmed 时 driver 不会再起轮，卡里
    // 承诺"自动开始第 N 轮"就是在撒谎（用户会等一个永远不来的轮次）。
    elements.push(
      markdownDiv(
        goalWillAutoContinue(goal)
          ? `_本轮已结束；DSH 会自动开始第 ${goal.roundsStarted + 1} 轮_`
          : '_本轮已结束；目标仍在进行中，但 DSH 不会自动开始下一轮（发消息继续）_',
        'notation',
      ),
    );
  }
  return elements;
}

/**
 * Wrap text block in a collapsible panel with timestamp in the header.
 * This unifies timestamp position across all block types (thinking/plan/file_change/tool/text).
 *
 * Panel title: `💬 **输出** (ts)` when timestamp present, `💬 **输出**` otherwise.
 * The panel is always expanded — streaming and finalized states render identically.
 *
 * @param content - The text content to render
 * @param timestamp - Optional timestamp for the block
 * @returns elements
 */
function renderTextBlock(content: string, timestamp?: string): object[] {
  if (!content.trim()) {
    return [];
  }

  const ts = formatTimestamp(timestamp);

  // Render in collapsible_panel with expanded=true.
  // NOTE: collapsible_panel does NOT shield markdown tables from Feishu's 11310 table count
  // limit — tables inside lark_md text are still counted regardless of container.
  // We must explicitly truncate excess tables via truncateMarkdownTables before rendering.
  const title = '💬 **输出**';
  const header = ts ? `${title} (${ts})` : title;
  const safeContent = truncateMarkdownTables(content);

  return [
    collapsibleMarkdownPanel({
      title: header,
      expanded: true,
      border: 'grey',
      content: safeContent,
      textSize: 'notation',
    }),
  ];
}

export interface RunCardRenderOptions {
  /** Agent kind for the run card header title (e.g. "Claude · 思考中"). */
  agentKind?: string;
  /** Whether the terminal-state Compact button may be rendered. */
  compactSupported?: boolean;
  /** 卡片没有 `state.sessionId` 时，是否仍有可压缩的会话（bridge 在开跑前从 sessionStore 探到的会话）。 */
  sessionFallbackAvailable?: boolean;
}

interface RunCardRenderOutcome {
  card: object;
  finalAnswerStatus: 'none' | 'full' | 'overflow';
  /** Full text to deliver outside the card when finalAnswerStatus is overflow. */
  finalAnswerText?: string;
}

// =============================================================================
// CardKit 2.0 renderer
// =============================================================================

type BlockGroup =
  | { kind: 'thinking'; content: string; active: boolean; timestamp?: string }
  | { kind: 'text'; content: string; timestamp?: string }
  | { kind: 'tool'; tool: ToolEntry } // Each tool is independent
  | { kind: 'plan'; content: string; active: boolean; timestamp?: string }
  | {
      kind: 'file_change';
      path: string;
      operation: 'create' | 'edit' | 'delete' | 'read';
      diff?: string;
      timestamp?: string;
    };

/** 内容时间线上的普通消息：内容组（原 blocks）或 notice 行。 */
type ContentItem = BlockGroup | { kind: 'notice'; notice: RunNotice };

/** 运行期通知作为普通消息渲染：与内容流同级的一行斜体提示。 */
function renderNoticeRow(notice: RunNotice): object {
  const icon = notice.level === 'info' ? 'ℹ️' : '⚠️';
  return markdownDiv(`_${icon} ${notice.text}_`);
}

/** 内容组用于时间线插值的锚点时刻（与面板标题展示的时间戳一致）。 */
function groupTimeMs(group: BlockGroup): number | undefined {
  if (group.kind === 'tool') {
    const ts = group.tool.completedAt ?? group.tool.startedAt;
    return ts ? Date.parse(ts) : undefined;
  }
  return group.timestamp ? Date.parse(group.timestamp) : undefined;
}

/** 把 notices 作为普通消息并入内容时间线：按到达时间插到对应内容组之间。 */
function mergeNoticesIntoContent(
  groups: BlockGroup[],
  notices: RunNotice[] | undefined,
): ContentItem[] {
  if (!notices || notices.length === 0) return groups;
  const timed: RunNotice[] = [];
  const untimed: RunNotice[] = [];
  for (const notice of notices) {
    if (notice.timestamp) timed.push(notice);
    else untimed.push(notice);
  }
  const items: ContentItem[] = [];
  let cursor = 0;
  for (const notice of timed) {
    const t = Date.parse(notice.timestamp!);
    if (!Number.isNaN(t)) {
      while (
        cursor < groups.length &&
        groupTimeMs(groups[cursor]) !== undefined &&
        (groupTimeMs(groups[cursor]) as number) <= t
      ) {
        items.push(groups[cursor]);
        cursor++;
      }
    }
    items.push({ kind: 'notice', notice });
  }
  while (cursor < groups.length) {
    items.push(groups[cursor]);
    cursor++;
  }
  for (const notice of untimed) {
    items.push({ kind: 'notice', notice });
  }
  return items;
}

/** 每个块的截断后内容（thinking/plan/text），渲染时复用。 */
type GroupContentPrepared = Map<BlockGroup, string>;

/**
 * 单次截断：把每个超限块（thinking/plan/text）的最终渲染内容算出来，
 * 供 buildChronologicalContent / final-answer 路径复用。
 */
function prepareGroupContent(groups: BlockGroup[]): GroupContentPrepared {
  const prepared = new Map<BlockGroup, string>();
  for (const group of groups) {
    if (group.kind === 'thinking') {
      prepared.set(group, truncateUtf8WithOmissionMarker(group.content, REASONING_BYTES));
    } else if (group.kind === 'plan') {
      prepared.set(group, truncateUtf8WithOmissionMarker(group.content, REASONING_BYTES * 2));
    } else if (group.kind === 'text') {
      prepared.set(group, truncateUtf8(group.content, TEXT_BYTES, true, '…（已截断）\n'));
    }
  }
  return prepared;
}

/** Group blocks by type. */
function groupBlocks(blocks: RunBlock[]): BlockGroup[] {
  const groups: BlockGroup[] = [];
  for (const block of blocks) {
    // Each tool is emitted as its own group (not grouped with other tools)
    if (block.kind === 'tool') {
      groups.push({ kind: 'tool', tool: block.tool });
      continue;
    }
    // Handle thinking block — emit as separate group
    if (block.kind === 'thinking') {
      groups.push({
        kind: 'thinking',
        content: block.content,
        active: block.active,
        timestamp: block.timestamp,
      });
      continue;
    }
    // Handle plan block — emit as separate group (collapsed by default)
    if (block.kind === 'plan') {
      groups.push({
        kind: 'plan',
        content: block.content,
        active: block.active,
        timestamp: block.timestamp,
      });
      continue;
    }
    // Handle file_change block — emit as separate group (collapsed by default)
    if (block.kind === 'file_change') {
      groups.push({
        kind: 'file_change',
        path: block.path,
        operation: block.operation,
        diff: block.diff,
        timestamp: block.timestamp,
      });
      continue;
    }
    // text block: merge with previous text if consecutive
    if (block.kind === 'text') {
      const last = groups[groups.length - 1];
      if (last?.kind === 'text') {
        groups[groups.length - 1] = {
          kind: 'text',
          content: last.content + block.content,
          timestamp: last.timestamp ?? block.timestamp,
        };
      } else {
        groups.push({ kind: 'text', content: block.content, timestamp: block.timestamp });
      }
    }
  }
  return groups;
}

/** 工具块 = **原生折叠面板**（与 thinking/plan 同一交互）。 */
function renderTool(tool: ToolEntry, outputMax: number): object {
  const body = toolBodyMd(tool, { outputMax });
  return collapsibleMarkdownPanel({
    title: toolTitle(tool),
    expanded: tool.status === 'running' || tool.status === 'error',
    border: tool.status === 'error' ? 'red' : 'grey',
    content: body || '_无输出_',
    textSize: 'notation',
  });
}

/** 每个工具的正文输出预算：工具越多，单个工具留的字符越少。 */
function toolOutputBudget(state: RunState): number {
  let count = 0;
  for (const block of state.blocks) if (block.kind === 'tool') count += 1;
  return Math.max(160, Math.min(1200, Math.floor(8000 / Math.max(1, count))));
}

/** 工具面板标题：`✅ **bash** — npm test (21:23)`。 */
function toolTitle(tool: ToolEntry): string {
  const clock = formatClock(tool.completedAt ?? tool.startedAt);
  const title = toolHeaderText(tool, clock ? ` (${clock})` : '');
  return title;
}

/** 内容组的元素成本（口径 = 递归 `elements` 数组成员，与飞书实测判据一致）。 */
const TOOL_PANEL_ELEMENTS = 2;
const PANEL_ELEMENTS = 2;
const TEXT_BLOCK_ELEMENTS = 1;
/** 内容区（blocks）可用的元素预算 = 总预算 − 固定开销预留。 */
const CONTENT_ELEMENT_BUDGET = MAX_CARD_ELEMENTS - 20;

/** 单个内容组的元素成本（保守：宁多不少）。 */
function groupElementCost(group: BlockGroup): number {
  if (group.kind === 'tool') return TOOL_PANEL_ELEMENTS;
  if (group.kind === 'text') return TEXT_BLOCK_ELEMENTS;
  return PANEL_ELEMENTS;
}

/**
 * 元素预算内从最新往回选择可见的内容组。 — 被省略的数量由调用方与 `omittedBlocks` 合并后渲染成一条 `_已省略 N
 * 个早期步骤_`——同一时间线的两个省略来源不能各出一行。
 */
function selectVisibleGroups(groups: BlockGroup[]): {
  visible: BlockGroup[];
  omitted: number;
} {
  if (groups.length === 0) return { visible: groups, omitted: 0 };
  let used = 0;
  let start = groups.length;
  for (let i = groups.length - 1; i >= 0; i--) {
    const cost = groupElementCost(groups[i]);
    if (start < groups.length && used + cost > CONTENT_ELEMENT_BUDGET) break;
    used += cost;
    start = i;
  }
  return { visible: groups.slice(start), omitted: start };
}

/**
 * Fallback-tier budget configuration (degraded vs extreme share one builder,
 * differing only in how aggressively content is cut).
 */
interface BudgetTierConfig {
  /** Max thinking blocks to keep. */
  thinkingKeep: number;
  /** Thinking block truncation byte budget. */
  thinkingBytes: number;
  /** Max tool blocks to keep. */
  toolKeep: number;
  /** Text block truncation byte budget. */
  textBytes: number;
}

const DEGRADED_TIER: BudgetTierConfig = {
  thinkingKeep: DEGRADED_THINKING_KEEP,
  thinkingBytes: REASONING_BYTES,
  toolKeep: DEGRADED_TOOL_KEEP,
  textBytes: TEXT_BYTES,
};

const EXTREME_TIER: BudgetTierConfig = {
  thinkingKeep: 1,
  thinkingBytes: DEGRADED_THINKING_BYTES,
  toolKeep: EXTREME_TOOL_KEEP,
  textBytes: DEGRADED_TEXT_BYTES,
};

/** Bottom action buttons: stop (if running) + compact (if applicable) + new session (always). */
function actionButtonList(state: RunState, options: RunCardRenderOptions): object[] {
  const actionButtons: object[] = [];
  // finalizing 也显示停止按钮（进程未退出，用户可 /stop）
  const showStop = isRunActive(state.terminal);
  if (showStop) {
    actionButtons.push(stopButton(state.runId));
  }
  // Compact 按钮：到达任意终态即可压缩（含异常退出），compaction 卡除外
  if (shouldShowCompactButton(state, options)) {
    actionButtons.push(compactButton(state.runId));
  }
  actionButtons.push(newSessionButton());
  return actionButtons;
}

/** Bottom action row: spacer + column_set of actionButtonList (估算与渲染共用）。 */
function actionRow(state: RunState, options: RunCardRenderOptions): object[] {
  const actionButtons = actionButtonList(state, options);
  if (actionButtons.length === 0) return [];
  return [
    { tag: 'div', text: { content: '‎', tag: 'lark_md' } }, // spacer
    {
      tag: 'column_set',
      columns: actionButtons.map((btn) => ({
        tag: 'column',
        width: 'auto',
        elements: [btn],
      })),
    },
  ];
}

/** 审批区位于 body 最底部（底部操作行之后）：待审批时决策按钮不遮挡内容流。 */
function approvalArea(state: RunState): object[] {
  const elements: object[] = [];
  for (const slot of state.approvals ?? []) {
    elements.push(
      ...renderApprovalArea(slot.view, {
        expired: slot.expired,
        runId: state.runId,
        terminal: state.terminal,
      }),
    );
  }
  return elements;
}

/**
 * 紧凑审批区（skeleton/truncatedSkeleton 兜底专用）：完整审批区不受估算器管辖、不参与 degraded/extreme
 * 分层裁剪，pathological 输入（超长 reason、题数×选项爆元素数）会让所有兜…
 */
function approvalAreaCompact(state: RunState): object[] {
  const elements: object[] = [];
  for (const slot of state.approvals ?? []) {
    elements.push(
      ...renderApprovalAreaCompact(slot.view, {
        expired: slot.expired,
        runId: state.runId,
        terminal: state.terminal,
      }),
    );
  }
  return elements;
}

/** 「早期步骤」省略提示：同一时间线的所有省略来源共用一个计数、只出一行。 */
function omittedStepsHint(total: number): object[] {
  return total > 0 ? [markdownDiv(`_💡 已省略 ${total} 个早期步骤_`)] : [];
}

/** 只含状态层省略（不做进度组裁剪的路径用）。 */
function omittedBlocksHint(state: RunState): object[] {
  return omittedStepsHint(state.omittedBlocks ?? 0);
}

/** Assemble the card shell (schema/config/header) around body elements. */
function assembleRunCard(
  state: RunState,
  options: RunCardRenderOptions,
  elements: object[],
): object {
  return {
    schema: '2.0',
    config: { wide_screen_mode: true, update_multi: true },
    header: {
      template: headerTemplate(state),
      title: { content: headerTitle(state, options), tag: 'plain_text' },
    },
    // goal 区块紧随状态行（所有预算档位都以此为第一元素），让"目标是什么/
    // 第几轮"出现在折叠面板之前；它只有 2–3 个元素，兜底档位也扛得住。
    body: { elements: insertAfterStatusRow(elements, buildGoalSection(state)) },
  };
}

/** 把目标区块插到状态行之后。 */
function insertAfterStatusRow(elements: object[], extra: object[]): object[] {
  if (extra.length === 0) return elements;
  return [elements[0], ...extra, ...elements.slice(1)];
}

/**
 * Build a budget-fallback tier (degraded or extreme): keep the last N thinking blocks and last N tools,
 * truncate text/thi…
 */
function buildFallbackElements(
  state: RunState,
  options: RunCardRenderOptions,
  tier: BudgetTierConfig,
): object[] {
  const outputMax = toolOutputBudget(state);

  // 单遍分桶：thinking / tool（保持原相对顺序）
  const { thinking: allThinkingBlocks, tool: allToolBlocks } = bucketThinkingAndTool(state.blocks);
  const thinkingBlocksToShow = allThinkingBlocks.slice(-tier.thinkingKeep);
  const toolsToShow = allToolBlocks.slice(-tier.toolKeep);

  // use object references (like the extreme path) instead of timestamps.
  // RunBlock.timestamp has millisecond precision; ≥2 thinking blocks sharing a
  // timestamp collapse to one Set entry, so `has(block.timestamp)` lets ALL
  // same-timestamp blocks (including ones meant to be omitted) pass through —
  // inflating the card past 28KB and contradicting the "N omitted" hint.
  // `thinkingBlocksToShow` is a slice of `allThinkingBlocks`, so the blocks
  // retain stable references and the Set membership check is exact.
  const thinkingSetToShow = new Set(thinkingBlocksToShow);
  const toolIdsToShow = new Set(toolsToShow.map((b) => b.tool.id));
  const filteredBlocks = state.blocks.filter((block) => {
    if (block.kind === 'thinking') {
      return thinkingSetToShow.has(block);
    }
    if (block.kind === 'tool') {
      return toolIdsToShow.has(block.tool.id);
    }
    return true; // keep all non-thinking, non-tool blocks
  });

  // 降级路径只渲染 thinking/text/tool/notice；plan/file_change 块不渲染内容
  // （正常路径已可见，降级预算紧张），但必须计数留痕，禁止静默丢弃。
  const groupsToRender = groupBlocks(filteredBlocks);
  const omittedPlanOrFileChange = groupsToRender.filter(
    (g) => g.kind === 'plan' || g.kind === 'file_change',
  ).length;

  // 状态层丢弃 + 降级裁掉的早期思考/工具 + 不渲染内容的计划/文件变更合并成
  // 一条提示，置于卡片顶部——不能等内容循环结束再追加，否则会落在最后一条
  // 输出之后，打乱「输出收尾」观感。
  const totalOmitted =
    (state.omittedBlocks ?? 0) +
    Math.max(0, allThinkingBlocks.length - tier.thinkingKeep) +
    Math.max(0, allToolBlocks.length - tier.toolKeep) +
    omittedPlanOrFileChange;

  const elements: object[] = [
    statusRow(state),
    ...gitRow(state),
    ...omittedStepsHint(totalOmitted),
  ];

  // notices 作为普通消息按时间插入内容流（与正常路径同语义）；降级只裁剪
  // 内容块，不裁剪运行期通知。
  const contentItems = mergeNoticesIntoContent(groupsToRender, state.notices);
  // Render thinking/text/tool/notice in chronological order
  for (const item of contentItems) {
    if (item.kind === 'notice') {
      elements.push(renderNoticeRow(item.notice));
      continue;
    }
    const group = item;
    if (group.kind === 'thinking') {
      const ts = formatTimestamp(group.timestamp);
      const title = '💭 **思考完成**';
      const content = truncateUtf8WithOmissionMarker(group.content, tier.thinkingBytes);
      const header = ts ? `${title} (${ts})` : title;
      elements.push(
        collapsibleMarkdownPanel({
          title: header,
          expanded: false,
          border: 'grey',
          content,
          textSize: 'notation',
        }),
      );
    } else if (group.kind === 'text') {
      const content = truncateUtf8(group.content, tier.textBytes, true, '…（已截断）\n');
      const ts = formatTimestamp(group.timestamp);
      elements.push(...renderTextBlock(content, ts));
    } else if (group.kind === 'tool') {
      // Show tool individually (each tool is independent now)
      elements.push(renderTool(group.tool, outputMax));
    }
  }

  elements.push(...buildSummaryContent(state, { includeNotices: false }));
  elements.push(...actionRow(state, options));
  elements.push(...worktreeSwitchRow(state));
  elements.push(...approvalArea(state));

  return elements;
}

/** Build degraded elements when full card exceeds 28KB budget. */
function buildDegradedElements(state: RunState, options: RunCardRenderOptions): object[] {
  return buildFallbackElements(state, options, DEGRADED_TIER);
}

/** Extreme fallback when even degraded card exceeds 28KB. */
function buildExtremeFallbackElements(state: RunState, options: RunCardRenderOptions): object[] {
  return buildFallbackElements(state, options, EXTREME_TIER);
}

/** 状态行内容：**一行、一个 div、窄屏不换行**。 */
export function statusLine(state: RunState): string {
  const parts: string[] = [];
  // 等待人工决策是「现在卡在哪儿」的唯一线索，值得在状态行重复一次 header
  // （窄屏上用户往往只扫这一行）。其余活动词（思考中/输出中）不重复，header 有。
  if (hasPendingApproval(state) && state.terminal === 'running') parts.push('✋ 等待审批');
  const elapsed = elapsedLabel(state);
  if (elapsed) parts.push(`⏱ ${elapsed}`);

  // 运行期投影在终态也保留：DSH 卡片完成时，耗时/步数/
  // 上下文百分比是这一跑留下的最后快照，撤掉后用户只能从 summary 的累计口径
  // 重新推算。summary 仍展示最终 usage，两者口径不同、并存不冲突。
  const live = state.liveStatus;
  if (live) {
    if (live.steps !== undefined) parts.push(`🧰 ${live.steps} 步`);
    if (
      live.contextUsed !== undefined &&
      live.contextLimit !== undefined &&
      live.contextLimit > 0
    ) {
      // 官方口径：projectedTokens ?? pressureTokens，取整封顶 100；`~` 表示投影值。
      const pct = Math.min(100, Math.round((live.contextUsed / live.contextLimit) * 100));
      parts.push(`📊 ~${pct}%`);
    } else if (live.contextUsed !== undefined) {
      parts.push(`📊 ${formatTokenK(live.contextUsed)}`);
    }
  }

  if (parts.length === 0) {
    // 没有任何可用指标时退回状态词（骨架卡/测试构造的状态没有时间戳）。
    return terminalToLabel(state.terminal);
  }
  return parts.join(' · ');
}

/** 耗时文案：`12s` / `2m13s` / `1h04m` / `2d3h`。空 = 无时间戳。 */
function elapsedLabel(state: RunState): string {
  return formatElapsed(state.startedAt, state.finishedAt);
}

/** 状态行元素（full/degraded/extreme/skeleton 共用）。 */
function statusRow(state: RunState): object {
  return markdownDiv(statusLine(state), 'notation');
}

/** Git 行 + Run 结束 notice；非 Git / 读取失败时省略 Git 行（notice 例外）。 */
function gitRow(state: RunState): object[] {
  const elements: object[] = [];
  if (state.git?.snapshot) {
    elements.push(markdownDiv(`🌿 ${formatRunCardGitLine(state.git.snapshot)}`, 'notation'));
  }
  if (state.git?.notice) {
    elements.push(markdownDiv(`_${state.git.notice}_`, 'notation'));
  }
  return elements;
}

/**
 * 底部 worktree 切换行：单独一行，不并进 actionRow。
 *
 * 运行中底部已有 stop + Compact + 新会话，再塞一个 auto 列会在手机窄屏
 * （320–360px）把文案挤成省略号。这里单独一行、按钮占满卡片宽度（`fill`），
 * 标签带上 worktree 名（截断到 16 个显示单位），滚到底部也能看清切到哪。
 */
function worktreeSwitchRow(state: RunState): object[] {
  const switchTo = state.git?.switchTo;
  if (!switchTo) return [];
  const name = truncateToDisplayWidth(switchTo.name || '此 worktree', 16);
  return [
    { tag: 'div', text: { content: '‎', tag: 'lark_md' } }, // spacer
    {
      tag: 'column_set',
      columns: [
        {
          tag: 'column',
          width: 'weighted',
          weight: 1,
          elements: [
            cardButton(
              `🧵 切换到 ${name}`,
              {
                cmd: 'git.useWorktree',
                path: switchTo.path,
              },
              { width: 'fill' },
            ),
          ],
        },
      ],
    },
  ];
}

/**
 * Minimal skeleton card — the final safety net when even the extreme fallback exceeds the 28KB budget
 * (pathological high-…
 */
function buildSkeletonElements(state: RunState, options: RunCardRenderOptions): object[] {
  const elements: object[] = [];

  elements.push(statusRow(state));
  elements.push(...gitRow(state));
  elements.push(
    markdownDiv('_⚠️ 输出过大且含大量转义字符，已省略全部内容以避免超限；完整内容请查日志_'),
  );

  // Summary (token stats etc.) — static, bounded size
  elements.push(...buildSummaryContent(state));

  // 信息保真 skeleton 也渲染审批区——极端兜底不丢审批入口
  //（待审批被静默吞掉 = 用户永远看不到审批请求）。
  elements.push(...approvalArea(state));

  // Bottom action row: stop (if running/finalizing) + compact (if applicable) + new session (always).
  // Degraded paths must keep the action buttons reachable (design constraint).
  elements.push(...actionRow(state, options));
  elements.push(...worktreeSwitchRow(state));

  return elements;
}

/** Single-pass bucket of thinking/tool blocks, preserving original relative order. */
function bucketThinkingAndTool(blocks: RunBlock[]): {
  thinking: Extract<RunBlock, { kind: 'thinking' }>[];
  tool: Extract<RunBlock, { kind: 'tool' }>[];
} {
  const thinking: Extract<RunBlock, { kind: 'thinking' }>[] = [];
  const tool: Extract<RunBlock, { kind: 'tool' }>[] = [];
  for (const block of blocks) {
    if (block.kind === 'thinking') {
      thinking.push(block);
    } else if (block.kind === 'tool') {
      tool.push(block);
    }
  }
  return { thinking, tool };
}

/**
 * 镜像对单源：thinking/plan/file_change 三个 collapsible 面板组的{ title, expanded, border, content } 描述，供
 * renderContentGroups 渲染。
 */
function describePanelGroup(
  group: BlockGroup,
  prepared: GroupContentPrepared,
): { title: string; expanded: boolean; border: PanelBorder; content: string } | null {
  if (group.kind === 'tool') return null;
  const ts = formatTimestamp(group.timestamp);
  const suffix = ts ? ` (${ts})` : '';
  if (group.kind === 'thinking') {
    const title = (group.active ? '💭 **思考中**' : '💭 **思考完成**') + suffix;
    return { title, expanded: group.active, border: 'grey', content: prepared.get(group) ?? '' };
  }
  if (group.kind === 'plan') {
    const title = (group.active ? '📋 **执行计划**' : '📋 **计划完成**') + suffix;
    return { title, expanded: group.active, border: 'blue', content: prepared.get(group) ?? '' };
  }
  if (group.kind === 'file_change') {
    const opIcon =
      group.operation === 'create'
        ? '🆕'
        : group.operation === 'edit'
          ? '✏️'
          : group.operation === 'delete'
            ? '🗑️'
            : '📖';
    const title = `${opIcon} **文件改动**${suffix}`;
    const content = group.diff
      ? `**${group.path}**\n\n\`\`\`\n${group.diff}\n\`\`\``
      : `**${group.path}** (${group.operation})`;
    return { title, expanded: false, border: 'grey', content };
  }
  return null;
}

/** CardKit 2.0 renderer - simplified for streaming (no tabs) */
export function renderRunCard(state: RunState, options: RunCardRenderOptions = {}): object {
  return renderRunCardDetailed(state, options).card;
}

/** Render a run card with metadata the bridge needs to deliver an answer that cannot fit in one Feishu card. */
export function renderRunCardDetailed(
  state: RunState,
  options: RunCardRenderOptions = {},
): RunCardRenderOutcome {
  if (state.finalAnswer?.content.trim()) {
    return buildFinalAnswerPriorityCard(state, options);
  }
  return { card: renderTimelineRunCard(state, options), finalAnswerStatus: 'none' };
}

/** 时间线卡：finalAnswer 未就绪时的常规流式渲染（不是历史兼容路径）。 */
function renderTimelineRunCard(state: RunState, options: RunCardRenderOptions): object {
  const groups = groupBlocks(state.blocks);
  const prepared = prepareGroupContent(groups);
  const elements: object[] = [
    statusRow(state),
    ...gitRow(state),
    ...buildChronologicalContent(state, prepared, groups, state.omittedBlocks ?? 0),
    ...buildSummaryContent(state, { includeNotices: false }),
    ...actionRow(state, options),
    ...worktreeSwitchRow(state),
    ...approvalArea(state),
  ];
  const card = assembleRunCard(state, options, elements);
  if (withinRunCardBudget(card)) return card;

  const degradedCard = assembleRunCard(state, options, buildDegradedElements(state, options));
  if (withinRunCardBudget(degradedCard)) {
    return degradedCard;
  }

  // Extreme fallback: even degraded exceeds budget
  const extremeCard = assembleRunCard(state, options, buildExtremeFallbackElements(state, options));

  // Final safety net: extreme fallback 是最后一层，但高转义内容（反斜杠 4× 膨胀）
  // 可能让 extreme 产物本身 >28KB。补上 stringify 兜底（与 normal/degraded 对称）：
  // 超预算则降级到结构性保证 ≤28KB 的 skeleton 卡，避免飞书 11310 整卡不可用。
  if (withinRunCardBudget(extremeCard)) {
    return extremeCard;
  }

  const skeletonCard = assembleRunCard(state, options, buildSkeletonElements(state, options));
  // skeleton 卡是静态结构，理论上必 ≤28KB；但审批区/summary 携带 agent 产出
  // 文本，仍可能把任一维度顶爆（此前只查字节——题数×选项的元素数超限会漏网）。
  // 保留兜底断言以防未来结构膨胀；超限则降级到 truncatedSkeleton。
  if (withinRunCardBudget(skeletonCard)) {
    return skeletonCard;
  }

  // 理论上不可达：skeleton 已是静态最小结构。若仍超限（超长 reason、题数×
  // 选项爆元素数等审批区输入），硬截断只丢 summary 与完整审批区——审批入口
  // （紧凑形态：标题 + 摘要 + 决策/跳过按钮）与 stop/新会话按钮是红线，任何
  // 一级兜底都不能把它们截掉（丢了用户就再也停不下这个 run / 答不了审批）。
  const truncatedSkeleton = {
    ...skeletonCard,
    body: {
      elements: [
        statusRow(state),
        ...gitRow(state),
        markdownDiv('_⚠️ 输出过大_'),
        ...approvalAreaCompact(state),
        ...actionRow(state, options),
        ...worktreeSwitchRow(state),
      ],
    },
  };
  if (withinRunCardBudget(truncatedSkeleton)) {
    return truncatedSkeleton;
  }

  const firstApproval = state.approvals?.find((approval) => !approval.expired);
  return assembleRunCard(state, options, [
    statusRow(state),
    ...gitRow(state),
    markdownDiv('_⚠️ 输入过大，已显示最小操作卡_'),
    markdownDiv('✋ **等待审批**（完整内容请查终端 / Web UI）'),
    ...(firstApproval
      ? [
          cardButton('❌ 拒绝', {
            cmd: 'approval.respond',
            decision: 'decline',
            requestId: firstApproval.view.requestId,
            runId: state.runId,
            nonce: mkNonce(),
          }),
        ]
      : []),
    ...(isRunActive(state.terminal) ? [stopButton(state.runId)] : []),
    newSessionButton(),
    ...worktreeSwitchRow(state),
  ]);
}

/** Exact-match marker: the body is delivered as an attached Markdown file. */
export const FINAL_ANSWER_OVERFLOW_MARKER = '_最终回答较长，完整内容见随附的 Markdown 文件_';

/**
 * Build a card around the authoritative final answer. — If the answer cannot fit even without
 * progress/summary, the card carries an explicit marker and the bridge sends the complete answer as a Markdown
 * file attachment (never as plain…
 */
function buildFinalAnswerPriorityCard(
  state: RunState,
  options: RunCardRenderOptions,
): RunCardRenderOutcome {
  const finalAnswer = state.finalAnswer!;
  const groups = groupBlocks(state.blocks);
  const prepared = prepareGroupContent(groups);
  const safeAnswer = truncateMarkdownTables(finalAnswer.content);
  const ts = formatTimestamp(finalAnswer.timestamp);
  const answerElements = renderTextBlock(safeAnswer, ts);
  const baseOmitted = state.omittedBlocks ?? 0;
  const fixedStart = [statusRow(state), ...gitRow(state)];
  const summary = buildSummaryContent(state, { includeNotices: false });
  const controls = [
    ...actionRow(state, options),
    ...worktreeSwitchRow(state),
    ...approvalArea(state),
  ];

  const buildWithProgress = (start: number, includeSummary: boolean): object => {
    const renderedProgress = renderContentGroups(state, prepared, groups.slice(start));
    // 状态层丢弃的块与进度组裁剪合并成一个计数。start=0（全部保留）或
    // start=groups.length（不渲染进度）时没有进度组被裁掉，只剩状态层那部分。
    const omittedAtRender = start < groups.length ? start : 0;
    const progress = [...omittedStepsHint(baseOmitted + omittedAtRender), ...renderedProgress];
    return assembleRunCard(state, options, [
      ...fixedStart,
      ...progress,
      ...answerElements,
      ...(includeSummary ? summary : []),
      ...controls,
    ]);
  };

  let best = buildWithProgress(groups.length, true);
  if (withinRunCardBudget(best)) {
    for (let start = groups.length - 1; start >= 0; start--) {
      const candidate = buildWithProgress(start, true);
      if (!withinRunCardBudget(candidate)) break;
      best = candidate;
    }
    // 正文已经在卡里（表格超限只是少渲染最旧的几张，原位有省略提示），
    // 不再走补发通道。
    return { card: best, finalAnswerStatus: 'full' };
  }

  // The answer outranks the usage summary. Keep the answer and controls first,
  // then retry without the summary before declaring a physical overflow.
  const withoutSummary = buildWithProgress(groups.length, false);
  if (withinRunCardBudget(withoutSummary)) {
    return { card: withoutSummary, finalAnswerStatus: 'full' };
  }

  // 正文交给文件后，卡片仍要回答「这次花了多少」：统计是溢出卡唯一还带信息的
  // 部分。先按完整 summary 组装（后台任务也在），超预算就只留用量统计——
  // 统计本身只有几行，不能因为任务清单长而整块丢掉。最后一档退回最小卡，
  // 保证任何输入都不会产出飞书拒收的超限卡。
  const buildOverflow = (summaryElements: object[]): object =>
    assembleRunCard(state, options, [
      ...fixedStart,
      ...omittedBlocksHint(state),
      markdownDiv(FINAL_ANSWER_OVERFLOW_MARKER),
      ...summaryElements,
      ...controls,
    ]);
  const overflowWithSummary = buildOverflow(summary);
  // summary 首元素就是该终态的结论（done 是统计，error/interrupted 是原因），
  // 丢掉后台任务清单后通常足够小；仍超限才退回最小卡。
  const conclusionOnly = withinRunCardBudget(overflowWithSummary)
    ? overflowWithSummary
    : buildOverflow(summary.slice(0, 1));
  const overflowCard = withinRunCardBudget(conclusionOnly) ? conclusionOnly : buildOverflow([]);
  return {
    card: overflowCard,
    finalAnswerStatus: 'overflow',
    finalAnswerText: finalAnswer.content,
  };
}

/**
 * 正常路径内容循环，时间线卡（buildChronologicalContent）与答案优先卡的进度后缀（buildFinalAnswerPriorityCard）
 * 共用：notices 作为普通消息按到达时间插入内容流（有内容时不再沉到 s…
 */
function renderContentGroups(
  state: RunState,
  prepared: GroupContentPrepared,
  visible: BlockGroup[],
): object[] {
  const elements: object[] = [];
  const outputMax = toolOutputBudget(state);
  const contentItems = mergeNoticesIntoContent(visible, state.notices);
  for (const item of contentItems) {
    if (item.kind === 'notice') {
      elements.push(renderNoticeRow(item.notice));
      continue;
    }
    const group = item;
    if (group.kind === 'tool') {
      elements.push(renderTool(group.tool, outputMax));
      continue;
    }
    if (group.kind === 'text') {
      const content = prepared.get(group) ?? '';
      const ts = formatTimestamp(group.timestamp);
      elements.push(...renderTextBlock(content, ts));
      continue;
    }
    const spec = describePanelGroup(group, prepared);
    if (!spec) continue;
    elements.push(
      collapsibleMarkdownPanel({
        title: spec.title,
        expanded: spec.expanded,
        border: spec.border,
        content: spec.content,
        textSize: 'notation',
      }),
    );
  }
  return elements;
}

/** 同时满足飞书字节、元素、组件三轴预算。 */
function withinRunCardBudget(card: object): boolean {
  return fitsCardBudget(card);
}

/** Build content in chronological order using groupBlocks to interleave thinking/text/tools. */
function buildChronologicalContent(
  state: RunState,
  prepared: GroupContentPrepared,
  groups: BlockGroup[],
  baseOmitted = 0,
): object[] {
  // 节点预算内从最新往回选择可见组：超限时只省略最旧的几步，不整卡降级。
  // 状态层已丢的块（baseOmitted）与这里裁掉的组合并成一条提示。
  const { visible, omitted } = selectVisibleGroups(groups);
  const elements: object[] = [...omittedStepsHint(baseOmitted + omitted)];
  elements.push(...renderContentGroups(state, prepared, visible));

  if (elements.length === 0) {
    elements.push(markdownDiv('_暂无输出_'));
  }

  return elements;
}

// --- 终态 summary 分支（模块级命名 handler，供 Map 查表分发） ---
// 每个 handler 只往 elements 追加自己那一段，文案/字段顺序/元素数量逐字保留。

type SummaryHandler = (state: RunState, elements: object[]) => void;

/** running 时不显示统计（仍在生成）；原分支直接 return，不追加元素。 */
function summaryRunning(_state: RunState, _elements: object[]): void {}

function summaryFinalizing(_state: RunState, elements: object[]): void {
  elements.push(markdownDiv('⏳ **等待进程退出…**'));
}

function summaryError(state: RunState, elements: object[]): void {
  // 服务方内容审核截断（多为误报）不是「程序出错」：照抄英文内部报文会让
  // 用户以为代码或配置坏了。文案说清三件事——谁拦的、改动还在、下一步。
  if (isContentFilterFailure(state.errorMsg)) {
    elements.push(
      markdownDiv(
        '⚠️ **服务方内容审核拦截**\n\n' +
          '模型输出被上游安全策略截断（`content_filter`），多数是误报，不是代码或配置问题。\n' +
          '本回合已中止；已写入磁盘的改动都还在。重试仍被拦截时，可换模型或稍后再试。',
      ),
    );
  } else {
    elements.push(markdownDiv(`⚠️ **运行出错**\n\n${state.errorMsg ?? '未知错误'}`));
  }
}

function summaryInterrupted(state: RunState, elements: object[]): void {
  // 中断来源三元：审批超时 / 用户取消审批 / 用户主动终止。
  // 显式原因优先：approvalExpired 是粘性标记（cancel 语义下 agent 可能继续跑），
  // 用户随后主动 /stop 时若仍按过期渲染，就把「我自己停的」误报成自动取消。
  const expiredApproval =
    state.interruptedReason === 'approval_timeout' ||
    (state.interruptedReason === undefined &&
      (state.approvalExpired === true || (state.approvals ?? []).some((a) => a.expired)));
  elements.push(
    markdownDiv(
      expiredApproval
        ? '⏰ **审批超时未响应，已自动取消**'
        : state.interruptedReason === 'approval_cancelled'
          ? '⏹ **已取消审批，任务终止**'
          : '⏹ **已被用户终止**',
    ),
  );
}

function summaryIdleTimeout(state: RunState, elements: object[]): void {
  elements.push(
    markdownDiv(`⏱ **已超时**\n\n${state.idleTimeoutMinutes ?? 0} 分钟无响应，已自动终止`),
  );
}

/** 终态用量区块（纯文本）：run 卡 summary、溢出卡都从这里取，保证「统计长什么样」只有一份定义。 */
function usageStatsMarkdown(state: RunState): string {
  const result = state.resultSubtype ?? 'success';
  // goal 本 run 读不到（known=false）时不能写「已完成」：这是 GoalStateEvent
  // 契约里明令禁止的推断（读不到 ≠ 没有目标）。run 本身成功，只是目标维度未知。
  const goalUnknown = state.terminal === 'done' && state.goalKnown === false;

  // RunState 的用量字段就是 formatUsageStats 的入参形态（同为
  // `UsageSnapshot`）——原先这里逐字段抄了 17 行，加一个字段要同时改
  // RunState、FinishMeta 和这张清单（§9.21）。
  return formatUsageStats(state, {
    showResult: true,
    result,
    // 本轮结束但目标继续：不能报"已完成"，也不能说"出错"。disarmed 时
    // 不会再自动起轮，首行照实写"未自动续跑"。
    ...(state.terminal === 'goal_continuing'
      ? {
          completedLabel: goalWillAutoContinue(state.goal)
            ? '⏳ 本轮结束 · 目标仍在继续'
            : '⏳ 本轮结束 · 目标未自动续跑',
        }
      : goalUnknown
        ? { completedLabel: '✅ 本轮完成 · 目标状态未确认' }
        : {}),
  });
}

/** 成功/目标继续/其它终态：usage 统计 + 后台任务（原 else 兜底分支）。 */
function summaryResult(state: RunState, elements: object[]): void {
  const hasContent = state.blocks.length > 0 || !!state.finalAnswer?.content.trim();
  // 压缩（operationKind='compaction'）不会返回 agent 正文——引擎只压缩上下文
  // 窗口，空内容属正常，不能沿用普通 run 的「（未返回内容）」异常信号。
  // 所有会压缩的 agent（codex/claude/kimi/opencode/pi）
  // 都经 streamCompact 走这条共享渲染路径，一处覆盖全部。
  const empty = hasContent
    ? ''
    : state.operationKind === 'compaction'
      ? '\n\n🗜 Compact 完成'
      : '\n\n（未返回内容）';

  elements.push(markdownDiv(usageStatsMarkdown(state) + empty));

  // 后台任务：跨 turn 生命周期，必须显式告知并可逐个停止。
  elements.push(...buildBackgroundJobsSection(state));
}

/** terminal → summary handler。 */
const SUMMARY_HANDLERS = new Map<RunTerminal, SummaryHandler>([
  ['running', summaryRunning],
  ['finalizing', summaryFinalizing],
  ['error', summaryError],
  ['interrupted', summaryInterrupted],
  ['idle_timeout', summaryIdleTimeout],
  ['done', summaryResult],
  ['goal_continuing', summaryResult],
]);

/** Build summary tab content */
function buildSummaryContent(
  state: RunState,
  options: { includeNotices?: boolean } = {},
): object[] {
  const elements: object[] = [];

  // 运行期通知默认仍走 summary（skeleton 兜底：内容区整体缺失时唯一可见位置）。
  // 正常/degraded/extreme 路径传入 includeNotices:false——通知已作为普通消息
  // 按时间线内联渲染（renderNoticeRow），避免同一通知渲染两遍。
  if (options.includeNotices !== false) {
    for (const notice of state.notices ?? []) {
      elements.push(renderNoticeRow(notice));
    }
  }

  const handler = SUMMARY_HANDLERS.get(state.terminal) ?? summaryResult;
  handler(state, elements);
  return elements;
}

/** 终态卡最多列几个后台任务（多出来的只报数）。 */
const MAX_BACKGROUND_JOB_LINES = 3;

/** 命令在手机上可直接内联的显示宽度上限（半角单位，CJK/emoji 记 2）。 */
const BACKGROUND_JOB_INLINE_MAX = 36;

/** 代码块再长到这个程度才折叠：约 180 个半角宽度或 6 行。 */
const BACKGROUND_JOB_FOLD_DISPLAY_MAX = 180;
const BACKGROUND_JOB_FOLD_LINES = 6;

/** 任务状态标签：宿主的两态 + 桥侧观测出的「已结束 / 状态未知」。 */
function backgroundJobStatusLabel(status: string | undefined): string {
  if (status === 'ended') return '已结束';
  if (status === 'unknown') return '状态未知';
  return status === 'stopping' ? '停止中' : '运行中';
}

/** 行尾状态（live 任务返回空串：运行中本来就是默认状态）。 */
function backgroundJobStatusTail(status: string | undefined): string {
  if (status === 'ended') return '✅ 已结束';
  if (status === 'unknown') return '⚠️ 状态未知';
  return '';
}

/**
 * 生成能包住任意反引号串的代码围栏。命令里的 shell 反引号不能替换成 `'`
 * （那是改内容），只能选比内容里最长反引号串更长的围栏。
 */
function codeFenceFor(content: string): string {
  let longest = 0;
  let run = 0;
  for (const ch of content) {
    if (ch === '`') {
      run += 1;
      longest = Math.max(longest, run);
    } else {
      run = 0;
    }
  }
  return '`'.repeat(Math.max(3, longest + 1));
}

/** 后台任务小节：命令独占一行，停止按钮单独一行。 */
function buildBackgroundJobsSection(state: RunState): object[] {
  const jobs = state.backgroundJobs ?? [];
  if (jobs.length === 0) return [];

  // 仍在跑的排前面：用户最先要知道的是"哪些还在占资源"。
  const running = jobs.filter((job) => isLiveBackgroundJob(job));
  const unknown = jobs.filter((job) => job.status === 'unknown');
  const ended = jobs.filter((job) => !isLiveBackgroundJob(job) && job.status !== 'unknown');
  const ordered = [...running, ...unknown, ...ended];

  // 计数逐维列出：只说「N 个任务」会让"都还在跑"与"都结束了"读起来一样。
  const counts: string[] = [];
  if (running.length > 0) counts.push(`${running.length} 个仍在运行`);
  if (unknown.length > 0) counts.push(`${unknown.length} 个状态未知`);
  if (ended.length > 0) counts.push(`${ended.length} 个已结束`);
  const headline = ended.length === jobs.length ? '已全部结束' : counts.join(' · ');

  const elements: object[] = [markdownDiv(`🧵 **后台任务** ${headline}`)];
  if (running.length + unknown.length > 0) {
    elements.push(markdownDiv('_本轮结束后继续，可逐个停止_', 'notation'));
  }

  ordered.slice(0, MAX_BACKGROUND_JOB_LINES).forEach((job, index) => {
    const label = job.label.trim();
    const tail = backgroundJobStatusTail(job.status);
    const lineCount = label === '' ? 0 : label.split(/\r?\n/).length;
    const inline =
      label.length > 0 &&
      lineCount === 1 &&
      !label.includes('`') &&
      displayWidth(label) <= BACKGROUND_JOB_INLINE_MAX;
    if (inline) {
      elements.push(markdownDiv(`· \`${label}\`${tail ? ` · ${tail}` : ''}`));
    } else {
      // 多行/超宽/含反引号：代码块保留完整命令；只有超长才折叠。
      // 命令原文一个字都不改，状态出现在围栏之后。
      const fence = codeFenceFor(label);
      const content = `${fence}\n${label}\n${fence}${tail ? `\n\n${tail}` : ''}`;
      const fold =
        lineCount > BACKGROUND_JOB_FOLD_LINES ||
        displayWidth(label) > BACKGROUND_JOB_FOLD_DISPLAY_MAX;
      elements.push(
        fold
          ? collapsibleMarkdownPanel({
              title: `🧵 任务 ${index + 1} · ${backgroundJobStatusLabel(job.status)} · 点击展开完整命令`,
              expanded: false,
              border: 'grey',
              content,
              textSize: 'notation',
            })
          : markdownDiv(content),
      );
    }
    // 已结束的任务不再给停止入口——那个按钮点下去只会回「可能已自行结束」。
    if (job.status === 'ended') return;
    elements.push({
      tag: 'column_set',
      columns: [
        {
          tag: 'column',
          width: 'auto',
          elements: [
            cardButton(
              '⏹ 停止',
              { cmd: 'job.kill', runId: state.runId, jobId: job.id },
              { size: 'small', type: 'danger' },
            ),
          ],
        },
      ],
    });
  });
  if (jobs.length > MAX_BACKGROUND_JOB_LINES) {
    elements.push(markdownDiv(`_…另有 ${jobs.length - MAX_BACKGROUND_JOB_LINES} 个任务_`));
  }
  return elements;
}

/** CardKit 2.0 header title — agent-aware via options.agentKind. */
function headerTitle(state: RunState, options: RunCardRenderOptions = {}): string {
  const agent = agentDisplayName(options.agentKind ?? 'claude');
  // 本轮 turn 结束但 goal 仍 active：这是"一轮结束"，不是"任务完成"。标题
  // 必须说清楚，否则用户会以为活儿干完了。会不会自动续跑（armed）决定后半句
  // ——disarmed 时写"目标继续"同样是错的。
  if (state.terminal === 'goal_continuing') {
    return goalWillAutoContinue(state.goal)
      ? `⏳ ${agent} · 本轮结束（目标继续）`
      : `⏳ ${agent} · 本轮结束（目标未自动续跑）`;
  }
  if (state.terminal === 'done') {
    // goal 维度优先于「完成」：blocked/paused 不是任务做完了，complete 才是；
    // 读不到（goalKnown=false）时也不能替宿主宣布完成。
    if (state.goal?.phase === 'complete') return `✅ ${agent} · 目标已完成`;
    if (state.goal?.phase === 'blocked') return `⛔ ${agent} · 目标被阻断`;
    if (state.goal?.phase === 'paused') return `⏸ ${agent} · 目标已暂停`;
    if (state.goalKnown === false) return `✅ ${agent} · 完成（目标未确认）`;
    return `✅ ${agent} · 已完成`;
  }
  if (state.terminal === 'error') return `⚠️ ${agent} · 出错`;
  if (state.terminal === 'interrupted') return `⏹ ${agent} · 已中断`;
  if (state.terminal === 'idle_timeout') return `⏱ ${agent} · 已超时`;
  if (state.terminal === 'finalizing') return `⏳ ${agent} · 完成中`;
  // 审批等待期间 server 暂停 turn，命令工具停在 tool_running——标题必须提示
  // 正在等人工决策，而不是「调用工具」。
  if (hasPendingApproval(state)) return `✋ ${agent} · 等待审批`;
  if (state.footer === 'thinking') return `💭 ${agent} · 思考中`;
  if (state.footer === 'streaming') return `💬 ${agent} · 输出中`;
  if (state.footer === 'tool_running') return `🔧 ${agent} · 调用工具`;
  return `🔴 ${agent} · 运行中`;
}

/** 是否有未过期（仍可操作）的待审批请求。 */
function hasPendingApproval(state: RunState): boolean {
  return (state.approvals ?? []).some((a) => !a.expired);
}

/** CardKit 2.0 header template color */
function headerTemplate(state: RunState): string {
  return terminalToColor(state.terminal);
}
