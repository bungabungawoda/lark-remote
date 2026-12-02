/**
 * Config diff / nested-value helpers. Pure functions — no router state.
 */
import type { AppConfig } from '../config/index.js';

/** 对比原始 config 与 pendingConfig，返回变化的 key→string 映射 */
export function diffConfig(
  original: AppConfig,
  pending: AppConfig,
): Record<string, string | undefined> {
  const updates: Record<string, string | undefined> = {};
  collectDiff('', original, pending, updates);
  return updates;
}

/** 递归收集差异 */
function collectDiff(
  prefix: string,
  original: unknown,
  pending: unknown,
  result: Record<string, string | undefined>,
): void {
  if (original === pending) return;
  // 如果 pending 是对象（非 null）但 original 不是对象，
  // 把 original 当作空对象递归进入 pending 内部，
  // 避免把整个对象转成 "[object Object]" 字符串
  if (
    typeof pending === 'object' &&
    pending !== null &&
    (typeof original !== 'object' || original === null)
  ) {
    const pendObj = pending as Record<string, unknown>;
    for (const k of Object.keys(pendObj)) {
      const newKey = prefix ? `${prefix}.${k}` : k;
      collectDiff(newKey, undefined, pendObj[k], result);
    }
    return;
  }
  if (
    typeof original !== 'object' ||
    typeof pending !== 'object' ||
    original === null ||
    pending === null
  ) {
    // 叶子节点，记录差异
    const key = prefix || 'root';
    // pending 为 undefined 表示键被删除，必须保留 undefined 语义，
    // 不能 String(pending) 成 "undefined"
    result[key] = pending === undefined ? undefined : String(pending);
    return;
  }
  // 两者都是对象，递归比较
  const origObj = original as Record<string, unknown>;
  const pendObj = pending as Record<string, unknown>;
  const allKeys = new Set([...Object.keys(origObj), ...Object.keys(pendObj)]);
  for (const k of allKeys) {
    const newKey = prefix ? `${prefix}.${k}` : k;
    collectDiff(newKey, origObj[k], pendObj[k], result);
  }
}
