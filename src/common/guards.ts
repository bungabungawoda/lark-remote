/**
 * Type guards and safe value extractors for untyped (usually JSON-parsed) data coming from external sources
 * such as LSP m…
 */

/** Returns `true` when `v` is a non-null object (including arrays). */
export function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
}

/** Returns the string value when `v` is a `string`, otherwise `undefined`. */
export function stringValue(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined;
}
