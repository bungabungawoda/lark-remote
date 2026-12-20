import { describe, expect, it } from 'vitest';
import {
  formatGitLine,
  formatRunCardGitLine,
  formatStatusGitLines,
  toGitStateView,
} from './format.js';
import type { GitSnapshot } from './parse.js';
import { displayWidth } from '../common/text-width.js';

function snapshot(overrides: Partial<GitSnapshot> = {}): GitSnapshot {
  return {
    worktreeRoot: '/repo',
    gitDir: '/repo/.git',
    commonDir: '/repo/.git',
    linkedWorktree: false,
    branch: {
      kind: 'branch',
      name: 'feat/x',
      headShort: '0123456',
      upstream: 'origin/feat/x',
      ahead: 2,
      behind: 1,
    },
    changes: { staged: 1, unstaged: 2, untracked: 0, conflicted: 0 },
    observedAt: 1,
    ...overrides,
  };
}

describe('formatGitLine', () => {
  it('shows repo, branch, changes, ahead/behind', () => {
    expect(formatGitLine(snapshot())).toBe('repo@feat/x · ±3 · ↑2↓1');
  });

  it('replaces the change count with final line changes', () => {
    expect(formatGitLine(snapshot({ lineChanges: { additions: 12, deletions: 3 } }))).toBe(
      'repo@feat/x · +12 -3 · ↑2↓1',
    );
  });

  it('falls back to the change count when line changes are zero', () => {
    expect(formatGitLine(snapshot({ lineChanges: { additions: 0, deletions: 0 } }))).toBe(
      'repo@feat/x · ±3 · ↑2↓1',
    );
  });

  it('shows only the current linked worktree segment', () => {
    expect(formatGitLine(snapshot({ worktreeRoot: '/repo/feat-x', linkedWorktree: true }))).toBe(
      'repo@feat/x · wt:feat-x · ±3 · ↑2↓1',
    );
  });

  it('shows detached HEAD and unborn branch', () => {
    expect(
      formatGitLine(
        snapshot({
          branch: { kind: 'detached', name: 'detached', headShort: 'abc1234', ahead: 0, behind: 0 },
        }),
      ),
    ).toContain('repo@detached:abc1234');
    expect(
      formatGitLine(
        snapshot({
          branch: { kind: 'unborn', name: 'main', headShort: '', ahead: 0, behind: 0 },
        }),
      ),
    ).toContain('repo@main(new)');
  });

  it('shows in-progress operation', () => {
    expect(formatGitLine(snapshot({ operation: 'rebase' }))).toContain('· rebase');
  });

  it('keeps the run-card line within the narrow-screen budget', () => {
    const line = formatRunCardGitLine(
      snapshot({
        worktreeRoot: '/repo/a-very-long-worktree-name-that-should-be-dropped',
        linkedWorktree: true,
        branch: { ...snapshot().branch, name: 'feature/very-long-branch-name' },
      }),
    );
    expect(displayWidth(line)).toBeLessThanOrEqual(48);
    expect(line).not.toContain('wt:');
  });

  it('keeps line changes within the narrow-screen budget', () => {
    const line = formatRunCardGitLine(
      snapshot({
        worktreeRoot: '/repo/a-very-long-worktree-name-that-should-be-dropped',
        linkedWorktree: true,
        branch: { ...snapshot().branch, name: 'feature/very-long-branch-name' },
        lineChanges: { additions: 123456, deletions: 654321 },
      }),
    );
    expect(displayWidth(line)).toBeLessThanOrEqual(48);
    expect(line).toContain('+123456 -654321');
  });
});

describe('formatStatusGitLines', () => {
  it('shows non-git and timeout states', () => {
    expect(formatStatusGitLines({ snapshot: null, error: 'not-a-repo' })).toEqual([
      '- git: 非 git 目录',
    ]);
    expect(formatStatusGitLines({ snapshot: null, error: 'timeout' })).toEqual(['- git: 读取超时']);
  });

  it('shows the git line for a repository', () => {
    expect(formatStatusGitLines({ snapshot: snapshot() })).toEqual([
      '- git: repo@feat/x · ±3 · ↑2↓1',
    ]);
    expect(
      formatStatusGitLines({
        snapshot: snapshot({ lineChanges: { additions: 12, deletions: 3 } }),
      }),
    ).toEqual(['- git: repo@feat/x · +12 -3 · ↑2↓1']);
  });

  it('prints the current linked worktree', () => {
    expect(
      formatStatusGitLines({
        snapshot: snapshot({ worktreeRoot: '/repo/feat-x', linkedWorktree: true }),
      }),
    ).toEqual(['- git: repo@feat/x · wt:feat-x · ±3 · ↑2↓1', '- worktree: `/repo/feat-x`（关联）']);
  });
});

describe('toGitStateView', () => {
  it('reports a branch change', () => {
    const start = snapshot();
    const end = snapshot({
      branch: { ...start.branch, name: 'feat/y' },
    });
    const view = toGitStateView({ snapshot: end }, start);
    expect(view.snapshot).toBe(end);
    expect(view.notice).toBe('分支: feat/x → feat/y');
  });

  it('keeps the start snapshot when the run-end refresh fails', () => {
    const start = snapshot();
    const view = toGitStateView({ snapshot: null, error: 'timeout' }, start);
    expect(view).toEqual({ snapshot: start });
  });

  it('omits the notice when the branch did not change', () => {
    const start = snapshot();
    const view = toGitStateView({ snapshot: snapshot() }, start);
    expect(view.notice).toBeUndefined();
  });
});
