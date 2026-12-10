/** Claude 模型 ID ↔ CLI alias 的双向表。 */

/** 模型 ID → alias 映射。 */
export const MODEL_ID_TO_ALIAS: Record<string, string> = {
  'claude-opus-4-8': 'opus',
  'claude-sonnet-4-6': 'sonnet',
  'claude-haiku-4-5-20250501': 'haiku',
  'claude-fable-5': 'fable',
};

/** alias → model ID 反向映射（从正向表派生，新增别名只改上面一张表）。 */
export const MODEL_ALIAS_TO_ID: Record<string, string> = Object.fromEntries(
  Object.entries(MODEL_ID_TO_ALIAS).map(([id, alias]) => [alias, id]),
);
