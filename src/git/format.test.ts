import { describe, expect, it } from 'vitest';
import {
  formatGitLine,
  formatRunCardGitLine,
  formatStatusGitLines,
  toGitStateView,
} from './format.js';
import type { GitSnapshot, GitState, WorktreeInfo } from './parse.js';
import { displayWidth } from '../common/text-width.js';

function snapshot(overrides: Partial<GitSnapshot> = {}): GitSnapshot {
  return {
    cwd: '/repo/feat-x',
    repoRoot: '/repo/feat-x',
    gitDir: '/repo/.git/worktrees/feat-x',
    commonDir: '/repo/.git',
    linkedWorktree: true,
    worktreeName: 'feat-x',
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

function worktree(overrides: Partial<WorktreeInfo> = {}): WorktreeInfo {
  return {
    path: '/repo/feat-x',
    branch: 'feat/x',
    detached: false,
    bare: false,
    current: true,
    ...overrides,
  };
}

describe('formatGitLine', () => {
  it('shows repo, branch, worktree, changes, ahead/behind', () => {
    expect(formatGitLine(snapshot())).toBe('repo@feat/x · wt:feat-x · ±3 · ↑2↓1');
  });

  it('omits wt segment for the main checkout', () => {
    expect(formatGitLine(snapshot({ linkedWorktree: false }))).toBe('repo@feat/x · ±3 · ↑2↓1');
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
        worktreeName: 'a-very-long-worktree-name-that-should-be-dropped',
        branch: { ...snapshot().branch, name: 'feature/very-long-branch-name' },
      }),
    );
    expect(displayWidth(line)).toBeLessThanOrEqual(48);
    expect(line).not.toContain('wt:');
  });
});

describe('formatStatusGitLines', () => {
  it('shows non-git and timeout states', () => {
    expect(formatStatusGitLines({ snapshot: null, worktrees: [], error: 'not-a-repo' }, 5)).toEqual(
      ['- git: 非 git 目录'],
    );
    expect(formatStatusGitLines({ snapshot: null, worktrees: [], error: 'timeout' }, 5)).toEqual([
      '- git: 读取超时',
    ]);
  });

  it('caps the worktree list and appends the remaining count', () => {
    const worktrees = Array.from({ length: 7 }, (_, i) =>
      worktree({ path: `/repo/wt-${i}`, branch: `feat/${i}`, current: i === 0 }),
    );
    const state: GitState = { snapshot: snapshot(), worktrees };
    const lines = formatStatusGitLines(state, 5);
    expect(lines.some((line) => line.includes('另有 2 个'))).toBe(true);
    expect(lines.some((line) => line.includes('feat/4'))).toBe(true);
    expect(lines.some((line) => line.includes('feat/5'))).toBe(false);
  });
});

describe('toGitStateView', () => {
  it('reports a new worktree with a switch target', () => {
    const start = snapshot();
    const newWorktree = worktree({ path: '/repo/wt-new', branch: 'feat/new' });
    const view = toGitStateView(
      {
        state: { snapshot: start, worktrees: [worktree(), newWorktree] },
        newWorktrees: [newWorktree],
        currentWorktreeMissing: false,
      },
      start,
    );
    expect(view.notice).toContain('新 worktree: feat/new');
    expect(view.switchTo).toEqual({ path: '/repo/wt-new', name: 'feat/new' });
  });

  it('reports a branch change', () => {
    const start = snapshot();
    const end = snapshot({
      branch: { ...start.branch, name: 'feat/y' },
    });
    const view = toGitStateView(
      {
        state: { snapshot: end, worktrees: [] },
        newWorktrees: [],
        currentWorktreeMissing: false,
      },
      start,
    );
    expect(view.notice).toBe('🌿 分支: feat/x → feat/y');
  });

  it('reports a missing current worktree without auto-switching', () => {
    const start = snapshot();
    const view = toGitStateView(
      {
        state: { snapshot: null, worktrees: [], error: 'not-a-repo' },
        newWorktrees: [],
        currentWorktreeMissing: true,
      },
      start,
    );
    expect(view.notice).toContain('当前 worktree 已不存在');
    expect(view.switchTo).toBeUndefined();
  });
});
