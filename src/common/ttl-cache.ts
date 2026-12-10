/** Generic TTL + bounded LRU cache. */
export class TtlCache<K, V> {
  private map = new Map<K, { at: number; value: V }>();

  constructor(
    private readonly ttlMs: number,
    private readonly maxEntries?: number,
  ) {}

  /** Return the fresh value for `key` (refreshing LRU order), or undefined. */
  get(key: K): V | undefined {
    const entry = this.map.get(key);
    if (!entry) return undefined;
    if (Date.now() - entry.at >= this.ttlMs) {
      this.map.delete(key);
      return undefined;
    }
    // LRU refresh: re-insert to move to the tail of iteration order.
    this.map.delete(key);
    this.map.set(key, entry);
    return entry.value;
  }

  set(key: K, value: V): void {
    this.map.delete(key);
    this.map.set(key, { at: Date.now(), value });
    if (this.maxEntries !== undefined) {
      while (this.map.size > this.maxEntries) {
        const oldest = this.map.keys().next().value;
        if (oldest === undefined) break;
        this.map.delete(oldest);
      }
    }
  }

  clear(): void {
    this.map.clear();
  }
}
