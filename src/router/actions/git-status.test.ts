import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createRouterFixture } from '../../../tests/lib/router-fixture.js';
import { makeTempDir } from '../../../tests/lib/temp-dir.js';
import { spawnProcessSync } from '../../platform/spawn.js';

function git(cwd: string, ...args: string[]): void {
  const result = spawnProcessSync('git', args, { cwd, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
}

function initRepo(): string {
  const dir = makeTempDir('lark-git-cmd-status-');
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.email', 'test@example.com');
  git(dir, 'config', 'user.name', 'test');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'one\n');
  git(dir, 'add', 'a.txt');
  git(dir, 'commit', '-qm', 'one');
  return dir;
}

const ctx = { userId: 'u1', chatId: 'c1', messageId: 'm1' };

describe('cmdStatus git line', () => {
  it('shows repository and branch for a git workspace', async () => {
    const repo = initRepo();
    const { router, sessionStore } = createRouterFixture({
      tmpDir: makeTempDir('lark-git-cmd-status-router-'),
    });
    sessionStore.setCwd(ctx.userId, repo);
    const result = await router.cmdStatus(ctx);
    expect(result.markdown).toMatch(/- git: [^\n]+@main/);
    expect(result.markdown).not.toContain('🌿');
  });

  it('shows final line changes for a dirty workspace', async () => {
    const repo = initRepo();
    fs.writeFileSync(path.join(repo, 'a.txt'), 'two\n');
    const { router, sessionStore } = createRouterFixture({
      tmpDir: makeTempDir('lark-git-cmd-status-lines-router-'),
    });
    sessionStore.setCwd(ctx.userId, repo);
    const result = await router.cmdStatus(ctx);
    expect(result.markdown).toMatch(/- git: [^\n]+@main · \+1 -1/);
  });

  it('reports a non-git directory', async () => {
    const dir = makeTempDir('lark-git-cmd-status-nonrepo-');
    const { router, sessionStore } = createRouterFixture({
      tmpDir: makeTempDir('lark-git-cmd-status-router2-'),
    });
    sessionStore.setCwd(ctx.userId, dir);
    const result = await router.cmdStatus(ctx);
    expect(result.markdown).toContain('- git: 非 git 目录');
  });
});
