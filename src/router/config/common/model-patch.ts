/** Shared field-change patch helpers for agent config cards. */

/**
 * Build a model-reset patch when the provider field changes: if the current
 * model is not offered by the new provider (and the new provider has models),
 * patch the model to the provider's first option.
 *
 * @param modelKey     The model field to reset, e.g. 'agents.codex.model'.
 * @param currentModel The currently-configured model value (may be undefined).
 * @param newModelOptions Models offered by the newly-selected provider.
 * @returns A `{ key, value }` patch, or null when no reset is needed.
 */
export function resetModelPatch(
  modelKey: string,
  currentModel: string | undefined,
  newModelOptions: string[],
): { key: string; value: unknown } | null {
  const currentModelIsValid = newModelOptions.some((m) => m === currentModel);
  if (!currentModelIsValid && newModelOptions.length > 0) {
    return { key: modelKey, value: newModelOptions[0] };
  }
  return null;
}

/** 取档位列表的中位值（切换模型后当前档位不受支持时的兜底）。 */
export function pickMiddleValue<T>(
  values: readonly T[],
  bias: 'lower' | 'upper' = 'lower',
): T | undefined {
  if (values.length === 0) return undefined;
  const index =
    bias === 'upper' ? Math.floor(values.length / 2) : Math.floor((values.length - 1) / 2);
  return values[index];
}

/**
 * 切模型后的档位补丁：当前档位仍受支持 → null；否则取新清单中位，只有
 * 清单为空才用 `fallback`（codex/kimi/DSH 共用的 with_model 语义）。
 */
export function effortResetPatch(
  key: string,
  current: string | undefined,
  supported: readonly string[],
  fallback?: string,
  bias: 'lower' | 'upper' = 'lower',
): { key: string; value: string | undefined } | null {
  if (current && supported.includes(current)) return null;
  return { key, value: pickMiddleValue(supported, bias) ?? fallback };
}
