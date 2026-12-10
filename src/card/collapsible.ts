/** Shared helpers for building CardKit collapsible_panel elements. */

export type PanelBorder = 'grey' | 'red' | 'blue' | 'green' | 'orange';

interface CollapsiblePanelOpts {
  /** Markdown title shown in the panel header. */
  title: string;
  /** Whether the panel is expanded by default. */
  expanded: boolean;
  /** Border color. Defaults to 'grey'. */
  border?: PanelBorder;
  /** Inner elements (markdown divs, etc.). */
  elements: object[];
}

/** Build a `collapsible_panel` element. */
function collapsiblePanel(opts: CollapsiblePanelOpts): object {
  return {
    tag: 'collapsible_panel',
    expanded: opts.expanded,
    header: panelHeader(opts.title),
    border: { color: opts.border ?? 'grey', corner_radius: '5px' },
    vertical_spacing: '8px',
    padding: '8px 8px 8px 8px',
    elements: opts.elements,
  };
}

/** Standard panel header with a down-arrow icon that rotates on expand. */
function panelHeader(titleMd: string): object {
  return {
    title: { tag: 'markdown', content: titleMd },
    vertical_align: 'center',
    icon: {
      tag: 'standard_icon',
      token: 'down-small-ccm_outlined',
      size: '16px 16px',
    },
    icon_position: 'follow_text',
    icon_expanded_angle: -180,
  };
}

/** Convenience: build a collapsible panel whose body is a single markdown div. */
export function collapsibleMarkdownPanel(opts: {
  title: string;
  expanded: boolean;
  border?: PanelBorder;
  content: string;
  textSize?: string;
}): object {
  return collapsiblePanel({
    title: opts.title,
    expanded: opts.expanded,
    border: opts.border,
    elements: [markdownDiv(opts.content, opts.textSize)],
  });
}

/** Markdown div. */
export function markdownDiv(content: string, textSize?: string): object {
  return {
    tag: 'div',
    text: {
      tag: 'lark_md',
      content: escapeMarkdown(content),
      ...(textSize ? { text_size: textSize } : {}),
    },
  };
}

/** Escape backslash to prevent unintended markdown escape sequences. */
function escapeMarkdown(content: string): string {
  if (!content) return content;
  return content.replace(/\\/g, '\\\\');
}

/**
 * Inverse of escapeMarkdown (collapses `\\` back to `\`). —
 * 生产代码不使用（转义发生在发送前，飞书侧负责还原）；供测试侧从渲染后的卡片 JSON 取回原始文本——Windows 路径含
 * `\`，markdownDiv 会将其翻倍，断言原样路径时必须先经此还原（ci-windows 曾因此两处 anchor 假红）。
 */
export function unescapeMarkdown(content: string): string {
  if (!content) return content;
  return content.replace(/\\\\/g, '\\');
}
