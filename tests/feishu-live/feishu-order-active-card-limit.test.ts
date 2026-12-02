/**
 * 飞书 API 集成测试 - /order /active 卡片元素上限（ErrCode 11310）
 *
 * 背景：卡片顶层元素超过飞书上限（ErrCode 11310）时整卡发送失败。本文件用
 * 真实构建器生成分页卡，锁定「最坏一页仍可发送」这一结论，防止行结构膨胀回归。
 * 元素数直接读构建器产物，不再手抄一份结构副本。
 *
 * 验收标准：
 * 1. /order 21 条第 1、2 页 → 发送成功
 * 2. /active 最坏情况（15 agent + 20 bash，第 1 页混合 20 行）→ 发送成功
 * 3. /active 中间页（40 agent + 40 bash，offset=20）→ 发送成功
 *
 * 运行方式（真实飞书 API，默认不跑）：
 *   FEISHU_LIVE_TEST=1 bun run test:live
 *
 * 注意：使用 ~/.lark-remote-test 下的配置，避免干扰正常使用。
 */

import { it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { FeishuConnector } from '../../src/connector/index.js';
import { loadConfig } from '../../src/config/index.js';
import { buildOrderCommand } from '../../src/router/commands/order.js';
import { buildActiveCardFromMemory } from '../../src/router/actions/command-actions.js';
import {
  TEST_CONFIG_DIR,
  configPath,
  logCardMetrics,
  skipIfNoConfig,
  describeLive,
} from './live-helpers.js';

let connector: FeishuConnector;
let testChatId: string;

/** 走真实 /order 构建器，元素数与线上结构同源（ORDER_PAGE_SIZE=8）。 */
function buildOrderCard(n: number, offset: number) {
  const orders = Array.from({ length: n }, (_, i) => ({
    id: `id-${i}`,
    text: `order-${i}`,
    createdAt: '2026-01-01T00:00:00.000Z',
  }));
  const result = buildOrderCommand(['list'], { userId: 'u', chatId: 'c', messageId: 'm' }, offset, {
    reload: () => {},
    list: () => orders,
    save: () => {},
    updateText: () => {},
    setAlias: () => {},
    resolveTarget: (target) => orders.find((o) => o.id === target),
  });
  if (!result.card) throw new Error('/order list 未返回卡片');
  return result.card;
}

/** 走真实 /active 构建器，元素数与线上结构同源（ACTIVE_PAGE_SIZE=20）。 */
function buildActiveCard(agentRuns: number, bashRuns: number, offset: number) {
  const result = buildActiveCardFromMemory(
    Array.from({ length: agentRuns }, (_, i) => ({
      runId: `run-${i}`,
      sessionId: `sess-${i}`,
      cwd: `/home/user/project-${i}`,
      userId: 'u',
      chatId: 'c',
      terminal: 'running',
    })),
    Array.from({ length: bashRuns }, (_, i) => ({
      runId: `bash-${i}`,
      cwd: `/home/user/project-${i}`,
      userId: 'u',
      chatId: 'c',
      terminal: 'running',
      command: `echo ${i}`,
    })),
    offset,
  );
  if (!result.card) throw new Error('/active 未返回卡片');
  return result.card;
}

describeLive('飞书 API 集成测试 - /order /active 卡片元素上限（11310）', () => {
  beforeEach(async () => {
    if (skipIfNoConfig()) return;
    const config = loadConfig(configPath);
    connector = new FeishuConnector(config);
    await connector.connect();

    const startupContactPath = path.join(TEST_CONFIG_DIR, 'startup-contact.json');
    if (fs.existsSync(startupContactPath)) {
      const contact = JSON.parse(fs.readFileSync(startupContactPath, 'utf-8'));
      testChatId = contact.chatId;
    } else {
      console.log('⚠️ 跳过：没有有效的 chatId');
    }
  });

  afterEach(async () => {
    if (connector) await connector.disconnect();
  });

  it('/order 21 条第 1、2 页均应发送成功', async () => {
    if (skipIfNoConfig() || !connector || !testChatId) {
      console.log('⚠️ 跳过：connector 或 chatId 不可用');
      return;
    }
    const page1 = buildOrderCard(21, 0);
    // 8 行 + 分页栏 = 26 个 body 元素
    expect((page1.body.elements as object[]).length).toBe(26);
    const id1 = await connector.sendWithRetry(testChatId, { card: page1 });
    expect(typeof id1).toBe('string');
    expect(id1.length).toBeGreaterThan(0);

    const page2 = buildOrderCard(21, 8);
    logCardMetrics('order-paged-8rows-p1', page1);
    logCardMetrics('order-paged-8rows-p2', page2);
    const id2 = await connector.sendWithRetry(testChatId, { card: page2 });
    expect(typeof id2).toBe('string');
    expect(id2.length).toBeGreaterThan(0);
  });

  it('/active 最坏情况（15 agent + 20 bash 第 1 页混合 20 行）应发送成功', async () => {
    if (skipIfNoConfig() || !connector || !testChatId) {
      console.log('⚠️ 跳过：connector 或 chatId 不可用');
      return;
    }
    const card = buildActiveCard(15, 20, 0);
    // Agent 头 1 + 15*4 + Bash 头 1 + 5*4 + 分页栏 1 = 84 顶层元素
    expect((card.body.elements as object[]).length).toBe(84);
    logCardMetrics('active-worst', card);
    const id = await connector.sendWithRetry(testChatId, { card });
    expect(typeof id).toBe('string');
    expect(id.length).toBeGreaterThan(0);
  });

  it('/active 中间页（40 agent + 40 bash，offset=20）应发送成功', async () => {
    if (skipIfNoConfig() || !connector || !testChatId) {
      console.log('⚠️ 跳过：connector 或 chatId 不可用');
      return;
    }
    const card = buildActiveCard(40, 40, 20);
    const id = await connector.sendWithRetry(testChatId, { card });
    expect(typeof id).toBe('string');
    expect(id.length).toBeGreaterThan(0);
  });
});
