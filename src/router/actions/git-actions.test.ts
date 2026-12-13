import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { createRouterFixture } from '../../../tests/lib/router-fixture.js';
import { makeTempDir } from '../../../tests/lib/temp-dir.js';
import { spawnProcessSync } from '../../platform/spawn.js';
import { samePathLoose } from '../../../tests/lib/path-compare.js';

function git(cwd: string, ...args: string[]): void {
  const result = spawnProcessSync('git', args, { cwd, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
}

function initRepo(): string {
  const dir = makeTempDir('lark-git-action-');
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.email', 'test@example.com');
  git(dir, 'config', 'user.name', 'test');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'one\n');
  git(dir, 'add', 'a.txt');
  git(dir, 'commit', '-qm', 'one');
  return dir;
}

const ctx = { userId: 'u1', chatId: 'c1', messageId: 'm1' };

describe('git.useWorktree', () => {
  let main: string;
  let linked: string;
  let fixture: ReturnType<typeof createRouterFixture>;

  beforeEach(() => {
    main = initRepo();
    linked = path.join(makeTempDir('lark-git-action-linked-'), 'wt');
    git(main, 'worktree', 'add', '-q', '-b', 'feat/linked', linked);
    fixture = createRouterFixture({ tmpDir: makeTempDir('lark-git-action-router-') });
    fixture.sessionStore.setCwd(ctx.userId, main);
  });

  it('switches cwd to a discovered worktree', async () => {
    await fixture.router.handleCardAction({ cmd: 'git.useWorktree', path: linked }, ctx);
    expect(samePathLoose(fixture.sessionStore.getCwd(ctx.userId) ?? '', linked)).toBe(true);
    expect(JSON.stringify(fixture.connector._sent)).toContain('已切换');
  });

  it('rejects a path outside the worktree inventory', async () => {
    const outside = makeTempDir('lark-git-action-outside-');
    await fixture.router.handleCardAction({ cmd: 'git.useWorktree', path: outside }, ctx);
    expect(samePathLoose(fixture.sessionStore.getCwd(ctx.userId) ?? '', main)).toBe(true);
    expect(JSON.stringify(fixture.connector._sent)).toContain('不在当前仓库清单中');
  });

  it('rejects a missing path', async () => {
    const missing = path.join(main, 'no-such-worktree');
    await fixture.router.handleCardAction({ cmd: 'git.useWorktree', path: missing }, ctx);
    expect(samePathLoose(fixture.sessionStore.getCwd(ctx.userId) ?? '', main)).toBe(true);
    expect(JSON.stringify(fixture.connector._sent)).toContain('路径无效');
  });
});
