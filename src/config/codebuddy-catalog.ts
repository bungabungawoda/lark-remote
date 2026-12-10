/** CodeBuddy 目录探针（一次性 `codebuddy --acp` 会话）。 — 见 design.md §9.27/§9.29。 */

import type { ChildProcess } from 'node:child_process';
import readline from 'node:readline';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { mergeProcessEnv, spawnProcess, useDetachedProcessGroup } from '../platform/spawn.js';
import { createTerminator, type Terminator } from '../platform/terminator.js';
import { getLogger } from '../logger/index.js';
import { CODEBUDDY_CLIENT_CAPABILITIES } from '../acp-protocol.js';
import { readCodebuddyAccountModel } from './codebuddy-model-state.js';

/** 目录里的一个模型（真机形状：modelId/name/_meta.maxInputTokens/effortOptions）。 */
interface CodebuddyCatalogModel {
  id: string;
  name: string;
  maxInputTokens?: number;
  /** 该模型支持的推理档位（value 清单；空 = 不限制/不支持档位选择）。 */
  efforts: string[];
  /** 积分费率倍率（真机形状 "x0.29 credits"；hy4free 为 "x0.00 credits"）。 */
  credits?: string;
}

/** session/new 下发的配置面子集（桥接关心的两张表）。 */
interface CodebuddyCatalog {
  models: CodebuddyCatalogModel[];
  currentModelId?: string;
  thoughtLevels: Array<{ value: string; name: string }>;
}

/** thought_level 兜底清单（真机 2.142.0 观测值；catalog 不可用时用）。 */
export const THOUGHT_LEVEL_FALLBACK: ReadonlyArray<{ value: string; name: string }> = [
  { value: 'enabled', name: 'On（默认）' },
  { value: 'disabled', name: 'Off' },
  { value: 'minimal', name: 'Minimal' },
  { value: 'low', name: 'Low' },
  { value: 'medium', name: 'Medium' },
  { value: 'high', name: 'High' },
  { value: 'xhigh', name: 'X-High' },
  { value: 'max', name: 'Max' },
];

const CATALOG_CACHE_TTL_MS = 5 * 60_000;
const PROBE_TIMEOUT_MS = 30_000;

/** 探针与 runner 共用；`--port 0` 避开 50403 被其它实例占用。 */
export const CODEBUDDY_ACP_ARGS = ['--acp', '--serve', '--port', '0'] as const;

/** 区域取值（CODEBUDDY_INTERNET_ENVIRONMENT 的两种口径）。 */
const CODEBUDDY_REGIONS = ['internal', 'external'] as const;
type CodebuddyRegion = (typeof CODEBUDDY_REGIONS)[number];
const REGION_ENV_KEY = 'CODEBUDDY_INTERNET_ENVIRONMENT';
const PRODUCT_CONFIG_PATH_KEY = 'ACC_PRODUCT_CONFIG_PATH';
const PRODUCT_CONFIG_INLINE_KEYS = [
  'ACC_PRODUCT_CONFIG_V3',
  'ACC_PRODUCT_CONFIG_V2',
  'ACC_PRODUCT_CONFIG',
] as const;

/** 宿主/V3 已声明的区域（不 spawn、不联网）。 */
type CodebuddyRegionSource = 'v3-config' | 'host-env' | 'workbuddy-cache';
interface CodebuddyRegionSignal {
  region: CodebuddyRegion;
  source: CodebuddyRegionSource;
}

/** 区域取值只认 internal / external；ioa 等其它口径不接管。 */
function normalizeRegion(value: unknown): CodebuddyRegion | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase();
  return normalized === 'internal' || normalized === 'external' ? normalized : null;
}

/** endpoint 域名 → 区域（包内 product.json 的 internalDomain / externalDomain 口径）。 */
function regionFromEndpoint(value: unknown): CodebuddyRegion | null {
  if (typeof value !== 'string' || !value) return null;
  let host: string;
  try {
    host = new URL(value).hostname.toLowerCase();
  } catch {
    return null;
  }
  if (isHostOrSubdomain(host, 'codebuddy.ai') || isHostOrSubdomain(host, 'workbuddy.ai')) {
    return 'external';
  }
  if (
    host.endsWith('.cn') ||
    host === 'copilot.tencent.com' ||
    host.endsWith('.copilot.tencent.com')
  ) {
    return 'internal';
  }
  return null;
}

function isHostOrSubdomain(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`);
}

/** networkEnvironment → NetworkFailover.region → endpoint 域名；读不出返回 null。 */
export function regionFromProductConfig(config: unknown): CodebuddyRegion | null {
  if (!config || typeof config !== 'object') return null;
  const rec = config as Record<string, unknown>;
  const declared = normalizeRegion(rec.networkEnvironment);
  if (declared) return declared;
  const failover = rec.productFeaturesConfig as
    { NetworkFailover?: { region?: unknown } } | undefined;
  const failoverRegion = failover?.NetworkFailover?.region;
  if (typeof failoverRegion === 'string' && failoverRegion.trim().toLowerCase().startsWith('cn-')) {
    return 'internal';
  }
  return regionFromEndpoint(rec.endpoint) ?? regionFromEndpoint(rec.stagingEndpoint);
}

function parseProductConfig(text: string): CodebuddyRegion | null {
  try {
    return regionFromProductConfig(JSON.parse(text) as unknown);
  } catch {
    return null; // 配置不可读 / 非 JSON：不猜
  }
}

/** V3 优先于 env（CLI 的 EnvProductProvider 优先级更高）；无信号返回 null。 */
export function readHostCodebuddyRegion(
  env: NodeJS.ProcessEnv = process.env,
): CodebuddyRegionSignal | null {
  let v3Region: CodebuddyRegion | null = null;
  const configPath = env[PRODUCT_CONFIG_PATH_KEY];
  if (configPath) {
    try {
      v3Region = parseProductConfig(fs.readFileSync(configPath, 'utf-8'));
    } catch {
      // 文件不存在 / 不可读：退回内联 env
    }
  }
  if (!v3Region) {
    for (const key of PRODUCT_CONFIG_INLINE_KEYS) {
      const raw = env[key];
      if (!raw) continue;
      v3Region = parseProductConfig(raw);
      if (v3Region) break;
    }
  }

  const hostRegion = normalizeRegion(env[REGION_ENV_KEY]);
  if (v3Region) {
    if (hostRegion && hostRegion !== v3Region) {
      getLogger().warn(
        `[codebuddy-catalog] V3 product config declares ${v3Region} but ${REGION_ENV_KEY}=${hostRegion}; using V3`,
      );
    }
    return { region: v3Region, source: 'v3-config' };
  }
  return hostRegion ? { region: hostRegion, source: 'host-env' } : null;
}

/** WorkBuddy 桌面端 V3 缓存目录；不存在返回 null。 */
export function defaultCodebuddyProductConfigCacheDir(): string | null {
  try {
    const dir = path.join(os.homedir(), '.workbuddy', 'cache');
    return fs.statSync(dir).isDirectory() ? dir : null;
  } catch {
    return null;
  }
}

/** 按 mtime 最多看 3 个缓存文件；纯本地读。 */
export function readCodebuddyProductConfigCacheRegion(
  cacheDir: string | null | undefined,
): CodebuddyRegionSignal | null {
  if (!cacheDir) return null;
  let names: string[];
  try {
    names = fs.readdirSync(cacheDir);
  } catch {
    return null;
  }
  const candidates: Array<{ file: string; mtime: number }> = [];
  for (const name of names) {
    if (!/^acc-product-config-v3-.*\.json$/.test(name)) continue;
    const file = path.join(cacheDir, name);
    try {
      candidates.push({ file, mtime: fs.statSync(file).mtimeMs });
    } catch {
      // 读取中被清理：跳过
    }
  }
  candidates.sort((a, b) => b.mtime - a.mtime);
  for (const { file } of candidates.slice(0, 3)) {
    try {
      const region = regionFromProductConfig(JSON.parse(fs.readFileSync(file, 'utf-8')));
      if (region) return { region, source: 'workbuddy-cache' };
    } catch {
      // 非 JSON / 半截文件：看下一个
    }
  }
  return null;
}

/** 只在显式 env 未配置时接管；401/重判会清掉。进程内只判一次。 */
let detectedRegion: CodebuddyRegion | null = null;
let regionDetectionInFlight: Promise<CodebuddyRegion | null> | null = null;

/** 开跑前等待区域判定的上限：超时就先用宿主 env 开跑，不把用户堵在启动上。 */
const REGION_DETECT_WAIT_MS = 8_000;
/** 401 后自动重判的冷却：上游持续 401 时不反复 spawn 探针。 */
const REGION_REDETECT_COOLDOWN_MS = 30_000;
let lastRegionRedetectAt = 0;
/** 判定失败后的退避，避免每条消息都白等一次 8s 探测。 */
const REGION_DETECT_FAILURE_BACKOFF_MS = 60_000;
let lastRegionDetectFailureAt = 0;

/** 探针 env override（与 runner 侧 `agents.codebuddy.env` 同口径）。 */
type CodebuddyCatalogEnv = Record<string, string | undefined>;

/** 只编码显式 env override；登录态走 settings.json 指纹与 401 invalidation。 */
function envIdentityKey(env: CodebuddyCatalogEnv): string {
  return JSON.stringify(
    Object.entries(env)
      .filter(([, value]) => value !== undefined)
      .sort(([a], [b]) => a.localeCompare(b)),
  );
}

let catalogCache: {
  result: CodebuddyCatalog | null;
  timestamp: number;
  envKey: string;
  /** 探测时的账号指纹；变化说明登录态/账号被外部改过，缓存立即失效。 */
  accountKey: string | null;
} | null = null;
/** 正在跑的目录探针（并发点火复用，见 refreshCodebuddyCatalog）。 */
let catalogRefreshInFlight: {
  envKey: string;
  promise: Promise<CodebuddyCatalog | null>;
} | null = null;
/** invalidation 代际：失效后才结算的探针不得把它探测到的旧目录写回缓存。 */
let catalogEpoch = 0;

/** 清缓存并 bump 代际，让在途探针结果作废。 */
export function invalidateCodebuddyCatalogCache(): void {
  catalogCache = null;
  catalogEpoch++;
}

/** 同步读上次成功目录；过期不影响可读性，后台刷新。 */
export function loadCodebuddyCatalog(): CodebuddyCatalog | null {
  return catalogCache?.result ?? null;
}

/** 测试边界排空在途探针，避免后台判定串到下一用例。 */
export async function _drainCodebuddyProbesForTest(): Promise<void> {
  for (let i = 0; i < 8; i++) {
    const pending: Promise<unknown>[] = [];
    if (catalogRefreshInFlight) pending.push(catalogRefreshInFlight.promise);
    if (regionDetectionInFlight) pending.push(regionDetectionInFlight);
    if (pending.length === 0) return;
    await Promise.allSettled(pending);
  }
}

interface CatalogModelInput {
  modelId?: unknown;
  name?: unknown;
  _meta?: {
    maxInputTokens?: unknown;
    effortOptions?: Array<{ value?: unknown }>;
    credits?: unknown;
  };
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined;
}

function numberOrUndefined(value: unknown): number | undefined {
  return typeof value === 'number' ? value : undefined;
}

function effortsFrom(options: Array<{ value?: unknown }> | undefined): string[] {
  const efforts: string[] = [];
  for (const option of options ?? []) {
    const value = nonEmptyString(option?.value);
    if (value !== undefined) efforts.push(value);
  }
  return efforts;
}

/** 单条目录记录 → 模型（字段类型不符时该字段缺席，坏条目整体跳过）。 */
function parseCatalogModel(item: unknown): CodebuddyCatalogModel | undefined {
  if (!item || typeof item !== 'object') return undefined;
  const m = item as CatalogModelInput;
  const id = nonEmptyString(m.modelId);
  if (id === undefined) return undefined;
  const meta = m._meta ?? {};
  const model: CodebuddyCatalogModel = {
    id,
    name: nonEmptyString(m.name) ?? id,
    efforts: effortsFrom(meta.effortOptions),
  };
  const maxInputTokens = numberOrUndefined(meta.maxInputTokens);
  if (maxInputTokens !== undefined) model.maxInputTokens = maxInputTokens;
  const credits = nonEmptyString(meta.credits);
  if (credits !== undefined) model.credits = credits;
  return model;
}

/** availableModels[] → 模型清单（跳过坏条目）。 */
function parseCatalogModels(available: unknown[]): CodebuddyCatalogModel[] {
  const models: CodebuddyCatalogModel[] = [];
  for (const item of available) {
    const model = parseCatalogModel(item);
    if (model !== undefined) models.push(model);
  }
  return models;
}

function currentModelIdPatch(
  models: { currentModelId?: unknown } | undefined,
): Pick<CodebuddyCatalog, 'currentModelId'> {
  const id = models?.currentModelId;
  return typeof id === 'string' ? { currentModelId: id } : {};
}

/** configOptions[] → thought_level 的 {value,name} 清单（无该选项 → 空）。 */
function parseThoughtLevels(
  configOptions: Array<Record<string, unknown>>,
): Array<{ value: string; name: string }> {
  const thoughtOption = configOptions.find((o) => o?.id === 'thought_level');
  const options = thoughtOption?.options as Array<{ value?: unknown; name?: unknown }> | undefined;
  return (options ?? [])
    .filter((o) => typeof o?.value === 'string')
    .map((o) => ({
      value: o.value as string,
      name: typeof o.name === 'string' ? o.name : (o.value as string),
    }));
}

/** session/new 响应 → 目录（纯函数，fixture 可单测）。结构不符 → null。 */
export function mapCatalogResponse(result: unknown): CodebuddyCatalog | null {
  if (!result || typeof result !== 'object') return null;
  const rec = result as {
    models?: { availableModels?: unknown[]; currentModelId?: unknown };
    configOptions?: Array<Record<string, unknown>>;
  };
  const available = rec.models?.availableModels;
  if (!Array.isArray(available) || available.length === 0) return null;

  const models = parseCatalogModels(available);
  if (models.length === 0) return null;

  return {
    models,
    ...currentModelIdPatch(rec.models),
    thoughtLevels: parseThoughtLevels(rec.configOptions ?? []),
  };
}

interface ProbeProcess {
  proc: ChildProcess;
  terminator: Terminator;
  /** stderr 尾部（探针失败时唯一的事后诊断通道）。 */
  stderrSuffix: () => string;
}

/** spawn + Terminator + stderr 收集；同步异常返回 null。 */
function spawnProbeProcess(
  binary: string,
  cwd: string,
  env: CodebuddyCatalogEnv,
): ProbeProcess | null {
  let proc: ChildProcess;
  try {
    // Terminator 负责组杀；win32 .cmd 裸 kill 会留下孤儿。
    proc = spawnProcess(binary, [...CODEBUDDY_ACP_ARGS], {
      cwd,
      // 与 runner 同口径：宿主 env + agents.codebuddy.env 覆盖。
      env: mergeProcessEnv(process.env, env),
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      detached: useDetachedProcessGroup(),
    });
  } catch (err) {
    getLogger().warn(`[codebuddy-catalog] spawn failed: ${(err as Error).message}`);
    return null;
  }
  const stderrTail: string[] = [];
  proc.stderr?.on('data', (chunk: Buffer) => {
    stderrTail.push(chunk.toString());
    if (stderrTail.length > 5) stderrTail.shift();
  });
  return {
    proc,
    terminator: createTerminator({ graceMs: 2_000, agent: 'codebuddy' }),
    stderrSuffix: () =>
      stderrTail.length > 0 ? `: ${stderrTail.join('').slice(-2000).trim()}` : '',
  };
}

interface ProbeHandshakeState {
  sawInitialize: boolean;
  cwd: string;
  send: (obj: unknown) => void;
}

/** 单行 JSON-RPC → 握手推进 / 收口；done=true 时 catalog 交给 finish。 */
function handleProbeLine(
  line: string,
  state: ProbeHandshakeState,
): { done: true; catalog: CodebuddyCatalog | null } | { done: false } {
  const trimmed = line.trim();
  if (!trimmed.startsWith('{')) return { done: false };
  let msg: { id?: unknown; result?: unknown };
  try {
    msg = JSON.parse(trimmed) as { id?: unknown; result?: unknown };
  } catch {
    return { done: false }; // 非 JSON 行（日志污染）跳过
  }
  if (msg.id === 1 && !state.sawInitialize) {
    // initialize 响应到达 → 发 ACP 规范的 initialized 通知 + session/new。
    state.sawInitialize = true;
    state.send({ jsonrpc: '2.0', method: 'initialized', params: {} });
    state.send({
      jsonrpc: '2.0',
      id: 2,
      method: 'session/new',
      params: { cwd: state.cwd, mcpServers: [] },
    });
    return { done: false };
  }
  if (msg.id === 2 && msg.result) {
    return { done: true, catalog: mapCatalogResponse(msg.result) };
  }
  return { done: false };
}

/** initialize → session/new；超时/退出/解析失败返回 null。 */
async function probeOnce(
  binary: string,
  cwd: string,
  timeoutMs = PROBE_TIMEOUT_MS,
  env: CodebuddyCatalogEnv = {},
): Promise<CodebuddyCatalog | null> {
  const spawned = spawnProbeProcess(binary, cwd, env);
  if (!spawned) return null;
  const { proc, terminator, stderrSuffix } = spawned;
  const logger = getLogger();

  return new Promise<CodebuddyCatalog | null>((resolve) => {
    const timer = setTimeout(() => finish(null, 'timeout'), timeoutMs);
    let settled = false;
    const finish = (value: CodebuddyCatalog | null, reason?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void terminator
        .stop(proc, { immediate: true })
        .catch((err) => {
          // 杀探针失败可能残留进程，必须留痕。
          logger.debug(`[codebuddy-catalog] probe terminator.stop failed: ${String(err)}`);
        })
        .finally(() => {
          if (!value) {
            logger.warn(
              `[codebuddy-catalog] probe failed (${reason ?? 'stream closed'})${stderrSuffix()}`,
            );
          }
          resolve(value);
        });
    };

    // spawn 失败以异步 'error' 到达，必须监听，否则未捕获异常击穿进程。
    proc.on('error', (err) => finish(null, `spawn: ${(err as Error).message}`));

    const send = (obj: unknown) => proc.stdin?.write(`${JSON.stringify(obj)}\n`);
    const state: ProbeHandshakeState = { sawInitialize: false, cwd, send };
    // stdout 可能为 null，交给 readline 会掩盖真正的失败原因。
    if (!proc.stdout) {
      finish(null, 'spawn: no stdout');
      return;
    }
    const rl = readline.createInterface({ input: proc.stdout });
    rl.on('line', (line) => {
      const outcome = handleProbeLine(line, state);
      if (outcome.done) finish(outcome.catalog);
    });
    rl.on('close', () => finish(null));

    // 握手起点：initialize（session/new 在 id=1 响应到达后发，见 line 处理器）。
    send({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: 1,
        clientCapabilities: CODEBUDDY_CLIENT_CAPABILITIES,
      },
    });
  });
}

/** 异步刷新；同身份失败保留快照并负缓存，换身份不复用旧快照。 */
export function refreshCodebuddyCatalog(
  binary = 'codebuddy',
  timeoutMs = PROBE_TIMEOUT_MS,
  env: CodebuddyCatalogEnv = {},
  opts: { force?: boolean } = {},
): Promise<CodebuddyCatalog | null> {
  // TTL 内且指纹未变直接吃缓存；并发点火复用 in-flight。
  const envKey = envIdentityKey(env);
  const accountKey = readAccountFingerprint();
  const cached = catalogCache;
  const cacheValid =
    cached !== null &&
    cached.envKey === envKey &&
    cached.accountKey === accountKey &&
    Date.now() - cached.timestamp < CATALOG_CACHE_TTL_MS;
  if (cacheValid && !opts.force) {
    return Promise.resolve(cached.result);
  }
  if (catalogRefreshInFlight) {
    if (catalogRefreshInFlight.envKey === envKey && !opts.force) {
      return catalogRefreshInFlight.promise;
    }
    // 身份已变：等旧探针收尾再按新身份点火，避免并发 ACP server。
    return catalogRefreshInFlight.promise.then(() =>
      refreshCodebuddyCatalog(binary, timeoutMs, env, opts),
    );
  }

  const epoch = catalogEpoch;
  const promise = probeOnce(binary, os.tmpdir(), timeoutMs, env)
    .then((result) => {
      if (epoch !== catalogEpoch) {
        // 401 invalidation 发生在这次探针在途期间：结果来自旧登录态，丢弃。
        getLogger().warn('[codebuddy-catalog] discarding probe result after invalidation');
        return result;
      }
      // 只复用同一身份的 stale 快照。
      const prev = catalogCache;
      const sameIdentityStale =
        prev && prev.envKey === envKey && prev.accountKey === accountKey ? prev.result : null;
      catalogCache = {
        result: result ?? sameIdentityStale,
        timestamp: Date.now(),
        envKey,
        accountKey,
      };
      if (!result) {
        getLogger().warn(
          '[codebuddy-catalog] probe unavailable, keeping last known catalog if any',
        );
      }
      return result;
    })
    .finally(() => {
      catalogRefreshInFlight = null;
    });
  catalogRefreshInFlight = { envKey, promise };
  return promise;
}

/** fire-and-forget 预热；env 必须与 runner 同源。 */
function warmCodebuddyCatalogCache(env: CodebuddyCatalogEnv = {}, binary = 'codebuddy'): void {
  void refreshCodebuddyCatalog(binary, PROBE_TIMEOUT_MS, env).catch(() => {});
}

/** settings.json mtime+size；变化 = 账号被外部改过。只 stat，不读内容。 */
function readAccountFingerprint(): string | null {
  try {
    const st = fs.statSync(path.join(os.homedir(), '.codebuddy', 'settings.json'));
    return `${st.mtimeMs}:${st.size}`;
  } catch {
    return null;
  }
}

export interface RegionProbeResult {
  region: CodebuddyRegion;
  catalog: CodebuddyCatalog | null;
}

/** 单边有目录选它；两边都有则按账号当前模型唯一匹配，否则 null（不猜）。 */
export function pickWinningRegion(
  probes: RegionProbeResult[],
  accountModel?: string,
): RegionProbeResult | null {
  const valid = probes.filter((p) => p.catalog && p.catalog.models.length > 0);
  if (valid.length === 0) return null;
  if (valid.length === 1) return valid[0];
  if (accountModel) {
    const exact = valid.filter((p) => p.catalog!.currentModelId === accountModel);
    if (exact.length === 1) return exact[0];
    const contains = valid.filter((p) => p.catalog!.models.some((m) => m.id === accountModel));
    if (contains.length === 1) return contains[0];
  }
  return null;
}

/** 探测胜出后把目录写回缓存（同身份 envKey），避免再 spawn 一次探针。 */
function primeCodebuddyCatalog(catalog: CodebuddyCatalog, env: CodebuddyCatalogEnv): void {
  catalogCache = {
    result: catalog,
    timestamp: Date.now(),
    envKey: envIdentityKey(env),
    accountKey: readAccountFingerprint(),
  };
}

export function getDetectedCodebuddyRegion(): CodebuddyRegion | null {
  return detectedRegion;
}

/** 显式 env 优先，否则叠加自动判定区域；runner/探针/预热统一走这里。 */
export function resolveCodebuddyEnv(env: CodebuddyCatalogEnv = {}): CodebuddyCatalogEnv {
  if (env[REGION_ENV_KEY] !== undefined || !detectedRegion) return env;
  return { ...env, [REGION_ENV_KEY]: detectedRegion };
}

/** 清掉自动判定结果（上游 401 后让下一条消息重新判定）。 */
export function invalidateCodebuddyRegion(): void {
  detectedRegion = null;
  // 401 后的重判必须能立刻生效，不受失败退避影响。
  lastRegionDetectFailureAt = 0;
}

/** 开跑前等待区域判定；超时/失败放行，不堵启动。 */
export async function ensureCodebuddyRegion(
  env: CodebuddyCatalogEnv = {},
  opts: { waitMs?: number; binary?: string; hostProductConfigCacheDir?: string | null } = {},
): Promise<CodebuddyRegion | null> {
  if (env[REGION_ENV_KEY] !== undefined) return null;
  if (detectedRegion) return detectedRegion;
  // 上一轮判定失败/超时且还在退避窗口内：直接放行，别再堵一次。
  if (Date.now() - lastRegionDetectFailureAt < REGION_DETECT_FAILURE_BACKOFF_MS) return null;
  const waitMs = opts.waitMs ?? REGION_DETECT_WAIT_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), waitMs);
  });
  try {
    const result = await Promise.race([
      detectCodebuddyRegion({
        configuredEnv: env,
        binary: opts.binary,
        hostProductConfigCacheDir: opts.hostProductConfigCacheDir,
      }),
      timeout,
    ]);
    if (result === null && !detectedRegion) {
      // 这一轮没等到结论（超时或探测失败）：退避一段时间，后续消息直接放行。
      lastRegionDetectFailureAt = Date.now();
    }
    return result;
  } catch {
    lastRegionDetectFailureAt = Date.now();
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** 401 后进程内重判；冷却窗口防止反复 spawn。 */
export function scheduleCodebuddyRegionRedetect(
  env: CodebuddyCatalogEnv = {},
  opts: { binary?: string; hostProductConfigCacheDir?: string | null } = {},
): void {
  if (env[REGION_ENV_KEY] !== undefined) return;
  const now = Date.now();
  if (now - lastRegionRedetectAt < REGION_REDETECT_COOLDOWN_MS) return;
  lastRegionRedetectAt = now;
  const fire = () => {
    void detectCodebuddyRegion({
      configuredEnv: env,
      binary: opts.binary,
      hostProductConfigCacheDir: opts.hostProductConfigCacheDir,
    }).catch(() => {});
  };
  const inFlight = regionDetectionInFlight;
  if (inFlight) {
    void inFlight.finally(fire).catch(() => {});
    return;
  }
  fire();
}

interface DetectCodebuddyRegionOptions {
  binary?: string;
  timeoutMs?: number;
  configuredEnv?: CodebuddyCatalogEnv;
  accountModel?: string;
  /** 丢弃已判定结果重新判定（`/config` 发现当前区域探不通时使用）。 */
  force?: boolean;
  /** WorkBuddy V3 产品配置缓存目录（宿主区域声明的本地副本）。 */
  hostProductConfigCacheDir?: string | null;
}

/** 有宿主信号只探一次；否则双探针，无法区分时保持宿主 env。 */
export async function detectCodebuddyRegion(
  opts: DetectCodebuddyRegionOptions = {},
): Promise<CodebuddyRegion | null> {
  const configuredEnv = opts.configuredEnv ?? {};
  if (configuredEnv[REGION_ENV_KEY] !== undefined) {
    detectedRegion = null; // 显式配置优先，不接管
    return null;
  }
  if (opts.force) detectedRegion = null;
  if (detectedRegion) return detectedRegion;
  if (regionDetectionInFlight) return regionDetectionInFlight;

  const binary = opts.binary ?? 'codebuddy';
  const timeoutMs = opts.timeoutMs ?? PROBE_TIMEOUT_MS;
  const accountModel = opts.accountModel ?? readCodebuddyAccountModel();
  const epoch = catalogEpoch;

  const task = (async () => {
    // 宿主/V3 已声明区域时只探一次；没有再看 WorkBuddy 缓存。
    const hostSignal =
      readHostCodebuddyRegion() ??
      readCodebuddyProductConfigCacheRegion(opts.hostProductConfigCacheDir);
    if (hostSignal) {
      const env = { ...configuredEnv, [REGION_ENV_KEY]: hostSignal.region };
      await refreshCodebuddyCatalog(binary, timeoutMs, env);
      if (epoch !== catalogEpoch) {
        getLogger().warn('[codebuddy-catalog] region resolution superseded by invalidation');
        return null;
      }
      detectedRegion = hostSignal.region;
      lastRegionDetectFailureAt = 0;
      getLogger().info(
        `[codebuddy-catalog] region resolved from ${hostSignal.source}: ${hostSignal.region}`,
      );
      return hostSignal.region;
    }

    const probes: RegionProbeResult[] = [];
    for (const region of CODEBUDDY_REGIONS) {
      const env = { ...configuredEnv, [REGION_ENV_KEY]: region };
      probes.push({ region, catalog: await refreshCodebuddyCatalog(binary, timeoutMs, env) });
    }
    const winner = pickWinningRegion(probes, accountModel);
    if (!winner) {
      // 无法判定：进入退避，避免每条消息都等一轮无结论探针。
      lastRegionDetectFailureAt = Date.now();
      getLogger().warn(
        '[codebuddy-catalog] region detection inconclusive, keeping host environment',
      );
      return null;
    }
    if (epoch !== catalogEpoch) {
      // 401 invalidation 期间的结果作废；这不是判定失败，不进退避。
      getLogger().warn('[codebuddy-catalog] region detection superseded by invalidation');
      return null;
    }
    const winnerEnv = { ...configuredEnv, [REGION_ENV_KEY]: winner.region };
    detectedRegion = winner.region;
    lastRegionDetectFailureAt = 0;
    primeCodebuddyCatalog(winner.catalog!, winnerEnv);
    getLogger().info(`[codebuddy-catalog] region auto-detected: ${winner.region}`);
    return winner.region;
  })().finally(() => {
    regionDetectionInFlight = null;
  });
  regionDetectionInFlight = task;
  return task;
}

/** `/config` 打开时的目录刷新结果。 */
interface CodebuddyConfigRefresh {
  catalog: CodebuddyCatalog | null;
  /** 登录态/区域可能已变：调用方应丢弃持久 sessionId 与缓存 runner。 */
  identityChanged: boolean;
  region: CodebuddyRegion | null;
}

/** 打开 /config 前刷新；identityChanged 时调用方必须重置 session 与 runner。 */
export async function refreshCodebuddyCatalogForConfig(
  opts: {
    binary?: string;
    env?: CodebuddyCatalogEnv;
    timeoutMs?: number;
    hostProductConfigCacheDir?: string | null;
  } = {},
): Promise<CodebuddyConfigRefresh> {
  const configuredEnv = opts.env ?? {};
  const binary = opts.binary ?? 'codebuddy';
  const timeoutMs = opts.timeoutMs ?? PROBE_TIMEOUT_MS;
  const before = catalogCache;
  const fingerprintChanged = before !== null && before.accountKey !== readAccountFingerprint();

  let catalog = await refreshCodebuddyCatalog(
    binary,
    timeoutMs,
    resolveCodebuddyEnv(configuredEnv),
  );
  let region = getDetectedCodebuddyRegion();
  let regionSwitched = false;

  if (!catalog && configuredEnv[REGION_ENV_KEY] === undefined) {
    // 当前区域探不通：宿主信号优先重判；显式区域不接管。
    const detected = await detectCodebuddyRegion({
      configuredEnv,
      binary,
      timeoutMs,
      force: true,
      hostProductConfigCacheDir: opts.hostProductConfigCacheDir,
    });
    const fresh = detected ? loadCodebuddyCatalog() : null;
    if (detected && fresh) {
      catalog = fresh;
      region = detected;
      regionSwitched = true;
    }
  }

  return {
    catalog,
    identityChanged: fingerprintChanged || regionSwitched,
    region: region ?? null,
  };
}

/** 启动预热；binary 必须与 runner 同源。 */
export function warmCodebuddyCatalogWithRegionDetection(
  env: CodebuddyCatalogEnv = {},
  binary?: string,
  hostProductConfigCacheDir?: string | null,
): void {
  if (env[REGION_ENV_KEY] !== undefined) {
    warmCodebuddyCatalogCache(env, binary);
    return;
  }
  void detectCodebuddyRegion({ configuredEnv: env, binary, hostProductConfigCacheDir })
    .then((region) => {
      if (!region) warmCodebuddyCatalogCache(resolveCodebuddyEnv(env), binary);
    })
    .catch(() => {});
}
