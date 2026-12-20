import https from 'node:https';
import http from 'node:http';
import fs from 'node:fs';
import { getVersion } from '../config/dir.js';
import { getLogger } from '../logger/index.js';
import { atomicWrite } from '../persistence/atomic-write.js';

/** Cache TTL for version check results (1 hour). */
export const CACHE_TTL_MS = 60 * 60 * 1000;

/** Default npm registry endpoint for latest version query. */
const DEFAULT_REGISTRY_URL = 'https://registry.npmjs.org/lark-remote/latest';

/** Cache file schema. */
export interface UpdateCache {
  latestVersion: string;
  checkedAt: string; // ISO timestamp
}

/** Result of a version check. */
export interface VersionCheckResult {
  current: string;
  latest: string;
}

interface SemVer {
  core: [number, number, number];
  prerelease: string[];
}

function parseSemVer(value: string): SemVer | null {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(
    value.trim(),
  );
  if (!match) return null;
  const nums = [match[1], match[2], match[3]].map(Number);
  if (nums.some((n) => !Number.isSafeInteger(n) || n < 0)) return null;
  return {
    core: nums as [number, number, number],
    prerelease: match[4] ? match[4].split('.') : [],
  };
}

/** semver 预发布优先级：release > prerelease；数字段按数值，纯数字低于字母数字段。 */
function comparePrerelease(current: string[], latest: string[]): -1 | 0 | 1 {
  if (current.length === 0 && latest.length === 0) return 0;
  if (current.length === 0) return -1;
  if (latest.length === 0) return 1;
  for (let i = 0; i < Math.max(current.length, latest.length); i++) {
    if (i >= current.length) return 1;
    if (i >= latest.length) return -1;
    const c = current[i];
    const l = latest[i];
    const cNumeric = /^\d+$/.test(c);
    const lNumeric = /^\d+$/.test(l);
    if (cNumeric && lNumeric) {
      const diff = Number(l) - Number(c);
      if (diff !== 0) return diff > 0 ? 1 : -1;
    } else if (cNumeric !== lNumeric) {
      return lNumeric ? -1 : 1;
    } else if (c !== l) {
      return l > c ? 1 : -1;
    }
  }
  return 0;
}

/** Compare two semver strings (major.minor.patch[-prerelease][+build]). */
export function compareVersions(current: string, latest: string): -1 | 0 | 1 | null {
  const c = parseSemVer(current);
  const l = parseSemVer(latest);
  if (!c || !l) return null;

  for (let i = 0; i < 3; i++) {
    if (l.core[i] > c.core[i]) return 1;
    if (l.core[i] < c.core[i]) return -1;
  }
  return comparePrerelease(c.prerelease, l.prerelease);
}

/** Fetch the latest version from npm registry. */
function fetchLatestVersion(registryUrl: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const mod = registryUrl.startsWith('https') ? https : http;
    const req = mod.get(registryUrl, { timeout: 10_000 }, (res) => {
      if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        // Follow one redirect
        fetchLatestVersion(res.headers.location).then(resolve, reject);
        return;
      }
      if (res.statusCode !== 200) {
        reject(new Error(`npm registry returned status ${res.statusCode}`));
        return;
      }
      let data = '';
      res.on('data', (chunk: Buffer) => {
        data += chunk.toString();
      });
      res.on('end', () => {
        try {
          const parsed = JSON.parse(data) as { version?: string };
          if (!parsed.version) {
            reject(new Error('npm registry response missing version field'));
            return;
          }
          resolve(parsed.version);
        } catch (err) {
          reject(new Error(`npm registry response parse error: ${(err as Error).message}`));
        }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('npm registry request timed out'));
    });
  });
}

/** Read cached version check result. */
function readCache(cachePath: string): UpdateCache | null {
  try {
    if (!fs.existsSync(cachePath)) return null;
    const raw = fs.readFileSync(cachePath, 'utf8');
    const cached = JSON.parse(raw) as UpdateCache;
    if (!cached.latestVersion || !cached.checkedAt) return null;
    return cached;
  } catch (err) {
    getLogger().debug('[update] version cache unreadable, refetching:', err);
    return null;
  }
}

/** Write version check result to cache file. */
function writeCache(cachePath: string, latestVersion: string): void {
  try {
    const cache: UpdateCache = {
      latestVersion,
      checkedAt: new Date().toISOString(),
    };
    atomicWrite(cachePath, JSON.stringify(cache), 'utf8');
  } catch (err) {
    getLogger().warn(`[update] failed to write cache: ${(err as Error).message}`);
  }
}

/**
 * Check the latest available version of lark-remote.
 * Uses a local cache file with 1-hour TTL to avoid frequent network requests.
 *
 * @param opts.cachePath - Path to cache file (default: <configDir>/update-cache.json)
 * @param opts.bypassCache - If true, always fetch from registry
 * @param opts.registryUrl - Override registry URL (for testing)
 */
export async function checkLatestVersion(opts?: {
  cachePath?: string;
  bypassCache?: boolean;
  registryUrl?: string;
}): Promise<VersionCheckResult> {
  const current = getVersion();
  const registryUrl = opts?.registryUrl ?? DEFAULT_REGISTRY_URL;
  const cachePath = opts?.cachePath;

  // Try cache first (unless bypassed)
  if (cachePath && !opts?.bypassCache) {
    const cached = readCache(cachePath);
    if (cached) {
      const age = Date.now() - new Date(cached.checkedAt).getTime();
      if (age < CACHE_TTL_MS) {
        getLogger().info(`[update] using cached latest version: ${cached.latestVersion}`);
        return { current, latest: cached.latestVersion };
      }
    }
  }

  // Fetch from registry
  getLogger().info(`[update] checking latest version from ${registryUrl}`);
  const latest = await fetchLatestVersion(registryUrl);

  // Update cache
  if (cachePath) {
    writeCache(cachePath, latest);
  }

  return { current, latest };
}

/** Format an update hint string for the startup notification. */
export function formatUpdateHint(current: string, latest: string): string | null {
  if (compareVersions(current, latest) !== 1) return null;
  return `📦 有新版本 ${latest} 可用（当前 ${current}），发送 /update 升级`;
}
