/** Codex token usage normalized across rollout JSONL (snake_case) and app-server (camelCase). */
export interface CodexTokenUsage {
  input: number;
  cached: number;
  output: number;
  total: number;
}

/** 上下文窗口哨兵：分量全 0、total 非 0（codex 会写成 model_context_window）。 */
export function isContextWindowSentinel(usage: CodexTokenUsage): boolean {
  return usage.input === 0 && usage.cached === 0 && usage.output === 0 && usage.total > 0;
}

export function sameCodexUsage(a: CodexTokenUsage, b: CodexTokenUsage): boolean {
  return (
    a.input === b.input && a.cached === b.cached && a.output === b.output && a.total === b.total
  );
}

/** ccusage 口径：input 为未命中缓存的输入，cached 钳位到 input。 */
export function splitCachedInput(usage: CodexTokenUsage): { input: number; cached: number } {
  const cached = Math.min(usage.cached, usage.input);
  return { input: usage.input - cached, cached };
}
