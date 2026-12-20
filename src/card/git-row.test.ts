import { describe, expect, it } from 'vitest';
import { renderRunCard } from './run-renderer.js';
import { createInitialRunState, finishRun } from './run-state.js';
import { expectNoV1ActionContainer } from '../../tests/lib/card-view.js';
import type { GitSnapshot, GitStateView } from '../git/index.js';
import { displayWidth } from '../common/text-width.js';

function snapshot(overrides: Partial<GitSnapshot> = {}): GitSnapshot {
  return {
    worktreeRoot: '/repo',
    gitDir: '/repo/.git',
    commonDir: '/repo/.git',
    linkedWorktree: false,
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

function render(git: GitStateView): { json: string } {
  const state = finishRun(createInitialRunState('run-1'), 'done');
  const card = renderRunCard({ ...state, git });
  return { json: JSON.stringify(card) };
}

describe('run card git row', () => {
  it('renders repo@branch inside a single narrow-screen line', () => {
    const { json } = render({ snapshot: snapshot() });
    expect(json).toContain('repo@main');
    expectNoV1ActionContainer(json);
  });

  it('keeps the git line within the narrow-screen budget', () => {
    const { json } = render({
      snapshot: snapshot({
        worktreeRoot: '/repo/a-very-long-worktree-name-that-should-be-dropped',
        linkedWorktree: true,
        branch: {
          kind: 'branch',
          name: 'feature/very-long-branch-name',
          headShort: '0123456',
          ahead: 2,
          behind: 1,
        },
        changes: { staged: 1, unstaged: 2, untracked: 0, conflicted: 0 },
      }),
    });
    const match = /🌿 ([^"\\]+)/u.exec(json);
    expect(match).not.toBeNull();
    expect(displayWidth(match![1])).toBeLessThanOrEqual(48);
    expect(match![1]).not.toContain('wt:');
  });

  it('renders a branch-change notice below the git line', () => {
    const { json } = render({
      snapshot: snapshot(),
      notice: '🌿 分支: main → feat/x',
    });
    expect(json).toContain('🌿 分支: main → feat/x');
    expectNoV1ActionContainer(json);
  });

  it('omits the git line when no snapshot is available', () => {
    const { json } = render({ snapshot: null });
    expect(json).not.toContain('🌿');
  });
});
