/**
 * 飞书 `lark_md` 会解析部分 HTML 形态的控制标签：`<link ...>` 缺 `href`
 * 触发整卡 11311（markdown content parse error），无效 `<at user_id="...">`
 * 触发 100290（invalid user resource）。这里只中和代码之外的标签形态，
 * 保留代码围栏与行内代码原文。
 */

/** 标签名后接空白、`>` 或关闭标签才是飞书控制标签；`<link/>`、`<links>` 不算。 */
const FEISHU_TAG_BODY = /^\/?(?:link|at)(?=[ \t\r\n>])/i;
const FEISHU_TAG_AT = /<\/?(?:link|at)(?=[ \t\r\n>])/i;

interface Fence {
  char: '`' | '~';
  length: number;
}

function isLineStart(content: string, index: number): boolean {
  return index === 0 || content[index - 1] === '\n';
}

/** CommonMark 围栏起点（最多 3 个前导空格）。 */
function fenceOpenAt(content: string, index: number): Fence | undefined {
  const match = /^ {0,3}(`{3,}|~{3,})/.exec(content.slice(index, index + 64));
  if (!match) return undefined;
  return { char: match[1][0] as '`' | '~', length: match[1].length };
}

function fenceCloseAt(content: string, index: number, fence: Fence): boolean {
  const match = /^ {0,3}(`{3,}|~{3,})[ \t]*(?:\r?\n|$)/.exec(content.slice(index, index + 64));
  return !!match && match[1][0] === fence.char && match[1].length >= fence.length;
}

/** 从 `start` 起找长度恰好为 `length` 的反引号串；找不到返回 -1。 */
function findClosingBackticks(content: string, start: number, length: number): number {
  let i = start;
  while (i < content.length) {
    if (content[i] !== '`') {
      i++;
      continue;
    }
    let end = i;
    while (content[end] === '`') end++;
    if (end - i === length) return i;
    i = end;
  }
  return -1;
}

/**
 * 把代码之外的 `<link`/`<at` 中和成 `&lt;link`/`&lt;at`（渲染结果仍是原文）。
 * 代码围栏与行内代码内的内容保持原样——它们本来就不会被解析成标签。
 */
export function neutralizeFeishuMarkdownTags(content: string): string {
  if (!content || !FEISHU_TAG_AT.test(content)) return content;

  let out = '';
  let i = 0;
  let fence: Fence | undefined;

  while (i < content.length) {
    if (fence) {
      if (isLineStart(content, i) && fenceCloseAt(content, i, fence)) {
        fence = undefined;
      }
      out += content[i++];
      continue;
    }

    if (isLineStart(content, i)) {
      const open = fenceOpenAt(content, i);
      if (open) {
        fence = open;
        const lineEnd = content.indexOf('\n', i);
        const end = lineEnd === -1 ? content.length : lineEnd;
        out += content.slice(i, end);
        i = end;
        continue;
      }
    }

    if (content[i] === '`') {
      let end = i;
      while (content[end] === '`') end++;
      const length = end - i;
      const close = findClosingBackticks(content, end, length);
      if (close === -1) {
        out += content.slice(i, end);
        i = end;
        continue;
      }
      const spanEnd = close + length;
      out += content.slice(i, spanEnd);
      i = spanEnd;
      continue;
    }

    if (content[i] === '<' && FEISHU_TAG_BODY.test(content.slice(i + 1, i + 10))) {
      out += '&lt;';
      i++;
      continue;
    }

    out += content[i++];
  }

  return out;
}

/** `neutralizeFeishuMarkdownTags` 的逆：只还原被中和的标签形态，不碰原文里的实体。 */
export function restoreFeishuMarkdownTags(content: string): string {
  if (!content || !/&lt;\/?(?:link|at)(?=[ \t\r\n>])/i.test(content)) return content;
  return content.replace(/&lt;(?=\/?(?:link|at)(?=[ \t\r\n>]))/gi, '<');
}
