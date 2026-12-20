/** CardKit 2.0 primitives. All card JSON construction goes through this module. */

import { neutralizeFeishuMarkdownTags, restoreFeishuMarkdownTags } from './markdown-neutralize.js';

export type PanelBorder = 'grey' | 'red' | 'blue' | 'green' | 'orange';

export interface CardDocumentOptions {
  template?: string;
  title: string;
  elements: object[];
  updateMulti?: boolean;
}

export interface CardButtonOptions {
  type?: 'primary' | 'default' | 'danger';
  size?: 'small' | 'medium' | 'large';
  width?: string;
  disabled?: boolean;
}

export interface CardInputOptions {
  name: string;
  placeholder: string;
  action: Record<string, unknown>;
  defaultValue?: string;
  maxLength?: number;
}

export interface CardSelectOption {
  text: string;
  value: string;
}

export interface CardSelectOptions {
  placeholder: string;
  options: CardSelectOption[];
  action: Record<string, unknown>;
  initialOption?: string;
}

export interface CardColumn {
  width?: 'auto' | 'weighted';
  weight?: number;
  verticalAlign?: 'top' | 'center' | 'bottom';
  elements: object[];
}

export interface CollapsiblePanelOptions {
  title: string;
  expanded: boolean;
  elements: object[];
  border?: PanelBorder;
}

export function escapeMarkdown(content: string): string {
  return content ? neutralizeFeishuMarkdownTags(content).replace(/\\/g, '\\\\') : content;
}

export function unescapeMarkdown(content: string): string {
  return content ? restoreFeishuMarkdownTags(content.replace(/\\\\/g, '\\')) : content;
}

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

export function plainTextDiv(content: string): object {
  return { tag: 'div', text: { tag: 'plain_text', content } };
}

export function divider(): object {
  return { tag: 'hr' };
}

export function cardDocument(opts: CardDocumentOptions): object {
  return {
    schema: '2.0',
    config: {
      wide_screen_mode: true,
      ...(opts.updateMulti ? { update_multi: true } : {}),
    },
    header: {
      ...(opts.template ? { template: opts.template } : {}),
      title: { tag: 'plain_text', content: opts.title },
    },
    body: { elements: opts.elements },
  };
}

export function cardButton(
  text: string,
  value: Record<string, unknown>,
  opts: CardButtonOptions = {},
): object {
  return {
    tag: 'button',
    text: { tag: 'plain_text', content: text },
    ...(opts.type ? { type: opts.type } : {}),
    ...(opts.size ? { size: opts.size } : {}),
    ...(opts.width ? { width: opts.width } : {}),
    ...(opts.disabled !== undefined ? { disabled: opts.disabled } : {}),
    behaviors: [{ type: 'callback', value }],
  };
}

export function input(opts: CardInputOptions): object {
  return {
    tag: 'input',
    name: opts.name,
    placeholder: { tag: 'plain_text', content: opts.placeholder },
    ...(opts.defaultValue !== undefined ? { default_value: opts.defaultValue } : {}),
    ...(opts.maxLength !== undefined ? { max_length: opts.maxLength } : {}),
    behaviors: [{ type: 'callback', value: opts.action }],
  };
}

export function selectStatic(opts: CardSelectOptions): object {
  return {
    tag: 'select_static',
    placeholder: { tag: 'plain_text', content: opts.placeholder },
    options: opts.options.map((option) => ({
      text: { tag: 'plain_text', content: option.text },
      value: option.value,
    })),
    initial_option: opts.initialOption,
    behaviors: [{ type: 'callback', value: opts.action }],
  };
}

export function column(opts: CardColumn): object {
  return {
    tag: 'column',
    ...(opts.width ? { width: opts.width } : {}),
    ...(opts.weight !== undefined ? { weight: opts.weight } : {}),
    ...(opts.verticalAlign ? { vertical_align: opts.verticalAlign } : {}),
    elements: opts.elements,
  };
}

export function columnSet(columns: CardColumn[], flexMode?: string): object {
  return {
    tag: 'column_set',
    ...(flexMode ? { flex_mode: flexMode } : {}),
    columns: columns.map((col) => column(col)),
  };
}

export function autoColumns(elements: object[]): CardColumn[] {
  return elements.map((element) => ({ width: 'auto', elements: [element] }));
}

export function collapsiblePanel(opts: CollapsiblePanelOptions): object {
  return {
    tag: 'collapsible_panel',
    expanded: opts.expanded,
    header: {
      // 面板标题也是 markdown 组件：模型/命令里的 `<link`、`<at` 同样会让整卡失败。
      title: { tag: 'markdown', content: neutralizeFeishuMarkdownTags(opts.title) },
      vertical_align: 'center',
      icon: {
        tag: 'standard_icon',
        token: 'down-small-ccm_outlined',
        size: '16px 16px',
      },
      icon_position: 'follow_text',
      icon_expanded_angle: -180,
    },
    border: { color: opts.border ?? 'grey', corner_radius: '5px' },
    vertical_spacing: '8px',
    padding: '8px 8px 8px 8px',
    elements: opts.elements,
  };
}

export function collapsibleMarkdownPanel(opts: {
  title: string;
  expanded: boolean;
  content: string;
  border?: PanelBorder;
  textSize?: string;
}): object {
  return collapsiblePanel({
    title: opts.title,
    expanded: opts.expanded,
    border: opts.border,
    elements: [markdownDiv(opts.content, opts.textSize)],
  });
}
