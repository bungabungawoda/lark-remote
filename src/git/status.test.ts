import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { spawnProcessSync } from '../platform/spawn.js';
import { makeTempDir } from '../../tests/lib/temp-dir.js';
import { canonicalComparePath } from '../../tests/lib/path-compare.js';
import { GitObserver } from './status.js';

const OPTS = {
  enabled: true,
  statusTimeoutMs: 5_000,
  snapshotTtlMs: 0,
  runEndBudgetMs: 5_000,
};

function git(cwd: string, ...args: string[]): void {
  const result = spawnProcessSync('git', args, { cwd, encoding: 'utf8' });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
  }
}

function initRepo(): string {
  const dir = makeTempDir('lark-git-status-');
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.email', 'test@example.com');
  git(dir, 'config', 'user.name', 'test');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'one\n');
  git(dir, 'add', 'a.txt');
  git(dir, 'commit', '-qm', 'one');
  return dir;
}

describe('GitObserver', () => {
  it('returns not-a-repo outside git', async () => {
    const dir = makeTempDir('lark-git-nonrepo-');
    const observer = new GitObserver(OPTS);
    await expect(observer.state(dir)).resolves.toMatchObject({
      snapshot: null,
      error: 'not-a-repo',
    });
  });

  it('observes branch and changes', async () => {
    const dir = initRepo();
    fs.writeFileSync(path.join(dir, 'a.txt'), 'changed\n');
    fs.writeFileSync(path.join(dir, 'b.txt'), 'new\n');
    const observer = new GitObserver(OPTS);
    const state = await observer.state(dir);
    expect(state.snapshot).toMatchObject({
      linkedWorktree: false,
      branch: { kind: 'branch', name: 'main' },
      changes: { staged: 0, unstaged: 1, untracked: 1, conflicted: 0 },
    });
    expect(canonicalComparePath(state.snapshot!.worktreeRoot)).toBe(canonicalComparePath(dir));
    expect(canonicalComparePath(state.snapshot!.commonDir)).toBe(
      canonicalComparePath(path.join(dir, '.git')),
    );
  });

  it('identifies the current linked worktree without listing all worktrees', async () => {
    const dir = initRepo();
    const linked = path.join(makeTempDir('lark-git-linked-'), 'wt');
    git(dir, 'worktree', 'add', '-q', '-b', 'feat/linked', linked);
    const observer = new GitObserver(OPTS);
    const state = await observer.state(linked);
    expect(state.snapshot).toMatchObject({
      linkedWorktree: true,
      branch: { name: 'feat/linked' },
    });
    expect(canonicalComparePath(state.snapshot!.worktreeRoot)).toBe(canonicalComparePath(linked));
    expect(state).not.toHaveProperty('worktrees');
  });

  it('detects merge in progress', async () => {
    const dir = initRepo();
    git(dir, 'checkout', '-qb', 'other');
    fs.writeFileSync(path.join(dir, 'a.txt'), 'other\n');
    git(dir, 'commit', '-qam', 'other');
    git(dir, 'checkout', '-q', 'main');
    fs.writeFileSync(path.join(dir, 'a.txt'), 'main\n');
    git(dir, 'commit', '-qam', 'main');
    const result = spawnProcessSync('git', ['merge', 'other'], { cwd: dir, encoding: 'utf8' });
    expect(result.status).not.toBe(0);
    const observer = new GitObserver(OPTS);
    const state = await observer.state(dir);
    expect(state.snapshot?.operation).toBe('merge');
  });

  it('refreshes the branch when a run ends', async () => {
    const dir = initRepo();
    const observer = new GitObserver(OPTS);
    const tracker = observer.beginRun(dir);
    await tracker.primePromise;
    git(dir, 'checkout', '-qb', 'feat/next');
    const end = await observer.endRun(tracker);
    expect(end.snapshot?.branch.name).toBe('feat/next');
  });

  it('skips everything when disabled', async () => {
    const observer = new GitObserver({ ...OPTS, enabled: false });
    await expect(
      observer.state(path.join(makeTempDir('lark-git-disabled-'), 'repo')),
    ).resolves.toEqual({
      snapshot: null,
      error: 'unavailable',
    });
  });
});
