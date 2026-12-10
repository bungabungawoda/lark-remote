/** Shared pagination / truncation helpers for agent session readers. */

/** Default page size for listSessions. */
export const DEFAULT_LIST_LIMIT = 20;

/** Paginate a (already-ordered) full item list by offset + limit. */
export function paginate<T>(
  items: T[],
  opts: { limit?: number; offset?: number },
): {
  items: T[];
  total: number;
} {
  const limit = opts.limit ?? DEFAULT_LIST_LIMIT;
  const offset = Math.max(0, opts.offset ?? 0);
  return { items: items.slice(offset, offset + limit), total: items.length };
}

/**
 * Apply the maxEvents tail-cap shared by readSessionContent: keep the LAST N events; maxEvents <= 0 returns []
 * (guards th…
 */
export function capEvents<T>(events: T[], maxEvents?: number): T[] {
  if (maxEvents === undefined || maxEvents > events.length) return events;
  if (maxEvents <= 0) return [];
  return events.slice(-maxEvents);
}
