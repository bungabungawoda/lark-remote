/**
 * 注释归位：长注释压成首行摘要 + 关键不变量，原文归档到 docs。
 *
 * 用法：bun run scripts/code-halving/relocate-comments.ts [--write [--force]]
 *      [--append] [--all-blocks]
 * 无 --write 时只打印统计。仅处理 src/**\/*.ts（排除 *.test.ts）。
 * 归档文件已存在时必须显式 --force 才覆盖，避免二次运行冲掉原文。
 * --append 保留已有归档并追加本轮条目；--all-blocks 连列表/步骤/代码块也压成
 * 首句摘要（原文仍进归档），用于第二轮收口。
 */
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const ROOT = path.resolve(import.meta.dir, '../..');
const SRC = path.join(ROOT, 'src');
const DOC = path.join(ROOT, 'docs/zh/architecture/inline-notes.md');
const WRITE = process.argv.includes('--write');
const FORCE = process.argv.includes('--force');
const APPEND = process.argv.includes('--append');
const ALL_BLOCKS = process.argv.includes('--all-blocks');

if (WRITE && fs.existsSync(DOC) && !FORCE && !APPEND) {
  console.error(`${DOC} already exists; pass --force to regenerate or --append to extend.`);
  process.exit(1);
}

/** 保留整段的指令/契约注释（改一行就可能失效）。 */
const PRESERVE =
  /@|eslint|ts-(ignore|expect|nocheck)|prettier|istanbul|c8|v8|TODO|FIXME|region|sourceMappingURL|^\/\/\s*[-=*#]{3,}/;
/** 后果句优先保留：不做会出什么事。 */
const KEEP_CONSEQUENCE = /否则|会导致|会报|会卡|会丢|会挂|会泄露|会误|never|otherwise/i;
/** 其次保留硬约束。 */
const KEEP_RULE = /禁止|必须|不能|不要|勿|不变量|红线|⚠️|must/i;
/** 指向设计文档的句子保留，方便从源码继续查。 */
const KEEP_REFERENCE = /docs\/|§/;

interface CommentRange {
  start: number;
  end: number;
  single: boolean;
  line: number;
}

interface DocEntry {
  file: string;
  line: number;
  next: string;
  text: string;
}

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else if (full.endsWith('.ts') && !full.endsWith('.test.ts')) out.push(full);
  }
  return out;
}

function collectRanges(file: string, text: string, sf: ts.SourceFile): CommentRange[] {
  const found: CommentRange[] = [];
  const add = (ranges: ts.CommentRange[] | undefined): void => {
    for (const range of ranges ?? []) {
      found.push({
        start: range.pos,
        end: range.end,
        single: range.kind === ts.SyntaxKind.SingleLineCommentTrivia,
        line: sf.getLineAndCharacterOfPosition(range.pos).line + 1,
      });
    }
  };
  const visit = (node: ts.Node): void => {
    add(ts.getLeadingCommentRanges(text, node.getFullStart()));
    add(ts.getTrailingCommentRanges(text, node.end));
    ts.forEachChild(node, visit);
  };
  visit(sf);
  add(ts.getLeadingCommentRanges(text, text.length));
  const unique = new Map<string, CommentRange>();
  for (const range of found) unique.set(`${range.start}:${range.end}`, range);
  return [...unique.values()].sort((a, b) => a.start - b.start);
}

function blockBody(raw: string): string[] {
  return raw
    .split('\n')
    .map((line) => line.replace(/^\s*\/\*\*\s?/, '').replace(/\s*\*\/\s*$/, ''))
    .map((line) => line.replace(/^\s*\*\s?/, '').trim())
    .filter((line) => line.length > 0);
}

/** 列表/步骤/代码块等结构化注释交给 docs，不压成一句（会丢结构）。 */
function isStructured(body: string[]): boolean {
  return body.some((line) => /^([-*•]|\d+\.)\s/.test(line) || line.startsWith('```'));
}

function blockSummary(raw: string, indent: string, allBlocks = false): string | undefined {
  const body = blockBody(raw);
  if (body.length === 0) return undefined;
  if (isStructured(body) && !allBlocks) return undefined;
  return renderBlock(brief(joinLines(body)), indent);
}

/** 中文折行不加空格；两侧都是 ASCII 词/标点时才补空格。 */
function joinLines(lines: string[]): string {
  let out = '';
  for (const line of lines) {
    if (!out) out = line;
    else {
      const space = /[A-Za-z0-9)\].,;:`]$/.test(out) || /^[A-Za-z0-9(`[]/.test(line);
      out += (space ? ' ' : '') + line;
    }
  }
  return out;
}

function sentences(text: string): string[] {
  const normalized = text.replace(/\s+/g, ' ').trim();
  // 保护 e.g. / i.e. 等缩写里的点，避免被当成句号切断。
  const guarded = normalized.replace(/\b(e\.g\.|i\.e\.|etc\.|vs\.|cf\.)/gi, (word) =>
    word.replace(/\./g, '\u0000'),
  );
  return guarded
    .split(/(?<=[。！？])|(?<=[.!?])\s+/)
    .map((part) => part.replace(/\u0000/g, '.').trim())
    .filter((part) => part.length > 0);
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

function displayWidth(text: string): number {
  let width = 0;
  for (const ch of text) width += /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]/.test(ch) ? 2 : 1;
  return width;
}

function wrap(text: string, width: number): string[] {
  const out: string[] = [];
  let line = '';
  let lineWidth = 0;
  let lastSpace = -1;
  for (const ch of text) {
    const w = /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]/.test(ch) ? 2 : 1;
    if (lineWidth + w > width && line.length > 0) {
      if (lastSpace > 0) {
        out.push(line.slice(0, lastSpace).trimEnd());
        line = line.slice(lastSpace + 1) + ch;
        lineWidth = displayWidth(line);
      } else {
        out.push(line);
        line = ch;
        lineWidth = w;
      }
      lastSpace = -1;
    } else {
      line += ch;
      lineWidth += w;
    }
    if (ch === ' ') lastSpace = line.length - 1;
  }
  if (line) out.push(line);
  return out;
}

function renderBlock(text: string, indent: string): string {
  if (displayWidth(`${indent}/** ${text} */`) <= 112) return `/** ${text} */`;
  const lines = wrap(text, 112 - displayWidth(indent) - 3);
  return `/**\n${lines.map((line) => `${indent} * ${line}`).join('\n')}\n${indent} */`;
}

/** 首句作摘要，再补一条后果/不变量或文档引用；完整原文在 docs。 */
function brief(text: string): string {
  const parts = sentences(text);
  const summary = truncate(parts[0] ?? text.trim(), 120);
  const rest = parts.slice(1);
  const extra =
    rest.find((part) => KEEP_CONSEQUENCE.test(part)) ??
    rest.find((part) => KEEP_RULE.test(part)) ??
    rest.find((part) => KEEP_REFERENCE.test(part));
  return extra ? `${summary} — ${truncate(extra, 180)}` : summary;
}

function nextCodeLine(text: string, end: number): string {
  const rest = text.slice(end).split('\n').map((line) => line.trim());
  const line = rest.find((candidate) => candidate.length > 0 && !candidate.startsWith('//'));
  return (line ?? '').slice(0, 80);
}

function fence(text: string): string {
  const ticks = text.includes('```') ? '````' : '```';
  return `${ticks}text\n${text}\n${ticks}`;
}

function processFile(file: string, doc: DocEntry[]): { before: number; after: number } {
  const text = fs.readFileSync(file, 'utf8');
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const ranges = collectRanges(file, text, sf);
  const edits: Array<{ start: number; end: number; text: string }> = [];
  let before = 0;
  let after = 0;
  let i = 0;
  while (i < ranges.length) {
    const range = ranges[i]!;
    const raw = text.slice(range.start, range.end);
    before += raw.split('\n').length;
    if (PRESERVE.test(raw)) {
      after += raw.split('\n').length;
      i += 1;
      continue;
    }
    if (range.single) {
      after += raw.split('\n').length;
      i += 1;
      continue;
    }
    if (raw.split('\n').length <= 2) {
      after += raw.split('\n').length;
      i += 1;
      continue;
    }
    const lineStart = text.lastIndexOf('\n', range.start - 1) + 1;
    const indent = text.slice(lineStart, range.start);
    const replacement = blockSummary(raw, indent, ALL_BLOCKS);
    if (!replacement || replacement.split('\n').length >= raw.split('\n').length) {
      after += raw.split('\n').length;
      i += 1;
      continue;
    }
    edits.push({ start: range.start, end: range.end, text: replacement });
    doc.push({
      file: path.relative(ROOT, file),
      line: range.line,
      next: nextCodeLine(text, range.end),
      text: raw,
    });
    after += replacement.split('\n').length;
    i += 1;
  }
  if (WRITE) {
    let next = text;
    for (const edit of edits.sort((a, b) => b.start - a.start)) {
      next = next.slice(0, edit.start) + edit.text + next.slice(edit.end);
    }
    if (next !== text) fs.writeFileSync(file, next);
  }
  return { before, after };
}

function renderDoc(entries: DocEntry[], title = '# 行内注释归档'): string {
  const grouped = new Map<string, DocEntry[]>();
  for (const entry of entries) {
    const list = grouped.get(entry.file) ?? [];
    list.push(entry);
    grouped.set(entry.file, list);
  }
  const parts = [
    title,
    '',
    '> 由 `scripts/code-halving/relocate-comments.ts` 生成，勿手工编辑。',
    '> 源码只保留首行摘要与关键不变量；长说明原文按文件与原始行号归档在这里。',
    '',
  ];
  for (const [file, list] of grouped) {
    parts.push(`## ${file}`, '');
    for (const entry of list) {
      parts.push(`### L${entry.line}${entry.next ? ` · \`${entry.next}\`` : ''}`, '');
      parts.push(fence(entry.text), '');
    }
  }
  return parts.join('\n');
}

const docs: DocEntry[] = [];
let before = 0;
let after = 0;
let files = 0;
for (const file of walk(SRC)) {
  const result = processFile(file, docs);
  if (result.before !== result.after) files += 1;
  before += result.before;
  after += result.after;
}
if (WRITE && docs.length > 0) {
  fs.mkdirSync(path.dirname(DOC), { recursive: true });
  const incoming = renderDoc(docs, APPEND ? '# 行内注释归档（第二轮）' : undefined);
  const existing = APPEND && fs.existsSync(DOC) ? fs.readFileSync(DOC, 'utf8').trimEnd() : '';
  fs.writeFileSync(DOC, existing ? `${existing}\n\n${incoming}` : incoming);
}
console.log(
  `${WRITE ? 'rewrote' : 'dry-run'}: files=${files} comments=${before} -> ${after} ` +
    `saved=${before - after} docs=${docs.length}`,
);
