/** GitState → `/status` 行、Run 卡行、notice 文案。只做展示，不参与业务判断。 */
import path from 'node:path';
import {
  displayWidth,
  truncateMiddleToDisplayWidth,
  truncateToDisplayWidth,
} from '../common/text-width.js';
import type { GitRunEnd } from './status.js';
import type { GitBranchInfo, GitSnapshot, GitState, WorktreeInfo } from './parse.js';

const RUN_LINE_MAX_WIDTH = 48;
const STATUS_LINE_MAX_WIDTH = 72;

export interface GitStateView {
  snapshot: GitSnapshot | null;
  worktrees: WorktreeInfo[];
  /** Run 结束 notice（最多一行）。 */
  notice?: string;
  /** notice 是新 worktree 时的切换目标。 */
  switchTo?: { path: string; name: string };
}

export function branchLabel(branch: GitBranchInfo): string {
  if (branch.kind === 'detached') return `detached:${branch.headShort || 'HEAD'}`;
  if (branch.kind === 'unborn') return `${branch.name}(new)`;
  return branch.name;
}

function baseParts(snapshot: GitSnapshot): string[] {
  const gitBase = path.basename(snapshot.commonDir);
  const repo = gitBase === '.git' ? path.basename(path.dirname(snapshot.commonDir)) : gitBase;
  const parts = [`${repo}@${branchLabel(snapshot.branch)}`];
  if (snapshot.linkedWorktree) parts.push(`wt:${snapshot.worktreeName}`);
  const total = Object.values(snapshot.changes).reduce((sum, count) => sum + count, 0);
  if (total > 0) parts.push(`±${total}`);
  const { ahead, behind } = snapshot.branch;
  if (ahead > 0 || behind > 0) {
    parts.push(`${ahead > 0 ? `↑${ahead}` : ''}${behind > 0 ? `↓${behind}` : ''}`);
  }
  if (snapshot.operation) parts.push(snapshot.operation);
  return parts;
}

function join(parts: readonly string[]): string {
  return parts.join(' · ');
}

/**
 * 窄屏截断顺序：先丢 ahead/behind，再丢 worktree，最后中间省略仓库/分支段。
 * 分支名优先保留；`repo@branch` 用中间省略保住仓库尾部与分支尾部。
 */
function truncateParts(parts: string[], maxWidth: number): string[] {
  const next = [...parts];
  const dropIndex = (predicate: (part: string) => boolean): void => {
    const index = next.findIndex(predicate);
    if (index >= 0) next.splice(index, 1);
  };
  while (displayWidth(join(next)) > maxWidth) {
    const before = next.length;
    dropIndex((part) => part.startsWith('↑') || part.startsWith('↓'));
    if (next.length !== before) continue;
    dropIndex((part) => part.startsWith('wt:'));
    if (next.length !== before) continue;
    break;
  }
  if (displayWidth(join(next)) <= maxWidth) return next;
  const restWidth = next.slice(1).reduce((sum, part) => sum + displayWidth(part) + 3, 0);
  const headBudget = Math.max(8, maxWidth - restWidth);
  next[0] = truncateMiddleToDisplayWidth(next[0], headBudget);
  return next;
}

export function formatGitLine(snapshot: GitSnapshot, maxWidth = STATUS_LINE_MAX_WIDTH): string {
  const line = join(truncateParts(baseParts(snapshot), maxWidth));
  return displayWidth(line) <= maxWidth ? line : truncateToDisplayWidth(line, maxWidth);
}

export function formatRunCardGitLine(snapshot: GitSnapshot): string {
  return formatGitLine(snapshot, RUN_LINE_MAX_WIDTH);
}

/** `/status` 的 Git 段；非 Git / 超时也给出可读的一行。 */
export function formatStatusGitLines(state: GitState, maxWorktrees: number): string[] {
  if (!state.snapshot) {
    const label =
      state.error === 'timeout'
        ? '读取超时'
        : state.error === 'unavailable'
          ? '不可用'
          : '非 git 目录';
    return [`- git: ${label}`];
  }
  const lines = [`- git: 🌿 ${formatGitLine(state.snapshot)}`];
  if (state.snapshot.linkedWorktree) {
    lines.push(`- worktree: \`${state.snapshot.repoRoot}\` (linked)`);
  }
  if (state.worktrees.length > 1) {
    const shown = state.worktrees.slice(0, maxWorktrees);
    const text = shown.map((worktree) => `${worktreeName(worktree)} (${worktree.path})`).join(', ');
    const more = state.worktrees.length - shown.length;
    lines.push(`- worktrees: ${text}${more > 0 ? ` +${more} more` : ''}`);
  }
  return lines;
}

function worktreeName(worktree: WorktreeInfo): string {
  if (worktree.branch) return worktree.branch;
  if (worktree.detached) return `detached:${worktree.head ?? 'HEAD'}`;
  return path.basename(worktree.path);
}

/** 把 Run 结束观测转成卡片展示模型；notice 只保留一条。 */
export function toGitStateView(end: GitRunEnd, startSnapshot?: GitSnapshot): GitStateView {
  const snapshot = end.state.snapshot ?? startSnapshot ?? null;
  if (end.currentWorktreeMissing) {
    return {
      snapshot,
      worktrees: end.state.worktrees,
      notice: '⚠️ 当前 worktree 已不存在',
    };
  }
  const firstNew = end.newWorktrees[0];
  if (firstNew) {
    const more = end.newWorktrees.length - 1;
    return {
      snapshot,
      worktrees: end.state.worktrees,
      notice:
        `🧵 新 worktree: ${worktreeName(firstNew)} · ${firstNew.path}` +
        (more > 0 ? ` +${more} more` : ''),
      switchTo: { path: firstNew.path, name: worktreeName(firstNew) },
    };
  }
  if (startSnapshot && snapshot) {
    const from = branchLabel(startSnapshot.branch);
    const to = branchLabel(snapshot.branch);
    if (from !== to) {
      return {
        snapshot,
        worktrees: end.state.worktrees,
        notice: `🌿 分支: ${from} → ${to}`,
      };
    }
  }
  return { snapshot, worktrees: end.state.worktrees };
}
