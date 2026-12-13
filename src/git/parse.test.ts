import { describe, expect, it } from 'vitest';
import { parseRevParse, parseStatusV2, parseWorktreeList } from './parse.js';

describe('parseStatusV2', () => {
  it('clean branch', () => {
    const parsed = parseStatusV2(
      [
        '# branch.oid 0123456789abcdef',
        '# branch.head main',
        '# branch.upstream origin/main',
        '# branch.ab +2 -3',
      ].join('\n'),
    );
    expect(parsed.branch).toMatchObject({
      kind: 'branch',
      name: 'main',
      headShort: '0123456',
      upstream: 'origin/main',
      ahead: 2,
      behind: 3,
    });
    expect(parsed.changes).toEqual({ staged: 0, unstaged: 0, untracked: 0, conflicted: 0 });
  });

  it('staged / unstaged / untracked / rename', () => {
    const parsed = parseStatusV2(
      [
        '# branch.oid 0123456789abcdef',
        '# branch.head feat/x',
        '1 M. N... 100644 100644 100644 aaaaaaa bbbbbbb a.txt',
        '1 .M N... 100644 100644 100644 aaaaaaa aaaaaaa b.txt',
        '2 R. N... 100644 100644 100644 aaaaaaa bbbbbbb R100 new name.txt\told name.txt',
        '? untracked.txt',
        '! ignored.txt',
      ].join('\n'),
    );
    expect(parsed.changes).toEqual({ staged: 2, unstaged: 1, untracked: 1, conflicted: 0 });
  });

  it('conflicted entries', () => {
    const parsed = parseStatusV2(
      [
        '# branch.oid 0123456789abcdef',
        '# branch.head main',
        'u UU N... 100644 100644 100644 100644 aaaaaaa bbbbbbb ccccccc conflict.txt',
      ].join('\n'),
    );
    expect(parsed.changes).toEqual({ staged: 0, unstaged: 0, untracked: 0, conflicted: 1 });
  });

  it('detached HEAD', () => {
    const parsed = parseStatusV2(
      ['# branch.oid fedcba9876543210', '# branch.head (detached)'].join('\n'),
    );
    expect(parsed.branch).toMatchObject({
      kind: 'detached',
      name: 'detached',
      headShort: 'fedcba9',
      ahead: 0,
      behind: 0,
    });
  });

  it('unborn branch', () => {
    const parsed = parseStatusV2(['# branch.oid (initial)', '# branch.head main'].join('\n'));
    expect(parsed.branch).toMatchObject({ kind: 'unborn', name: 'main', headShort: '' });
  });

  it('branch with slash and Chinese characters', () => {
    const parsed = parseStatusV2(
      ['# branch.oid 0123456789abcdef', '# branch.head 功能/中文分支'].join('\n'),
    );
    expect(parsed.branch.name).toBe('功能/中文分支');
  });
});

describe('parseRevParse', () => {
  it('reads three absolute paths', () => {
    expect(parseRevParse(['/repo/wt', '/repo/.git/worktrees/wt', '/repo/.git'].join('\n'))).toEqual(
      {
        repoRoot: '/repo/wt',
        gitDir: '/repo/.git/worktrees/wt',
        commonDir: '/repo/.git',
      },
    );
  });

  it('rejects incomplete output', () => {
    expect(parseRevParse('/repo/wt\n/repo/.git\n')).toBeNull();
  });
});

describe('parseWorktreeList', () => {
  it('parses main checkout and linked worktree', () => {
    const worktrees = parseWorktreeList(
      [
        'worktree /repo/main',
        'HEAD 0123456789abcdef',
        'branch refs/heads/main',
        '',
        'worktree /repo/feat-x',
        'HEAD fedcba9876543210',
        'branch refs/heads/feat/x',
        '',
        'worktree /repo/detached',
        'HEAD aaaaaaaaaaaaaaaaa',
        'detached',
        '',
      ].join('\n'),
      '/repo/feat-x',
    );
    expect(worktrees).toHaveLength(3);
    expect(worktrees[0]).toMatchObject({ branch: 'main', head: '0123456', current: false });
    expect(worktrees[1]).toMatchObject({ branch: 'feat/x', current: true });
    expect(worktrees[2]).toMatchObject({ detached: true, current: false });
  });

  it('keeps locked / prunable markers', () => {
    const worktrees = parseWorktreeList(
      [
        'worktree /repo/main',
        'HEAD 0123456789abcdef',
        'branch refs/heads/main',
        'locked reason',
        'prunable gitdir file points to non-existent location',
      ].join('\n'),
      '/repo/main',
    );
    expect(worktrees[0].locked).toBe('reason');
    expect(worktrees[0].prunable).toContain('non-existent');
  });
});
