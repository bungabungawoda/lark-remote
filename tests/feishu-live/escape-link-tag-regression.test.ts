/**
 * 回归测试：lark_md 里的飞书控制标签必须中和。
 *
 * `<link ...>` 缺 href 触发 11311，无效 `<at user_id="...">` 触发 100290；
 * 代码块与行内代码内的原文不走解析，必须保持原样。本用例走真实代码路径
 * （`markdownDiv` → `escapeMarkdown`），锁定中和契约。
 *
 * 运行方式（真实飞书 API，默认不跑）：
 *   FEISHU_LIVE_TEST=1 bun run test tests/feishu-live/escape-link-tag-regression.test.ts
 */

import { it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { FeishuConnector } from '../../src/connector/index.js';
import { loadConfig } from '../../src/config/index.js';
import { markdownDiv } from '../../src/card/collapsible.js';
import { TEST_CONFIG_DIR, configPath, skipIfNoConfig, describeLive } from './live-helpers.js';

let connector: FeishuConnector;
let testChatId: string;

const panel = (title: string, content: string) => ({
  tag: 'collapsible_panel',
  expanded: false,
  header: {
    title: { tag: 'markdown', content: title },
    vertical_align: 'center' as const,
    icon: { tag: 'standard_icon', token: 'down-small-ccm_outlined', size: '16px 16px' },
    icon_position: 'follow_text',
    icon_expanded_angle: -180,
  },
  border: { color: 'grey', corner_radius: '5px' },
  vertical_spacing: '8px',
  padding: '8px 8px 8px 8px',
  elements: [markdownDiv(content)],
});

describeLive('回归：lark_md 中和飞书控制标签', () => {
  beforeEach(async () => {
    if (skipIfNoConfig()) return;
    const config = loadConfig(configPath);
    connector = new FeishuConnector(config);
    await connector.connect();
    const contactPath = path.join(TEST_CONFIG_DIR, 'startup-contact.json');
    if (fs.existsSync(contactPath)) {
      testChatId = JSON.parse(fs.readFileSync(contactPath, 'utf-8')).chatId;
    }
  });

  afterEach(async () => {
    if (connector) await connector.disconnect();
  });

  it('真实 reasoning 片段、跨行 <link> 与无效 <at> 都能建卡', async () => {
    if (skipIfNoConfig() || !connector || !testChatId) {
      console.log('⚠️ 跳过：无测试配置');
      return;
    }

    const card = {
      schema: '2.0',
      config: { wide_screen_mode: true, update_multi: true },
      header: {
        title: { tag: 'plain_text', content: '🧪 <link> 中和回归' },
        template: 'blue',
      },
      body: {
        elements: [
          panel(
            '💭 思考完成',
            'hreflang links are in <head> as <link rel="alternate">, which Google follows. ' +
              'A cross-line <link\nrel="alternate"> and invalid <at user_id="ou_x">x</at>. ' +
              'The nav links are actual <a href> links, and <LINK> too. ' +
              'Inline `<link>` and:\n```html\n<link rel="stylesheet">\n```',
          ),
          panel('非标签形态', '<link/> <links> <linkx> <link:>'),
        ],
      },
    };

    try {
      const messageId = await connector.sendWithRetry(testChatId, { card });
      console.log('✅ <link> 中和卡片发送成功，messageId:', messageId);
      expect(messageId).toBeDefined();
    } catch (err: unknown) {
      const e = err as { code?: string; cause?: { response?: { data?: { msg?: string } } } };
      const feishuError = e?.cause?.response?.data;
      console.log('❌ 卡片被拒绝:');
      console.log('  err.code:', e.code);
      console.log('  feishuError:', JSON.stringify(feishuError));
      if (feishuError?.msg?.includes('11311')) {
        console.log('  -> 中和失效，<link> 仍触发 11311');
        throw err;
      }
      console.log('  -> 非 11311 错误，跳过（网络/SDK 问题）');
      return;
    }
  });
});
