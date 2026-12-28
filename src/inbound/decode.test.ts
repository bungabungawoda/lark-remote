/**
 * 入站消息结构化解码测试。
 *
 * 判据是**飞书原始 msg_type**（`rawContentType`）与原始 `message.content` JSON，
 * 不再从 SDK 渲染串里用正则反推「哪段是占位符、哪段是用户文本」。
 * 核心回归：`text` 消息里的 HTML/占位符同形字面量必须逐字送达 agent，既不能被剥，
 * 也不能凭空产生「暂不支持未知类型消息」回执。
 */
import { describe, it, expect } from 'vitest';
import { decodeInboundMessage } from './decode.js';

const decodeText = (rendered: string) =>
  decodeInboundMessage({ rawContentType: 'text', rendered, hasResources: false });

describe('decodeInboundMessage：text 类型是用户原文，不做占位符猜测', () => {
  it('HTML 标签原样保留、不产生拒绝也不告警（⚠️ 暂不支持未知类型消息 回归）', () => {
    const raw =
      '方案 A：直接写入本地真实目录\n' +
      '<button onclick="pick()">选择目录</button>\n' +
      '<pre><code>await dirHandle.getFileHandle(...)</code></pre>\n' +
      '<script>console.log(1)</script>';

    const result = decodeText(raw);

    expect(result.text).toBe(raw);
    expect(result.rejection).toBeUndefined();
    expect(result.warn).toBeUndefined();
  });

  it('与 SDK 占位符同形的字面量同样是用户文本（按 msg_type 判定，不按字符串判定）', () => {
    const literals = [
      '<file key="file_v3_x" name="a.pdf"/>',
      '![image](img_v3_x)',
      '<forwarded_messages status="fetch_failed"/>',
      '[unsupported message]',
      '<newcard key="x"/>',
      '<vote>\n面\n</vote>',
    ];
    for (const raw of literals) {
      const result = decodeText(raw);
      expect(result.text).toBe(raw);
      expect(result.rejection).toBeUndefined();
      expect(result.warn).toBeUndefined();
    }
  });

  it('沿用既有空白规则：仅裁剪首尾空白，不折叠内部空行', () => {
    expect(decodeText('  你好  ').text).toBe('你好');
    expect(decodeText('A\n\n\nB').text).toBe('A\n\n\nB');
  });
});

describe('decodeInboundMessage：post 按原始 JSON 结构解析', () => {
  const encode = (content: unknown): string => JSON.stringify(content);

  it('标题、文本、样式、链接、提及按结构拼接；图片元素不进文本', () => {
    const rawContent = encode({
      zh_cn: {
        title: '报告',
        content: [
          [
            { tag: 'text', text: '看这段 ' },
            { tag: 'text', text: '代码', style: ['bold'] },
            { tag: 'a', text: '文档', href: 'https://example.com/doc' },
          ],
          [
            { tag: 'at', user_id: 'ou_a' },
            { tag: 'text', text: ' 请审阅' },
          ],
          [
            { tag: 'img', image_key: 'img_v3_post' },
            { tag: 'text', text: '配图说明' },
          ],
        ],
      },
    });

    const result = decodeInboundMessage({
      rawContentType: 'post',
      rendered: '（应忽略的渲染串）',
      rawContent,
      hasResources: true,
      resourceKeys: new Set(['img_v3_post']),
      mentions: [{ key: '@_user_1', openId: 'ou_a', name: '张三', isBot: false }],
    });

    expect(result).toEqual({
      text: '**报告**\n\n看这段 **代码**[文档](https://example.com/doc)\n@张三 请审阅\n配图说明',
    });
  });

  it('富文本正文里的 HTML 字样保持原样（不再被占位符正则误剥）', () => {
    const rawContent = encode({
      zh_cn: {
        content: [[{ tag: 'text', text: '<button>提交</button> 与 <pre>x</pre>' }]],
      },
    });

    const result = decodeInboundMessage({
      rawContentType: 'post',
      rendered: '<button>提交</button> 与 <pre>x</pre>',
      rawContent,
      hasResources: false,
    });

    expect(result.text).toBe('<button>提交</button> 与 <pre>x</pre>');
    expect(result.rejection).toBeUndefined();
  });

  it('at 提及机器人被剔除（沿用 SDK stripBotMentions 语义）', () => {
    const rawContent = encode({
      zh_cn: {
        content: [
          [
            { tag: 'text', text: '开始 ' },
            { tag: 'at', user_id: 'ou_bot' },
            { tag: 'text', text: '干活' },
          ],
        ],
      },
    });

    const result = decodeInboundMessage({
      rawContentType: 'post',
      rendered: '',
      rawContent,
      hasResources: false,
      mentions: [{ key: '@_user_1', openId: 'ou_bot', name: 'bot', isBot: true }],
    });

    expect(result.text).toBe('开始 干活');
  });

  it('md 元素只移除匹配资源的图片键，保留用户手打的真实图片链接与正文', () => {
    const rawContent = encode({
      zh_cn: {
        content: [
          [
            {
              tag: 'md',
              text: '前![image](img_v3_in)后 ![图](https://example.com/a.png)',
            },
          ],
        ],
      },
    });

    const result = decodeInboundMessage({
      rawContentType: 'post',
      rendered: '',
      rawContent,
      hasResources: true,
      resourceKeys: new Set(['img_v3_in']),
    });

    expect(result.text).toBe('前后 ![图](https://example.com/a.png)');
  });

  it('code_block / hr 元素按 SDK 渲染口径保留结构', () => {
    const rawContent = encode({
      zh_cn: {
        content: [[{ tag: 'code_block', language: 'ts', text: 'const x = 1;' }], [{ tag: 'hr' }]],
      },
    });

    const result = decodeInboundMessage({
      rawContentType: 'post',
      rendered: '',
      rawContent,
      hasResources: false,
    });

    expect(result.text).toContain('```ts\nconst x = 1;\n```');
    expect(result.text).toContain('---');
  });

  it('无原始 JSON 时回退渲染串：只剥已知结构的 SDK 标记，不误伤用户标签', () => {
    const result = decodeInboundMessage({
      rawContentType: 'post',
      rendered:
        '**T**\n\n看这张图 ![image](img_v3_c)\n<file key="file_v3_a" name="a.pdf"/>\n<button>保留</button>',
      hasResources: true,
      resourceKeys: new Set(['img_v3_c', 'file_v3_a']),
    });

    expect(result.text).toBe('**T**\n\n看这张图\n\n<button>保留</button>');
    expect(result.rejection).toBeUndefined();
  });

  it('原始 JSON 损坏时回退渲染串，不抛错', () => {
    const result = decodeInboundMessage({
      rawContentType: 'post',
      rendered: '正文 ![image](img_x)',
      rawContent: '{not-json',
      hasResources: true,
    });
    expect(result.text).toBe('正文');
  });

  it('未知 locale 走首个对象；顶层 files/folder 不进正文，也不产生回执', () => {
    const rawContent = encode({
      xx_yy: { content: [[{ tag: 'text', text: '正文' }]] },
      files: [{ file_key: 'file_v3_top', file_name: 'a.pdf' }],
    });

    const result = decodeInboundMessage({
      rawContentType: 'post',
      rendered: '',
      rawContent,
      hasResources: true,
    });

    expect(result.text).toBe('正文');
    expect(result.rejection).toBeUndefined();
  });
});

describe('decodeInboundMessage：merge_forward 只解 SDK 渲染树包装', () => {
  it('保留子消息文本并剥掉树里的已知资源标记', () => {
    const result = decodeInboundMessage({
      rawContentType: 'merge_forward',
      rendered:
        '<forwarded_messages>\n[2026-09-15T10:00:00+08:00] 张三:\n    hello\n    ![image](img_v2_i)\n</forwarded_messages>',
      hasResources: true,
    });

    expect(result.text).toBe('[2026-09-15T10:00:00+08:00] 张三:\n    hello');
    expect(result.rejection).toBeUndefined();
  });

  it('子消息文本里的 HTML 字样保持原样', () => {
    const result = decodeInboundMessage({
      rawContentType: 'merge_forward',
      rendered: '<forwarded_messages>\n张三:\n    <button>提交</button>\n</forwarded_messages>',
      hasResources: false,
    });
    expect(result.text).toBe('张三:\n    <button>提交</button>');
  });

  it.each([
    '<forwarded_messages/>',
    '<forwarded_messages status="fetch_failed"/>',
    '<forwarded_messages></forwarded_messages>',
  ])('能力缺失/抓取失败（%s）→ 明确回执「暂不支持合并转发消息」', (rendered) => {
    const result = decodeInboundMessage({
      rawContentType: 'merge_forward',
      rendered,
      hasResources: false,
    });
    expect(result).toEqual({
      text: '',
      rejection: { kind: 'forwarded', reason: '暂不支持合并转发消息' },
    });
  });
});

describe('decodeInboundMessage：其余类型按表分派（与内容字符串无关）', () => {
  it.each([
    ['interactive', '暂不支持此类消息'],
    ['folder', '暂不支持文件夹消息'],
    ['share_chat', '暂不支持名片/群分享消息'],
    ['share_user', '暂不支持名片/群分享消息'],
    ['location', '暂不支持位置消息'],
    ['vote', '暂不支持投票消息'],
    ['todo', '暂不支持待办消息'],
    ['video_chat', '暂不支持视频会议消息'],
    ['calendar', '暂不支持日程消息'],
    ['general_calendar', '暂不支持日程消息'],
    ['share_calendar_event', '暂不支持日程消息'],
    ['hongbao', '暂不支持红包消息'],
  ])('%s → %s', (rawContentType, reason) => {
    const result = decodeInboundMessage({
      rawContentType,
      // 渲染串里混入用户 HTML 也不改变分类：判据只有 msg_type。
      rendered: '<button>看起来像正文</button>',
      hasResources: false,
    });
    expect(result).toEqual({ text: '', rejection: { kind: expect.any(String), reason } });
    expect(result.warn).toBeUndefined();
  });

  it.each(['image', 'file', 'audio', 'video', 'media', 'sticker'])(
    '%s 带资源 → 文本侧无内容、无拒绝（交媒体通道）',
    (rawContentType) => {
      const result = decodeInboundMessage({
        rawContentType,
        rendered: '![image](img_v3_x)',
        hasResources: true,
      });
      expect(result).toEqual({ text: '' });
    },
  );

  it.each(['image', 'file', 'audio', 'video', 'media', 'sticker'])(
    '%s 缺资源（缺 key/降级态）→ 明确拒绝「暂不支持此类消息」',
    (rawContentType) => {
      const result = decodeInboundMessage({
        rawContentType,
        rendered: `[${rawContentType}]`,
        hasResources: false,
      });
      expect(result).toEqual({
        text: '',
        rejection: { kind: 'unsupported', reason: '暂不支持此类消息' },
      });
    },
  );

  it('system：模板渲染后的文本放行；降级态 [system message] 明确拒绝', () => {
    expect(
      decodeInboundMessage({
        rawContentType: 'system',
        rendered: '撤回了一条消息',
        hasResources: false,
      }),
    ).toEqual({ text: '撤回了一条消息' });
    expect(
      decodeInboundMessage({
        rawContentType: 'system',
        rendered: '[system message]',
        hasResources: false,
      }),
    ).toEqual({ text: '', rejection: { kind: 'unsupported', reason: '暂不支持此类消息' } });
  });

  it('未知 msg_type（无资源）→ default-deny + warn 真实类型名', () => {
    const result = decodeInboundMessage({
      rawContentType: 'brand_new_type',
      rendered: '{"text":"hi"}',
      hasResources: false,
    });
    expect(result).toEqual({
      text: '',
      rejection: { kind: 'unsupported', reason: '暂不支持此类消息' },
      warn: '[inbound] unrecognized msg_type="brand_new_type" (hasResources=false)',
    });
  });

  it('未知 msg_type（带资源）→ 不进文本但资源照下，warn 真实类型名', () => {
    const result = decodeInboundMessage({
      rawContentType: 'brand_new_type',
      rendered: '<newcard key="x"/>',
      hasResources: true,
    });
    expect(result).toEqual({
      text: '',
      warn: '[inbound] unrecognized msg_type="brand_new_type" (hasResources=true)',
    });
  });
});
