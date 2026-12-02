/**
 * Parameterized content-block extraction shared across session readers.
 *
 * Different agents (Claude, pi, …) use different field names for tool_use /
 * tool_result blocks. The {@link ContentBlockMapping} type captures those
 * differences so a single implementation can serve all readers.
 */

/** A single extracted content block for rendering. */
interface ContentBlock {
  type: 'text' | 'thinking' | 'tool_use' | 'tool_result';
  content: string;
}

/**
 * Truncate a serialized tool-input string to 200 chars, collapsing newlines.
 * Shared by content-block extraction and standalone wire-event readers (kimi
 * tool.call) so the resume card never exceeds its 28KB budget on pathological
 * args (e.g. whole-file writes / long prompts).
 */
export function truncateToolInput(inputStr: string): string {
  if (inputStr.length <= 200) return inputStr;
  return inputStr.replace(/\n/g, ' ').slice(0, 197) + '...';
}

/** Maps agent-specific field names to the generic extraction logic. */
export interface ContentBlockMapping {
  /** The `type` value that identifies a tool-use block (e.g. 'tool_use' or 'toolCall'). */
  toolUseType: string;
  /** The `type` value that identifies a tool-result block (e.g. 'tool_result' or 'toolResult'). */
  toolResultType: string;
  /** Field name holding the tool input/arguments (e.g. 'input' or 'arguments'). */
  toolInputField: string;
  /** Field name holding the error flag (e.g. 'is_error' or 'isError'). */
  toolErrorField: string;
}

/**
 * Extract content blocks from a message content array.
 *
 * Handles text, thinking, tool_use, and tool_result blocks. Blank text and
 * whitespace-only tool_result content are skipped. Tool input is serialized
 * to JSON and truncated at 200 characters.
 *
 * @param content  The raw `content` value from a message (array expected;
 *                 non-array values return an empty array).
 * @param mapping  Agent-specific field-name mapping.
 * @returns Array of {@link ContentBlock} objects.
 */
export function extractContentBlocks(
  content: unknown,
  mapping: ContentBlockMapping,
): ContentBlock[] {
  const blocks: ContentBlock[] = [];
  if (!Array.isArray(content)) return blocks;

  for (const part of content) {
    if (!part || typeof part !== 'object') continue;

    const p = part as Record<string, unknown>;
    const block =
      extractTextBlock(p) ??
      extractThinkingBlock(p) ??
      extractToolUseBlock(p, mapping) ??
      extractToolResultBlock(p, mapping);
    if (block) blocks.push(block);
  }

  return blocks;
}

function extractTextBlock(p: Record<string, unknown>): ContentBlock | undefined {
  if (p.type !== 'text' || typeof p.text !== 'string') return undefined;
  const text = p.text.trim();
  return text ? { type: 'text', content: text } : undefined;
}

function extractThinkingBlock(p: Record<string, unknown>): ContentBlock | undefined {
  if (p.type !== 'thinking' || typeof p.thinking !== 'string') return undefined;
  const thinking = p.thinking.trim();
  return thinking ? { type: 'thinking', content: thinking } : undefined;
}

function extractToolUseBlock(
  p: Record<string, unknown>,
  mapping: ContentBlockMapping,
): ContentBlock | undefined {
  if (p.type !== mapping.toolUseType || typeof p.name !== 'string') return undefined;
  const rawInput = p[mapping.toolInputField] ?? {};
  const inputStr = truncateToolInput(JSON.stringify(rawInput, null, 2));
  return { type: 'tool_use', content: `🔧 ${p.name}: ${inputStr}` };
}

function extractToolResultBlock(
  p: Record<string, unknown>,
  mapping: ContentBlockMapping,
): ContentBlock | undefined {
  if (p.type !== mapping.toolResultType) return undefined;
  const toolContent = toolResultText(p.content);
  if (!toolContent.trim()) return undefined;
  const label = p[mapping.toolErrorField] === true ? '🔴 tool_result' : '🟢 tool_result';
  return { type: 'tool_result', content: `${label}: ${toolContent.trim()}` };
}

/** Flatten string / array-of-text / other tool_result payloads into one string. */
function toolResultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((c: unknown) => (isTextPart(c) ? c.text : String(c))).join('');
  }
  return String(content ?? '');
}

function isTextPart(value: unknown): value is { text: string } {
  return typeof value === 'object' && value !== null && 'text' in value;
}
