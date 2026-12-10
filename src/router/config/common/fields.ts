import type { ConfigField, SelectOption } from '../types.js';

/** `/config` 卡字段构造器：三种控件形态各一个，避免每个 builder 重复展开对象字面量。 */
export function selectField(
  key: string,
  label: string,
  options: readonly (string | SelectOption)[],
  currentValue?: string,
): ConfigField {
  return { key, label, type: 'select', options, currentValue };
}

export function inputField(key: string, label: string, currentValue?: string): ConfigField {
  return { key, label, type: 'input', currentValue };
}

export function noteField(key: string, label: string): ConfigField {
  return { key, label, type: 'note' };
}
