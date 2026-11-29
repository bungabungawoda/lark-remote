/**
 * Internal ACP surface. Not user-facing.
 *
 * The bridge consumes only `getAdvertisedCommands` for slash-command whitelist
 * forwarding. Client-initiated lifecycle methods are not implemented: they need
 * an explicit product decision before they get a caller.
 */
import type { AvailableCommand } from './common/acp/protocol-types.js';

export interface AcpOps {
  getAdvertisedCommands(): readonly AvailableCommand[];
}

/** Structural check used by the bridge; false for non-ACP runners. */
export function asAcpOps(runner: unknown): AcpOps | undefined {
  if (typeof runner !== 'object' || runner === null) return undefined;
  const candidate = runner as Partial<Record<keyof AcpOps, unknown>>;
  const methods: Array<keyof AcpOps> = ['getAdvertisedCommands'];
  return methods.every((method) => typeof candidate[method] === 'function')
    ? (runner as AcpOps)
    : undefined;
}
