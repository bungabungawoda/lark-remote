/** 非直返 card action 的异步回执判定（入口层的出站侧）。 */

/** 只转发这两类；success/info/loading 由原地刷新的卡片表达。 */
const FORWARDABLE = new Set(['error', 'warning']);

/** 从 `router.handleCardAction` 的返回值里取出应异步回给用户的文本。 */
export function actionFeedbackText(res: unknown): string | undefined {
  const toast = (res as { toast?: { type?: unknown; content?: unknown } } | null | undefined)
    ?.toast;
  if (typeof toast !== 'object' || toast === null) return undefined;
  const { type, content } = toast as { type?: unknown; content?: unknown };
  if (typeof type !== 'string' || !FORWARDABLE.has(type)) return undefined;
  if (typeof content !== 'string') return undefined;
  return content.trim() || undefined;
}
