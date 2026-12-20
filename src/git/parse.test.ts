import { describe, expect, it } from 'vitest';
import { parseNumstat, parseRevParse, parseStatusV2 } from './parse.js';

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
  it('reads worktreeRoot, gitDir and commonDir', () => {
    expect(parseRevParse('/repo\n/repo/.git\n/repo/.git\n')).toEqual({
      worktreeRoot: '/repo',
      gitDir: '/repo/.git',
      commonDir: '/repo/.git',
    });
    expect(parseRevParse('/repo/feat-x\n/repo/.git/worktrees/feat-x\n/repo/.git\n')).toEqual({
      worktreeRoot: '/repo/feat-x',
      gitDir: '/repo/.git/worktrees/feat-x',
      commonDir: '/repo/.git',
    });
  });

  it('rejects incomplete output', () => {
    expect(parseRevParse('/repo\n/repo/.git\n')).toBeNull();
  });
});

describe('parseNumstat', () => {
  it('sums final additions and deletions across regular and rename records', () => {
    expect(parseNumstat('2\t1\ta.txt\0' + '3\t0\t\0old.txt\0new.txt\0')).toEqual({
      additions: 5,
      deletions: 1,
    });
  });

  it('treats empty output as zero line changes', () => {
    expect(parseNumstat('')).toEqual({ additions: 0, deletions: 0 });
  });

  it('rejects binary and malformed records', () => {
    expect(parseNumstat('-\t-\timage.png\0')).toBeNull();
    expect(parseNumstat('1\tx\tfile.txt\0')).toBeNull();
    expect(parseNumstat('1\t0\t\0only-old-name.txt\0')).toBeNull();
  });
});
