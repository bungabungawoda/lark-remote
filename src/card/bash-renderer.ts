import type { RunCardRenderOptions } from './run-renderer.js';
import { terminalToColor, terminalToLabel, stopButton } from './card-shared.js';
import { markdownDiv } from './collapsible.js';
import { CARD_BUDGET_BYTES } from './text-truncate.js';
import { truncateUtf8, truncate } from '../common/truncate.js';
import { formatElapsed } from './time.js';

/** 飞书卡片大小限制（安全阈值，与 run-renderer 一致）。 */

/** 单个输出字段的默认最大字节数（保守值，用于正常路径）。 */
const OUTPUT_MAX_BYTES = 12_000;

/** Degraded 路径：output/stderr 各自更保守的上限。 */
const DEGRADED_OUTPUT_BYTES = 4_000;

/** Truncate long commands for display. */
function truncateCommand(cmd: string, maxLen = 40): string {
  return truncate(cmd, maxLen);
}

export interface BashRenderOptions extends RunCardRenderOptions {}

/** Minimal card state for bash command output. */
export interface BashState {
  runId: string;
  terminal: 'running' | 'done' | 'error' | 'interrupted';
  output: string;
  stderr: string;
  exitCode: number | null;
  command: string;
  /** 计时起点（epoch ms）：卡片建立时写入。 */
  startedAt?: number;
  /** 终态时刻（epoch ms）：终态后耗时定格，不再随渲染时刻增长。 */
  finishedAt?: number;
}

/** Build the status row element：**一行、一个 div、只放短状态与计时**。 */
function buildStatusRow(state: BashState): object {
  const parts = [bashStatusTagLabel(state.terminal, state.exitCode)];
  const elapsed = formatElapsed(state.startedAt, state.finishedAt);
  if (elapsed) parts.push(`⏱ ${elapsed}`);
  return markdownDiv(parts.join(' · '), 'notation');
}

/** 命令单独一行：长路径/长参数放进状态行会在窄屏把整行撑断。 */
function buildCommandRow(state: BashState): object {
  return markdownDiv(`$ ${truncateCommand(state.command, 40)}`);
}

/** Build the exit code footer elements (terminal states only). */
function buildExitFooter(state: BashState): object[] {
  if (state.terminal === 'running') return [];
  const statusText =
    state.exitCode !== null
      ? `退出码: ${state.exitCode}`
      : state.terminal === 'interrupted'
        ? '已手动终止'
        : '已完成';
  return [{ tag: 'hr' }, markdownDiv(statusText)];
}

/** Assemble the card JSON from elements. */
function assembleCard(state: BashState, elements: object[]): object {
  return {
    schema: '2.0',
    config: { wide_screen_mode: true, update_multi: true },
    header: {
      template: bashHeaderTemplate(state.terminal),
      title: { content: bashHeaderTitle(state.terminal), tag: 'plain_text' },
    },
    body: { elements },
  };
}

/**
 * Build output/stderr elements shared by normal & degraded paths (单源）：
 * 除截断预算（OUTPUT_MAX_BYTES / DEGRADED_OUTPUT_BYTES）外逐行同构。
 */
function buildOutputElements(state: BashState, maxBytes: number): object[] {
  const { terminal, runId, output, stderr } = state;
  const elements: object[] = [buildStatusRow(state), buildCommandRow(state)];

  const truncatedOutput = output
    ? truncateUtf8(output, maxBytes, true, '…（输出已截断，共 ' + output.length + ' 字符）')
    : '';
  const truncatedStderr = stderr
    ? truncateUtf8(stderr, maxBytes, true, '…（诊断输出已截断，共 ' + stderr.length + ' 字符）')
    : '';

  if (truncatedOutput) elements.push(markdownDiv(`\`\`\`\n${truncatedOutput}\n\`\`\``));
  if (truncatedStderr)
    elements.push(markdownDiv(`📋 诊断输出:\n\`\`\`\n${truncatedStderr}\n\`\`\``));

  if (terminal === 'running') {
    elements.push({ tag: 'div', text: { content: '‎', tag: 'lark_md' } }, stopButton(runId));
  }

  elements.push(...buildExitFooter(state));
  return elements;
}

/** Build elements for the normal path: full output/stderr (each ≤ OUTPUT_MAX_BYTES). */
function buildNormalElements(state: BashState): object[] {
  return buildOutputElements(state, OUTPUT_MAX_BYTES);
}

/** Build elements for the degraded path: output/stderr truncated to a smaller budget. */
function buildDegradedElements(state: BashState): object[] {
  return buildOutputElements(state, DEGRADED_OUTPUT_BYTES);
}

/**
 * Build elements for the extreme fallback: no output/stderr body, only status row (command) + exit footer +
 * "output too l…
 */
function buildExtremeFallbackElements(state: BashState): object[] {
  const { terminal, runId } = state;
  const elements: object[] = [buildStatusRow(state), buildCommandRow(state)];

  elements.push(markdownDiv('_⚠️ 输出过大已省略_'));

  if (terminal === 'running') {
    elements.push({ tag: 'div', text: { content: '‎', tag: 'lark_md' } }, stopButton(runId));
  }

  elements.push(...buildExitFooter(state));
  return elements;
}

/** Render a bash command output card (CardKit 2.0). */
export function renderBashCard(state: BashState, _options: BashRenderOptions = {}): object {
  // Normal path
  const card = assembleCard(state, buildNormalElements(state));
  if (Buffer.byteLength(JSON.stringify(card), 'utf8') <= CARD_BUDGET_BYTES) return card;

  // Degraded: shrink output/stderr budgets
  const degradedCard = assembleCard(state, buildDegradedElements(state));
  if (Buffer.byteLength(JSON.stringify(degradedCard), 'utf8') <= CARD_BUDGET_BYTES) {
    return degradedCard;
  }

  // Extreme fallback: drop output/stderr, keep command + exitCode + hint
  return assembleCard(state, buildExtremeFallbackElements(state));
}

/** Bash status tag label */
function bashStatusTagLabel(terminal: BashState['terminal'], exitCode: number | null): string {
  if (terminal === 'running' || terminal === 'interrupted') return terminalToLabel(terminal);
  if (exitCode === 0) return '成功';
  if (exitCode !== null) return '失败';
  return '出错';
}

/** CardKit 2.0 header title */
function bashHeaderTitle(terminal: BashState['terminal']): string {
  if (terminal === 'running') return '💻 执行命令...';
  if (terminal === 'error') return '❌ 命令执行失败';
  if (terminal === 'interrupted') return '⏹ 已终止';
  return '✅ 命令执行完成';
}

/** CardKit 2.0 header template */
function bashHeaderTemplate(terminal: BashState['terminal']): string {
  return terminalToColor(terminal);
}
