import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createRouterFixture } from '../../tests/lib/router-fixture.js';
import { createStubRunner } from '../../tests/lib/bridge-stubs.js';
import { makeTempDir } from '../../tests/lib/temp-dir.js';
import { spawnProcessSync } from '../platform/spawn.js';
import { samePathLoose } from '../../tests/lib/path-compare.js';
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
  it('shows the git line and reports a branch change at run end', async () => {
    const main = initRepo();
    const base = createStubRunner({ mode: 'streaming', events: events(main) });
    const runner: Runner = {
      ...base,
      run: async function* (_message: string, _opts: SpawnOptions) {
        // 缓存命中后起跑快照立即可用；留一点时间保证它在分支变化前完成。
        await new Promise((resolve) => setTimeout(resolve, 120));
        git(main, 'checkout', '-qb', 'feat/next');
        yield* base.run(_message, _opts);
      },
    };
    const { router, connector, sessionStore, bridge } = createRouterFixture({
      tmpDir: makeTempDir('lark-git-bridge-router-'),
      runner,
    });
    sessionStore.setCwd(ctx.userId, main);

    // 预热缓存，保证 Run 开始的起始 Snapshot 是 main。
    await bridge.git.state(main);
    await router.handle('hello', ctx);

    const card = JSON.stringify(connector._cards.at(-1));
    expect(card).not.toContain('🌿');
    expect(card).toContain('feat/next');
    expect(card).toContain('分支: main → feat/next');
    expect(samePathLoose(sessionStore.getCwd(ctx.userId) ?? '', main)).toBe(true);
  });
});
