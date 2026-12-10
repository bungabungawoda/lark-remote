/**
 * Agent availability probe — detect whether each CLI binary is installed via a pure-Node PATH lookup (platform
 * seam `reso…
 */

import { resolveExecutable } from '../platform/command.js';
import { TtlCache } from '../common/ttl-cache.js';
import type { AgentKind } from '../agent-kinds.js';

/** Map from AgentKind to its CLI binary name. */
const BINARY_MAP: Record<AgentKind, string> = {
  claude: 'claude',
  codex: 'codex',
  opencode: 'opencode',
  pi: 'pi',
  kimi: 'kimi',
  // DSH is an HTTP-only agent (no CLI) → reported unavailable, which is
  // semantically correct for the /config availability display.
  dsh: '',
  // qoder 探测用 CN 版安装名 `qodercn`（国际版装的是 `qoder`）：探测只是
  // 可用性提示，国际版用户在 /config 会看到「未安装」排序靠后，可执行性
  // 仍由 runner 运行时的 ENOENT 友好文案兜底。
  codebuddy: 'codebuddy',
  qoder: 'qodercn',
};

const CACHE_TTL_MS = 5 * 60_000;

/** Module-level cache, survives across calls within the process. */
const cache = new TtlCache<AgentKind, boolean>(CACHE_TTL_MS);

/**
 * Probe a single agent's availability (pure PATH lookup; dsh has no CLI binary and is always unavailable here).
 */
async function probeOne(kind: AgentKind): Promise<boolean> {
  const binary = BINARY_MAP[kind];
  if (!binary) return false;
  // resolveExecutable 纯 Node PATH 查找（win32 PATH×PATHEXT），命中即可用。
  return resolveExecutable(binary) !== null;
}

/** Probe a single agent, using cache when fresh. */
export async function probeAgentAvailability(kind: AgentKind): Promise<boolean> {
  const cached = cache.get(kind);
  if (cached !== undefined) return cached;

  const ok = await probeOne(kind);
  cache.set(kind, ok);
  return ok;
}

/** Probe all agents concurrently. */
export async function probeAllAgents(): Promise<Map<AgentKind, boolean>> {
  // Skip agents with no CLI binary (DSH is HTTP-only, binary === ''): the
  // probe / availability display only covers spawn-able agents.
  const kinds = Object.keys(BINARY_MAP).filter(
    (k) => BINARY_MAP[k as AgentKind] !== '',
  ) as AgentKind[];
  const entries = await Promise.all(
    kinds.map(async (k) => [k, await probeAgentAvailability(k)] as const),
  );
  return new Map(entries);
}

/**
 * Synchronous cache read — returns cached availability if fresh, or `undefined` if no fresh cache entry exists.
 */
export function getCachedAvailability(kind: AgentKind): boolean | undefined {
  return cache.get(kind);
}

/** Clear all cache entries. Exported for test use only (cache auto-expires via TTL). */
export function _clearCacheForTest(): void {
  cache.clear();
}
