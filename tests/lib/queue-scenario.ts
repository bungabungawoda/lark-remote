import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Bridge } from '../../src/bridge/index.js';
import { SessionStore } from '../../src/session/index.js';
import { CommandRouter } from '../../src/router/index.js';
import { AppConfigSchema, type AppConfig } from '../../src/config/index.js';
import { SessionReaderRegistry } from '../../src/session/registry.js';
import {
  createStubAgentRegistry,
  createStubConnector,
  createStubRunner,
  createStubSessionReaderRegistry,
} from './bridge-stubs.js';
import { rmRf } from './tmp-cleanup.js';
import { waitForOrThrow } from './wait-for.js';

export interface TwoTaskQueueScenario {
  /** 拦截到的 updateCard 调用（task 状态卡 PATCH）。 */
  updateCardCalls: Array<{ messageId: string; card: object }>;
  /** 初始排队卡（header orange + 标题含「排队」）。 */
  initialCards: Array<{ chatId: string; input: unknown; opts?: unknown }>;
  /** 释放 task1，让队列前进到 task2。 */
  release1: () => void;
  /** 恢复 connector.updateCard 原实现（测试收尾用）。 */
  restoreUpdateCard: () => void;
}

/**
 * 搭建「task1 挂起 + task2 排队」的双任务场景，并拦截 updateCard 调用。
 *
 * queue-message-edit / bridge-queue-card 两个测试此前复制了同一份 ~60 行
 * setup（DRY），收敛到这里；各自只保留后半段断言。
 */
export async function setupTwoTaskQueueScenario(
  bridge: Bridge,
  connector: ReturnType<typeof createStubConnector>,
  cwd: string,
  opts: {
    secondMessagePreview?: string;
    firstMessageId?: string;
    firstMessagePreview?: string;
    secondMessageId?: string;
    /** 拦截 updateCard 记录调用（需要断言 PATCH 卡的用例开；默认开）。 */
    interceptUpdateCard?: boolean;
  } = {},
): Promise<TwoTaskQueueScenario> {
  const updateCardCalls: Array<{ messageId: string; card: object }> = [];
  const originalUpdateCard = connector.updateCard;
  if (opts.interceptUpdateCard !== false) {
    connector.updateCard = async (messageId: string, card: object) => {
      updateCardCalls.push({ messageId, card });
      connector._cards.push(card);
    };
  }

  let release1: () => void = () => {};
  const hang1 = new Promise<void>((resolve) => {
    release1 = resolve;
  });

  // Task 1: starts immediately, blocks
  const firstMessageId = opts.firstMessageId ?? 'msg-1';
  bridge.enqueue(
    cwd,
    async () => {
      await hang1;
    },
    {
      taskMeta: {
        userId: 'u1',
        chatId: 'c1',
        messageId: firstMessageId,
        messagePreview: opts.firstMessagePreview ?? 'long task',
      },
    },
  );

  await waitForOrThrow(() => bridge.hasTaskBegan(firstMessageId));

  // Task 2: queued behind task 1 (taskList.length > 1 triggers queue card)
  bridge.enqueue(cwd, async () => {}, {
    taskMeta: {
      userId: 'u1',
      chatId: 'c1',
      messageId: opts.secondMessageId ?? 'msg-2',
      messagePreview: opts.secondMessagePreview ?? 'original message content',
    },
  });

  // Verify initial queue card was sent (header: orange). 头部有两态：前面还有
  // 等待中的消息时是「⏳ 消息排队中」；前面为空、只等当前执行的任务时是
  // 「⏳ 等待当前任务结束」。本场景 task2 前面只有正在跑的 task1 → 后者。
  // FIXED: Use header.title?.content instead of String(header?.title)
  const isQueueCard = (s: { input: unknown }): boolean => {
    const inp = s.input as Record<string, unknown>;
    const card = inp.card as Record<string, unknown> | undefined;
    if (!card) return false;
    const header = card.header as Record<string, unknown> | undefined;
    const titleContent = (header?.title as { content?: string } | undefined)?.content ?? '';
    return (
      header?.template === 'orange' &&
      (titleContent.includes('排队') || titleContent.includes('等待当前任务结束'))
    );
  };
  // 排队卡的发送是异步的：等到它真的落地，别用固定 sleep 赌时序。
  await waitForOrThrow(() => connector._sent.some(isQueueCard));
  const initialCards = connector._sent.filter(isQueueCard);

  return {
    updateCardCalls,
    initialCards,
    release1,
    restoreUpdateCard: () => {
      if (opts.interceptUpdateCard !== false) {
        connector.updateCard = originalUpdateCard;
      }
    },
  };
}

// ===========================================================================
// queue 测试共享接线（原先 6 个文件各持 ~54 行 header + 每 it ~20 行
// Bridge/Router 接线；queue-message-edit 已验证共享路径可行）。
// 注意：vi.mock('<相对路径>/logger/index.js') 必须留在每个测试文件内
// （vitest 按文件 hoist），这里只共享工厂体之外的纯接线。
// ===========================================================================

export interface QueueTestContext {
  tmpDir: string;
  config: AppConfig;
  sessionStore: SessionStore;
  connector: ReturnType<typeof createStubConnector>;
  bridge: Bridge;
  router: CommandRouter;
}

/** 一把梭：tmpDir + config + stub connector/runner + Bridge + Router 接线。 */
export function makeQueueTestContext(): QueueTestContext {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lark-queue-test-'));
  const config = AppConfigSchema.parse({
    feishu: { appId: 'test', appSecret: 'test' },
    claude: { model: 'opus', stopGraceMs: 5000 },
    cwd: { default: '' },
  });
  const sessionStore = new SessionStore();
  const connector = createStubConnector();
  const runner = createStubRunner();
  const bridge = new Bridge({
    agentRegistry: createStubAgentRegistry(runner),
    sessionReaderRegistry: createStubSessionReaderRegistry(),
    connector,
    sessionStore,
    config,
  });
  const router = new CommandRouter({
    sessionStore,
    bridge,
    config,
    configPath: path.join(tmpDir, 'config.yaml'),
    workspacePath: path.join(tmpDir, 'workspace.json'),
    sessionReaderRegistry: new SessionReaderRegistry(),
  });
  return { tmpDir, config, sessionStore, connector, bridge, router };
}

/** 测试收尾：清理 tmpDir（beforeEach/afterEach 配对使用）。 */
export function cleanupQueueTestContext(ctx: QueueTestContext): void {
  rmRf(ctx.tmpDir);
}
