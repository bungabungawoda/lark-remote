/**
 * UTF-8 byte-safe text truncation primitives. — `fitUtf8` iterates by Unicode codepoint (via `Array.from` /
 * `for...of`) so it never breaks a surrogate pair or a multi-byte sequence.
 */

/** Feishu 11310 limit: max markdown tables per card. */
export const FEISHU_MAX_TABLES = 5;

/** Feishu 单卡字节上限（安全阈值）。 */
export const CARD_BUDGET_BYTES = 28_000;

/** markdown table 分隔行判据：以 `|` 开头，只含 `| - : 空格`。 */
const TABLE_SEPARATOR_RE = /^\|[-: |]+$/;

interface Fence {
  char: '`' | '~';
  length: number;
}

/** CommonMark 代码围栏起点（允许最多 3 个前导空格；反引号围栏的信息串不能含反引号）。 */
function parseFenceOpen(line: string): Fence | undefined {
  const match = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
  if (!match) return undefined;
  if (match[1][0] === '`' && match[2].includes('`')) return undefined;
  return { char: match[1][0] as '`' | '~', length: match[1].length };
}

function isFenceClose(line: string, fence: Fence): boolean {
  const match = /^ {0,3}(`{3,}|~{3,})[ \t]*\r?$/.exec(line);
  return !!match && match[1][0] === fence.char && match[1].length >= fence.length;
}

/** 返回不在代码围栏内的 table 分隔行下标。 */
function tableSeparatorIndices(lines: string[]): number[] {
  const indices: number[] = [];
  let fence: Fence | undefined;
  for (let i = 0; i < lines.length; i++) {
    if (fence) {
      if (isFenceClose(lines[i], fence)) fence = undefined;
      continue;
    }
    const open = parseFenceOpen(lines[i]);
    if (open) {
      fence = open;
      continue;
    }
    if (TABLE_SEPARATOR_RE.test(lines[i].trim())) indices.push(i);
  }
  return indices;
}

/** Count the number of markdown tables in a string. */
export function countMarkdownTables(text: string): number {
  return tableSeparatorIndices(text.split('\n')).length;
}

/** A removable table: header row + separator row + data rows. */
interface TableBlock {
  /** 块起始行下标（含向上并入的前置空行 / `###` 标题行） */
  start: number;
  /** 块结束后第一行下标（不含） */
  end: number;
}

/** 按文档顺序定位字符串里的 markdown table 块。 */
function findMarkdownTableBlocks(text: string): TableBlock[] {
  const lines = text.split('\n');
  const blocks: TableBlock[] = [];

  for (const sepIdx of tableSeparatorIndices(lines)) {
    // Header is the line just before the separator
    let start = sepIdx - 1;
    if (start < 0) continue; // malformed table, skip

    // Expand start upward to include preceding heading (### ...) and blank lines
    // that belong to this table block. Stop at the first non-blank, non-heading line
    // or at the start of the text.
    while (start > 0) {
      const prevLine = lines[start - 1].trim();
      if (prevLine === '' || /^#{1,6}\s/.test(prevLine)) {
        start--;
      } else {
        break;
      }
    }

    // Data rows: lines after separator that start with '|'
    let end = sepIdx + 1;
    while (end < lines.length && /^\|/.test(lines[end].trim())) {
      end++;
    }

    blocks.push({ start, end });
  }

  return blocks;
}

/**
 * 删掉 `text` 中文档顺序**最旧**的至多 `maxDrop` 个 table
 * 块（保留其余，含最新的那些），并在最后一个删除点插入省略提示。
 */
export function dropOldestMarkdownTables(text: string, maxDrop: number): string {
  if (maxDrop <= 0) return text;

  const lines = text.split('\n');
  const blocksToRemove = findMarkdownTableBlocks(text).slice(0, maxDrop);
  if (blocksToRemove.length === 0) return text;

  const blockByStart = new Map<number, TableBlock>();
  for (const b of blocksToRemove) blockByStart.set(b.start, b);
  const toRemove = blocksToRemove.length;

  const result: string[] = [];
  let i = 0;
  let dropped = 0;
  while (i < lines.length) {
    const block = blockByStart.get(i);
    if (block) {
      dropped++;
      i = block.end;
      if (dropped === toRemove) {
        result.push(`_💡 前 ${dropped} 个表格已省略_`);
      }
      continue;
    }
    result.push(lines[i]);
    i++;
  }

  return result.join('\n');
}

/**
 * Truncate markdown tables in a string to at most `maxTables`, keeping the **newest** (last) tables and
 * removing the olde…
 */
export function truncateMarkdownTables(
  text: string,
  maxTables: number = FEISHU_MAX_TABLES,
): string {
  if (maxTables <= 0) return text;
  const dropCount = findMarkdownTableBlocks(text).length - maxTables;
  if (dropCount <= 0) return text;
  return dropOldestMarkdownTables(text, dropCount);
}
