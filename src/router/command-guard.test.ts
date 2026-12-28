/**
 * 命令识别守卫（router 层）。
 *
 * 安全边界已上移到 connector 的 `decodeInboundMessage()`（见 `src/inbound/decode.test.ts`）：
 * SDK 渲染占位符不再进入文本事件，router 收到的就是用户文本 / 装配器协议块。
 * 这里守住 router 自身的两条判据：
 * 1. `allowCommandPrefix` 控制 `/`、`!` 是否当命令；
 * 2. `![...](...)` 是 markdown 图片/链接语法，不是 `!` shell 命令。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CommandRouter } from './index.js';
import { SessionStore } from '../session/index.js';
import { AppConfigSchema } from '../config/index.js';
import { createMockBridge, createStubSessionReaderRegistry } from '../../tests/lib/bridge-stubs.js';
import { createRouterFixture } from '../../tests/lib/router-fixture.js';

interface Fixture {
  router: CommandRouter;
  bridge: ReturnType<typeof createMockBridge>;
  tmpDir: string;
}

let fixture: Fixture;

function makeFixture(): Fixture {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lark-command-guard-'));
  const config = AppConfigSchema.parse({ feishu: { appId: 'app-id', appSecret: 'app-secret' } });
  const sessionStore = new SessionStore(path.join(tmpDir, 'last-session.json'));
  const bridge = createMockBridge({
    executeBash: vi.fn().mockResolvedValue(undefined),
  } as never);
  const router = createRouterFixture({
    tmpDir,
    config,
    bridge,
    sessionStore,
    sessionReaderRegistry: createStubSessionReaderRegistry(),
    routerOpts: { exitHandler: () => {} },
  }).router;
  return { router, bridge, tmpDir };
}

beforeEach(() => {
  fixture = makeFixture();
});

afterEach(() => {
  fs.rmSync(fixture.tmpDir, { recursive: true, force: true });
});

const ctx = { userId: 'u1', chatId: 'c1', messageId: 'm1' };

describe('router.handle 命令守卫', () => {
  it('markdown 图片语法 ![image](…) 不触发 executeBash，原样转发', async () => {
    await fixture.router.handle('![image](img_v3_x)', ctx, { allowCommandPrefix: true });

    expect(fixture.bridge.executeBash).not.toHaveBeenCalled();
    expect(fixture.bridge.forwardToClaude).toHaveBeenCalledWith(
      '![image](img_v3_x)',
      ctx,
      expect.anything(),
    );
  });

  it('![image](…) 开头的多行文本同样不当 bash 命令', async () => {
    await fixture.router.handle('![image](img_v3_x)\n!ls', ctx, { allowCommandPrefix: true });
    expect(fixture.bridge.executeBash).not.toHaveBeenCalled();
    expect(fixture.bridge.forwardToClaude).toHaveBeenCalledWith(
      '![image](img_v3_x)\n!ls',
      ctx,
      expect.anything(),
    );
  });

  it('用户原文原样转发：HTML 标签 / 占位符同形字面量不被剥', async () => {
    const raw = '看 <button>提交</button>\n<file key="k"/>\n[unsupported message]';
    await fixture.router.handle(raw, ctx, { allowCommandPrefix: true });
    expect(fixture.bridge.forwardToClaude).toHaveBeenCalledWith(raw, ctx, expect.anything());
  });

  it('!ls（allowCommandPrefix: true）仍走 executeBash', async () => {
    await fixture.router.handle('!ls', ctx, { allowCommandPrefix: true });
    expect(fixture.bridge.executeBash).toHaveBeenCalledWith('ls', ctx);
  });

  it('/help（allowCommandPrefix: true）仍走命令分发', async () => {
    await fixture.router.handle('/help', ctx, { allowCommandPrefix: true });
    expect(fixture.bridge.forwardToClaude).not.toHaveBeenCalled();
    expect(fixture.bridge.sendResult).toHaveBeenCalled();
  });

  it('!ls（allowCommandPrefix: false）不进 shell，按文本交给 agent', async () => {
    await fixture.router.handle('!ls', ctx, { allowCommandPrefix: false });
    expect(fixture.bridge.executeBash).not.toHaveBeenCalled();
    expect(fixture.bridge.forwardToClaude).toHaveBeenCalledWith('!ls', ctx, expect.anything());
  });

  it('/help（allowCommandPrefix: false）不进命令分发', async () => {
    await fixture.router.handle('/help', ctx, { allowCommandPrefix: false });
    expect(fixture.bridge.sendResult).not.toHaveBeenCalled();
    expect(fixture.bridge.forwardToClaude).toHaveBeenCalledWith('/help', ctx, expect.anything());
  });

  it('装配器生成的 <attachments> 协议块原样转发（附件路径不能丢）', async () => {
    const imagePath = path.join(os.tmpdir(), 'a', 'x.png');
    const prompt = `看这张图\n\n<attachments>\n  <file path="${imagePath}" kind="image"/>\n</attachments>`;
    await fixture.router.handle(prompt, ctx, { allowCommandPrefix: false });
    expect(fixture.bridge.forwardToClaude).toHaveBeenCalledWith(prompt, ctx, expect.anything());
  });

  it('默认（未声明 allowCommandPrefix）保持既有内部调用语义：命令仍生效', async () => {
    await fixture.router.handle('/help', ctx);
    expect(fixture.bridge.sendResult).toHaveBeenCalled();
  });
});
