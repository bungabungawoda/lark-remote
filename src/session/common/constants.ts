/** Session-related constants shared across agent session readers. */

/** Threshold (in milliseconds) after which a session is considered inactive. */
export const STALE_MS = 60 * 60 * 1000;

/** A session file is stale (cannot be from a running process) when its timestamp is older than STALE_MS. */
export function isStale(timestampMs: number, now: number = Date.now()): boolean {
  return now - timestampMs > STALE_MS;
}
