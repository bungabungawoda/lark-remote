import { describe, expect, it } from 'vitest';
import { renderRunCard } from './run-renderer.js';
import { createInitialRunState, finishRun } from './run-state.js';
import { expectNoV1ActionContainer } from '../../tests/lib/card-view.js';
import type { GitSnapshot, GitStateView } from '../git/index.js';
import { displayWidth } from '../common/text-width.js';

function snapshot(overrides: Partial<GitSnapshot> = {}): GitSnapshot {
  return {
    cwd: '/repo',
    repoRoot: '/repo',
    gitDir: '/repo/.git',
    commonDir: '/repo/.git',
    linkedWorktree: false,
    worktreeName: 'repo',
    branch: {
      kind: 'branch',
      name: 'main',
      headShort: '0123456',
      ahead: 0,
      behind: 0,
    },
    changes: { staged: 0, unstaged: 0, untracked: 0, conflicted: 0 },
    observedAt: 1,
    ...overrides,
  };
}

function render(git: GitStateView): { card: object; json: string } {
  const state = finishRun(createInitialRunState('run-1'), 'done');
  const card = renderRunCard({ ...state, git });
  return { card, json: JSON.stringify(card) };
}

type CardElement = {
  tag?: string;
  columns?: Array<{ width?: string; elements?: unknown[] }>;
};

function columnSets(card: object): CardElement[] {
  return ((card as { body?: { elements?: CardElement[] } }).body?.elements ?? []).filter(
    (el) => el.tag === 'column_set',
  );
}

describe('run card git row', () => {
  it('renders repo@branch inside a single narrow-screen line', () => {
    const { json } = render({ snapshot: snapshot(), worktrees: [] });
    expect(json).toContain('repo@main');
    expectNoV1ActionContainer(json);
  });

  it('keeps the git line within the narrow-screen budget', () => {
    const { json } = render({
      snapshot: snapshot({
        linkedWorktree: true,
        worktreeName: 'very-long-worktree-name',
        branch: {
          kind: 'branch',
          name: 'feature/very-long-branch-name',
          headShort: '0123456',
          ahead: 2,
          behind: 1,
        },
        changes: { staged: 1, unstaged: 2, untracked: 0, conflicted: 0 },
      }),
      worktrees: [],
    });
    const match = /🌿 ([^"\\]+)/u.exec(json);
    expect(match).not.toBeNull();
    expect(displayWidth(match![1])).toBeLessThanOrEqual(48);
  });

  it('renders a new-worktree notice with a switch button', () => {
    const { card, json } = render({
      snapshot: snapshot(),
      worktrees: [],
      notice: '🧵 新 worktree: feat/x · /repo/wt',
      switchTo: { path: '/repo/wt', name: 'feat/x' },
    });
    expect(json).toContain('新 worktree');
    expect(json).toContain('git.useWorktree');
    expect(json).toContain('🧵 切换到此 worktree');
    expect(json).toContain('/repo/wt');
    expectNoV1ActionContainer(json);

    const sets = columnSets(card);
    const switchRow = sets.find((set) => JSON.stringify(set).includes('git.useWorktree'));
    expect(switchRow?.columns).toHaveLength(1);
    // 底部操作行最多两个按钮（Compact + 新会话），切换按钮不再挤进去。
    const actionRow = sets.at(-1);
    expect(actionRow?.columns?.length).toBeLessThanOrEqual(2);
    expect(JSON.stringify(actionRow)).not.toContain('git.useWorktree');
  });

  it('renders the missing-worktree warning even without a snapshot', () => {
    const { json } = render({
      snapshot: null,
      worktrees: [],
      notice: '⚠️ 当前 worktree 已不存在',
    });
    expect(json).toContain('当前 worktree 已不存在');
    expect(json).not.toContain('🌿');
  });
});
