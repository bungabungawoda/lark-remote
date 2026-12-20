import { describe, expect, it } from 'vitest';
import { renderRunCard } from './run-renderer.js';
import { createInitialRunState, finishRun } from './run-state.js';
import { collectCardTexts, expectNoV1ActionContainer } from '../../tests/lib/card-view.js';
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

function render(git: GitStateView): { card: unknown; json: string } {
  const state = finishRun(createInitialRunState('run-1'), 'done');
  const card = renderRunCard({ ...state, git });
  return { card, json: JSON.stringify(card) };
}

describe('run card git row', () => {
  it('renders repo@branch inside a single narrow-screen line', () => {
    const { json } = render({ snapshot: snapshot() });
    expect(json).toContain('repo@main');
    expectNoV1ActionContainer(json);
  });

  it('renders final line changes instead of the change count', () => {
    const { json } = render({
      snapshot: snapshot({
        changes: { staged: 1, unstaged: 1, untracked: 0, conflicted: 0 },
        lineChanges: { additions: 12, deletions: 3 },
      }),
    });
    expect(json).toContain('+12 -3');
    expect(json).not.toContain('±2');
    expectNoV1ActionContainer(json);
  });

  it('keeps the git line within the narrow-screen budget', () => {
    const { card, json } = render({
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
    const gitLine = collectCardTexts(card).find((text) => text.includes('repo@'));
    expect(gitLine).toBeDefined();
    expect(displayWidth(gitLine!)).toBeLessThanOrEqual(48);
    expect(gitLine).not.toContain('wt:');
    expect(json).not.toContain('🌿');
  });

  it('renders a branch-change notice below the git line', () => {
    const { card, json } = render({
      snapshot: snapshot(),
      notice: '分支: main → feat/x',
    });
    expect(json).toContain('分支: main → feat/x');
    expect(collectCardTexts(card).join('\n')).not.toContain('🌿');
    expectNoV1ActionContainer(json);
  });

  it('omits the git line when no snapshot is available', () => {
    const { card } = render({ snapshot: null });
    expect(collectCardTexts(card).some((text) => text.includes('repo@'))).toBe(false);
  });
});
