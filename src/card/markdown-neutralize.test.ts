import { describe, expect, it } from 'vitest';
import { neutralizeFeishuMarkdownTags, restoreFeishuMarkdownTags } from './markdown-neutralize.js';
import {
  collapsibleMarkdownPanel,
  escapeMarkdown,
  markdownDiv,
  unescapeMarkdown,
} from './card-kit.js';
import { collectCardTexts } from '../../tests/lib/card-view.js';

/**
 * ANCHOR: 模型自由文本进入 lark_md 前必须中和飞书控制标签。
 *
 * 故障形态：agent 的 reasoning 里出现 `<link rel="alternate">` 时，`lark_md`
 * 把它当链接标签解析、缺 `href` 直接整卡 11311；无效 `<at user_id="ou_x">`
 * 会触发 100290。两者都会让 run 卡更新与结果回退全失败。
 *
 * 约束：中和只作用于标签形态（名称后接空白、换行或 `>`，含关闭标签）且必须
 * 在代码围栏与行内代码之外；`collectCardTexts` 取文要还原成原文。
 */
describe('lark_md 中和飞书控制标签', () => {
  it('中和跨行 <link> 与 <at>，保留代码块和行内代码原文', () => {
    const content = [
      'cross-line <link',
      'rel="alternate"> and <at user_id="ou_x">x</at>.',
      '`<at user_id="ou_x">x</at>` and `<link',
      'rel="alternate">`.',
      '```html',
      '<at user_id="ou_x">x</at>',
      '<link rel="alternate">',
      '```',
    ].join('\n');

    const neutralized = neutralizeFeishuMarkdownTags(content);
    expect(neutralized).toContain('cross-line &lt;link\nrel="alternate">');
    expect(neutralized).toContain('and &lt;at user_id="ou_x">x&lt;/at>.');
    expect(neutralized).toContain('`<at user_id="ou_x">x</at>`');
    expect(neutralized).toContain('`<link\nrel="alternate">`');
    expect(neutralized).toContain('<at user_id="ou_x">x</at>\n<link rel="alternate">');
  });

  it('中和标签形态，保留代码围栏与行内代码内的原文', () => {
    const content = [
      'hreflang in <head> as <link rel="alternate">, plus <a href> links.',
      '`<link>` inline and',
      '```html',
      '<link rel="stylesheet">',
      '```',
      '~~~',
      '<link>',
      '~~~',
    ].join('\n');

    const neutralized = neutralizeFeishuMarkdownTags(content);
    expect(neutralized).toContain('as &lt;link rel="alternate">, plus');
    expect(neutralized).toContain('`<link>` inline and');
    expect(neutralized).toContain('<link rel="stylesheet">');
    expect(neutralized).toContain('~~~\n<link>\n~~~');
  });

  it('只匹配标签形态：<link/>、<links>、<linkx> 原样保留', () => {
    expect(neutralizeFeishuMarkdownTags('<link/>')).toBe('<link/>');
    expect(neutralizeFeishuMarkdownTags('<links>')).toBe('<links>');
    expect(neutralizeFeishuMarkdownTags('<linkx>')).toBe('<linkx>');
    expect(neutralizeFeishuMarkdownTags('<link:>')).toBe('<link:>');
    expect(neutralizeFeishuMarkdownTags('<at/>')).toBe('<at/>');
    expect(neutralizeFeishuMarkdownTags('<attachment>')).toBe('<attachment>');
    expect(neutralizeFeishuMarkdownTags('<atx>')).toBe('<atx>');
    expect(neutralizeFeishuMarkdownTags('<at:>')).toBe('<at:>');
  });

  it('大小写不敏感，且不会重复中和已是实体的内容', () => {
    expect(neutralizeFeishuMarkdownTags('<LINK>')).toBe('&lt;LINK>');
    expect(neutralizeFeishuMarkdownTags('&lt;link>')).toBe('&lt;link>');
    expect(neutralizeFeishuMarkdownTags('&amp;lt;link>')).toBe('&amp;lt;link>');
  });

  it('无匹配时原样返回（含空串）', () => {
    expect(neutralizeFeishuMarkdownTags('')).toBe('');
    expect(neutralizeFeishuMarkdownTags('plain text')).toBe('plain text');
    expect(neutralizeFeishuMarkdownTags('a < b and c > d')).toBe('a < b and c > d');
  });

  it('未闭合行内代码与围栏不会吞掉后续正文', () => {
    expect(neutralizeFeishuMarkdownTags('unclosed `code then <link>')).toBe(
      'unclosed `code then &lt;link>',
    );
    expect(neutralizeFeishuMarkdownTags('```\n<link>\nno close then <link>')).toBe(
      '```\n<link>\nno close then <link>',
    );
  });

  it('restoreFeishuMarkdownTags 只还原被中和的标签', () => {
    expect(restoreFeishuMarkdownTags('as &lt;link rel="alternate">')).toBe(
      'as <link rel="alternate">',
    );
    expect(restoreFeishuMarkdownTags('as &lt;link\nrel="alternate">')).toBe(
      'as <link\nrel="alternate">',
    );
    expect(restoreFeishuMarkdownTags('&lt;at user_id="ou_x">x&lt;/at>')).toBe(
      '<at user_id="ou_x">x</at>',
    );
    expect(restoreFeishuMarkdownTags('&lt;links>')).toBe('&lt;links>');
    expect(restoreFeishuMarkdownTags('')).toBe('');
  });

  it('markdownDiv 走中和，取文侧还原成原文', () => {
    const original = 'as <link rel="alternate"> which';
    const div = markdownDiv(original) as { text: { content: string } };
    expect(div.text.content).toBe('as &lt;link rel="alternate"> which');
    expect(unescapeMarkdown(div.text.content)).toBe(original);
    expect(collectCardTexts({ body: { elements: [div] } })).toContain(original);
  });

  it('折叠面板标题也中和 <link> 与 <at>（工具命令摘要会带出来）', () => {
    const panel = collapsibleMarkdownPanel({
      title: '✅ **Bash** — rg "<link>" "<at user_id="ou_x">x</at>" src',
      expanded: false,
      content: 'ok',
    }) as { header: { title: { tag: string; content: string } } };
    expect(panel.header.title.tag).toBe('markdown');
    expect(panel.header.title.content).toBe(
      '✅ **Bash** — rg "&lt;link>" "&lt;at user_id="ou_x">x&lt;/at>" src',
    );
    expect(collectCardTexts({ body: { elements: [panel] } })).toContain(
      '✅ **Bash** — rg "<link>" "<at user_id="ou_x">x</at>" src',
    );
  });

  it('反斜杠转义仍与中和共存', () => {
    expect(escapeMarkdown('C:\\x <link>')).toBe('C:\\\\x &lt;link>');
    expect(unescapeMarkdown(escapeMarkdown('C:\\x <link>'))).toBe('C:\\x <link>');
  });
});
