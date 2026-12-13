import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createRouterFixture } from '../../tests/lib/router-fixture.js';
import { createStubRunner } from '../../tests/lib/bridge-stubs.js';
import { makeTempDir } from '../../tests/lib/temp-dir.js';
import { spawnProcessSync } from '../platform/spawn.js';
import { containsPathLoose, samePathLoose } from '../../tests/lib/path-compare.js';
import type { AgentEvent, Runner, SpawnOptions } from '../runner/index.js';

function git(cwd: string, ...args: string[]): void {
  const result = spawnProcessSync('git', args, { cwd, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
}

function initRepo(): string {
  const dir = makeTempDir('lark-git-bridge-');
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.email', 'test@example.com');
  git(dir, 'config', 'user.name', 'test');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'one\n');
  git(dir, 'add', 'a.txt');
  git(dir, 'commit', '-qm', 'one');
  return dir;
}

const ctx = { userId: 'u1', chatId: 'c1', messageId: 'm1' };

function events(cwd: string): AgentEvent[] {
  return [
    { type: 'system', subtype: 'init', session_id: 's1', cwd, model: 'test' } as AgentEvent,
    {
      type: 'assistant',
      message: { content: [{ type: 'text', text: 'done' }] },
    } as AgentEvent,
    { type: 'result', subtype: 'success', session_id: 's1' } as AgentEvent,
  ];
}

describe('bridge git awareness', () => {
  it('shows the git line and discovers a worktree created during the run', async () => {
    const main = initRepo();
    const created = path.join(makeTempDir('lark-git-bridge-wt-'), 'wt');
    const base = createStubRunner({ mode: 'streaming', events: events(main) });
    const runner: Runner = {
      ...base,
      run: async function* (_message: string, _opts: SpawnOptions) {
        // 给 Run 开始的 Inventory 基线留出时间，确保新 worktree 不在基线里。
        await new Promise((resolve) => setTimeout(resolve, 120));
        git(main, 'worktree', 'add', '-q', '-b', 'feat/new', created);
        yield* base.run(_message, _opts);
      },
    };
    const { router, connector, sessionStore, bridge } = createRouterFixture({
      tmpDir: makeTempDir('lark-git-bridge-router-'),
      runner,
    });
    sessionStore.setCwd(ctx.userId, main);

    // 先完成一次观测，让 Run 开始的基线确定命中缓存；否则 Windows 上
    // Inventory 可能在 worktree 创建之后才完成，新增项被吞进基线。
    await bridge.git.state(main);
    await router.handle('hello', ctx);

    const card = JSON.stringify(connector._cards.at(-1));
    expect(card).toContain('🌿');
    expect(card).toContain('新 worktree');
    expect(card).toContain('git.useWorktree');
    expect(containsPathLoose(card, created)).toBe(true);
    expect(samePathLoose(sessionStore.getCwd(ctx.userId) ?? '', main)).toBe(true);
  });
});
