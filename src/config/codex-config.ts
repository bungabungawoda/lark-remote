/** Codex 目录：catalog 模式读 `model_catalog_json`，否则 openai 用 bundled；
 *  anthropic 仅在显式配置时存在。见 docs/zh/guides/codex-config.md。 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import TOML from '@iarna/toml';
import { runTextCommandAsync, runTextCommandSync } from '../platform/cli-command.js';
import { SyncCatalog } from './catalog-cache.js';
import {
  cachedEndpointModels,
  warmEndpointModels,
  forceEndpointModels,
  type EndpointModelsTarget,
} from './endpoint-models.js';

/** codex CLI 名（cross-spawn 负责 win32 .cmd 垫片解析）。 */
const CODEX_BINARY = 'codex';

/** codex CLI 调用超时 / 输出上限（同步与异步路径一致）。 */
const CODEX_TIMEOUT_MS = 8_000;
const CODEX_MAX_BUFFER = 4 * 1024 * 1024;

/** 探测调用的边界（共用实现见 platform/cli-command）。 */
const CODEX_COMMAND = {
  label: 'codex',
  timeoutMs: CODEX_TIMEOUT_MS,
  maxBuffer: CODEX_MAX_BUFFER,
} as const;

/** codexHome 参数 > $CODEX_HOME > ~/.codex；空串按未设置处理。 */
export function resolveCodexHome(codexHome?: string): string {
  return codexHome?.trim() || process.env.CODEX_HOME?.trim() || path.join(os.homedir(), '.codex');
}

interface CodexConfigResult {
  currentModel: string;
  currentProvider: string;
  providerNames: string[];
  /** provider -> env_key（如 openai -> OPENAI_API_KEY） */
  providerEnvKeys: Record<string, string>;
  /** provider -> models：custom 读 config.toml，openai 用 bundled 全量，
   *  anthropic 只留 'claude-*'。 */
  providerModels: Record<string, string[]>;
  modelOptions: (provider?: string) => string[];
}

/** 与 codex 内置 provider 对齐；anthropic 非内置，未显式配置时不得虚构。 */
const FALLBACK_PROVIDERS = ['openai'];
const FALLBACK_MODELS = ['o3', 'o4-mini', 'gpt-4o', 'gpt-4.1', 'gpt-4.1-mini', 'gpt-4.1-nano'];
/** 独立兜底表，不得混入 FALLBACK_MODELS（否则 openai 下拉会出现 claude）。 */
const ANTHROPIC_FALLBACK_MODELS = ['claude-sonnet-4-20250514', 'claude-opus-4-20250115'];

/** `codex debug models --bundled` 的模型条目。 */
export interface BundledModelInfo {
  slug: string;
  displayName: string;
  priority: number;
  supportedReasoningLevels: string[];
  /** 未声明 = undefined（codex 语义：不传 effort） */
  defaultReasoningLevel: string | undefined;
}

interface BundledModelRaw {
  slug?: unknown;
  display_name?: unknown;
  visibility?: unknown;
  supported_in_api?: unknown;
  priority?: unknown;
  supported_reasoning_levels?: unknown;
  default_reasoning_level?: unknown;
}

/** Bundled models from codex binary, 1h TTL is enough (only change on binary upgrade) */
const BUNDLED_CACHE_TTL_MS = 60 * 60 * 1000;
/** 失败/空结果负缓存 TTL：避免每次卡片构建同步阻塞最长 8s */
const NEGATIVE_CACHE_TTL_MS = 30 * 1000;
/** bundled 决定参数；SyncCatalog 按 keyOverride 适配多个 codexHome。 */
interface CodexCatalogCtx {
  bundled: boolean;
}

function codexCatalogContext(codexHome?: string): { key: string; ctx: CodexCatalogCtx } {
  const { key, bundled } = computeCodexCatalogKey(codexHome);
  return { key, ctx: { bundled } };
}

/** undefined = 未声明；'' = 已声明但不可用（不回退 bundled）；解析失败按非
 *  catalog。 */
const TOML_PARSE_FAILED_SENTINEL = '\u0000toml-parse-failed';

function readModelCatalogJsonPath(codexHome: string): string | undefined {
  const configFile = path.join(codexHome, 'config.toml');
  if (!fs.existsSync(configFile)) return undefined;
  try {
    const parsed = TOML.parse(fs.readFileSync(configFile, 'utf-8')) as Record<string, unknown>;
    const raw = parsed.model_catalog_json;
    if (raw === undefined) return undefined; // 未声明 → 非 catalog
    if (typeof raw !== 'string' || raw.length === 0) return '';
    if (raw === '~') return os.homedir();
    if (raw.startsWith('~/')) return path.join(os.homedir(), raw.slice(2));
    if (path.isAbsolute(raw)) return raw;
    // 相对路径按 config.toml 所在目录解析，而非进程 cwd。
    return path.resolve(path.dirname(configFile), raw);
  } catch {
    // 解析失败时无法得知是否声明，按非 catalog 处理。
    return TOML_PARSE_FAILED_SENTINEL;
  }
}

/** 键存在即 catalog 模式；文件缺失由 `debug models` 失败，不回退内置目录。 */
export function isCodexCatalogMode(codexHome?: string): boolean {
  const home = resolveCodexHome(codexHome);
  const p = readModelCatalogJsonPath(home);
  return p !== undefined && p !== TOML_PARSE_FAILED_SENTINEL;
}

/**
 * 镜像 codex：visibility=list、supported_in_api=true、priority 升序；档位原样
 * 透传并过滤空串（ReasoningEffort::from_str("") 硬错误）。
 */
export function parseCodexModelsOutput(stdout: string): BundledModelInfo[] {
  const parsed = JSON.parse(stdout) as { models?: BundledModelRaw[] };
  const modelsRaw = Array.isArray(parsed?.models) ? parsed.models : [];

  return (
    modelsRaw
      .filter((m) => m && typeof m === 'object')
      // 镜像 API 模式 filter_by_auth。
      .filter((m) => m.visibility === 'list' && m.supported_in_api === true)
      .sort((a, b) => {
        const pa = typeof a.priority === 'number' ? a.priority : Infinity;
        const pb = typeof b.priority === 'number' ? b.priority : Infinity;
        return pa - pb;
      })
      .map((m) => {
        const supportedReasoningLevels: string[] = [];
        if (Array.isArray(m.supported_reasoning_levels)) {
          const declared = m.supported_reasoning_levels
            .filter(
              (r): r is { effort: string } => r !== null && typeof r === 'object' && 'effort' in r,
            )
            .map((r) => String(r.effort))
            // codex 拒绝空串档位。
            .filter((effort) => effort.length > 0);
          supportedReasoningLevels.push(...declared);
        }

        const defaultReasoningLevel =
          typeof m.default_reasoning_level === 'string' && m.default_reasoning_level.length > 0
            ? m.default_reasoning_level
            : undefined;

        return {
          slug: String(m.slug ?? ''),
          displayName: String(m.display_name ?? m.slug ?? ''),
          priority: typeof m.priority === 'number' ? m.priority : Infinity,
          supportedReasoningLevels,
          defaultReasoningLevel,
        };
      })
      .filter((m) => m.slug.length > 0)
  );
}

/** SWR 目录缓存；键含 binary/home/mode/config 与目录指纹。 */
const codexCatalog = new SyncCatalog<BundledModelInfo[], CodexCatalogCtx>({
  agent: 'codex',
  key: () => computeCodexCatalogKey().key,
  loadSync: ({ bundled }) => parseCodexModelsOutput(runCodexCommandSync(catalogArgs(bundled))),
  loadAsync: async ({ bundled }) =>
    parseCodexModelsOutput(await runCodexCommandAsync(catalogArgs(bundled))),
  fallback: () => [],
  isEmpty: (models) => models.length === 0,
  ttlMs: BUNDLED_CACHE_TTL_MS,
  negativeTtlMs: NEGATIVE_CACHE_TTL_MS,
});

/** 同步读快照；过期返回旧值并后台刷新，冷启动允许一次同步加载。 */
export function getCodexCatalogModels(codexHome?: string): BundledModelInfo[] {
  const { key, ctx } = codexCatalogContext(codexHome);
  return codexCatalog.read(key, ctx);
}

/** 单飞异步刷新；启动预热与测试使用。 */
export async function loadCodexCatalogModelsAsync(codexHome?: string): Promise<BundledModelInfo[]> {
  const { key, ctx } = codexCatalogContext(codexHome);
  return codexCatalog.refresh(key, ctx);
}

/** fire-and-forget 预热；失败静默落负缓存。 */
export function warmCodexCatalogCache(codexHome?: string): void {
  void loadCodexCatalogModelsAsync(codexHome);
}

/** 计算目录缓存键（binary/home/mode + 指纹），同步与异步路径共享。 */
function computeCodexCatalogKey(codexHome?: string): { key: string; bundled: boolean } {
  const binary = CODEX_BINARY;
  const home = resolveCodexHome(codexHome);
  const catalogPath = readModelCatalogJsonPath(home);
  const bundled = catalogPath === undefined || catalogPath === TOML_PARSE_FAILED_SENTINEL;
  let configFingerprint = '';
  let catalogFingerprint = '';
  const configFile = path.join(home, 'config.toml');
  try {
    const st = fs.statSync(configFile);
    configFingerprint = `${st.mtimeMs}:${st.size}`;
  } catch {
    configFingerprint = '';
  }
  if (!bundled) {
    try {
      const st = fs.statSync(catalogPath);
      catalogFingerprint = `${st.mtimeMs}:${st.size}`;
    } catch {
      catalogFingerprint = '';
    }
  }
  const key = `${binary}\u0000${home}\u0000${bundled ? 'bundled' : 'active'}\u0000${catalogFingerprint}\u0000${configFingerprint}`;
  return { key, bundled };
}

/** `codex debug models` 参数（--bundled 与否）。 */
function catalogArgs(bundled: boolean): string[] {
  return bundled ? ['debug', 'models', '--bundled'] : ['debug', 'models'];
}

/** `codex debug models` 的同步输出；命令名进错误信息，stderr 片段随错误带出。 */
function runCodexCommandSync(args: string[]): string {
  return runTextCommandSync(CODEX_BINARY, args, CODEX_COMMAND);
}

/** `codex debug models` 的异步输出，与同步路径同超时 / 输出上限。 */
function runCodexCommandAsync(args: string[]): Promise<string> {
  return runTextCommandAsync(CODEX_BINARY, args, CODEX_COMMAND);
}

/** 测试清缓存。 */
export function _invalidateCodexBundledCacheForTest(): void {
  codexCatalog.invalidate();
}

/** 测试清缓存（异步加载用例）。 */
export function _clearCodexCatalogInFlightForTest(): void {
  codexCatalog.invalidate();
}

/** 目录声明的档位；未命中返回 []，不虚构。 */
export function getReasoningEffortOptions(model: string, codexHome?: string): readonly string[] {
  const models = getCodexCatalogModels(codexHome);
  const found = models.find((m) => m.slug === model);
  // 未命中不虚构档位。
  return found?.supportedReasoningLevels ?? [];
}

/** 未声明/未知模型 → undefined（不传 effort）。 */
export function getDefaultReasoningEffort(model: string, codexHome?: string): string | undefined {
  const models = getCodexCatalogModels(codexHome);
  return models.find((m) => m.slug === model)?.defaultReasoningLevel;
}

// ---------------------------------------------------------------------------
// loadCodexConfig
// ---------------------------------------------------------------------------

interface LoadCodexConfigOpts {
  /** Explicit codex home override. Default: $CODEX_HOME -> ~/.codex */
  codexHome?: string;
}

/** 跳过内置 openai/anthropic，返回第一个自定义 provider。 */
function extractCustomProvider(providers: Record<string, unknown>): string | undefined {
  const keys = Object.keys(providers);
  return keys.find((k) => k !== 'openai' && k !== 'anthropic');
}

/** 凭据只从 env_key 取；没有 key 不探。wire_api=anthropic 走 Anthropic 方言。 */
function endpointTargetOf(config: unknown): EndpointModelsTarget | undefined {
  if (!config || typeof config !== 'object') return undefined;
  const cfg = config as Record<string, unknown>;
  const baseUrl = typeof cfg.base_url === 'string' ? cfg.base_url.trim() : '';
  if (!baseUrl) return undefined;
  const envKey = typeof cfg.env_key === 'string' ? cfg.env_key.trim() : '';
  const apiKey = envKey ? (process.env[envKey] ?? '').trim() : '';
  if (!apiKey) return undefined;
  return { baseUrl, apiKey, anthropic: cfg.wire_api === 'anthropic' };
}

/** 自定义 provider 的端点清单（同步读缓存；未命中时踢一次后台探测）。 */
function endpointModelsOf(config: unknown): string[] | undefined {
  const target = endpointTargetOf(config);
  return target ? cachedEndpointModels(target) : undefined;
}

/** 只读 config.toml 预热，不触发 `debug models` 同步 spawn。 */
export function warmCodexEndpointModels(codexHome?: string): void {
  void probeCodexEndpointModels(codexHome, false);
}

/** 配置卡「刷新模型」：绕过冷却重探自定义 provider 的清单。 */
export async function refreshCodexEndpointModels(codexHome?: string): Promise<void> {
  await probeCodexEndpointModels(codexHome, true);
}

async function probeCodexEndpointModels(
  codexHome: string | undefined,
  force: boolean,
): Promise<void> {
  const home = resolveCodexHome(codexHome);
  if (isCodexCatalogMode(home)) return; // catalog 模式不替换列表，探了也用不上
  const toml = readCodexToml(home);
  if (toml.state !== 'parsed') return;
  const providers = providersOf(toml.parsed);
  const name = extractCustomProvider(providers);
  if (!name) return;
  const target = endpointTargetOf(providers[name]);
  if (!target) return;
  if (force) await forceEndpointModels(target);
  else warmEndpointModels(target);
}

/** config.toml 的 `model_providers` 表（缺失或形状不对时空对象）。 */
function providersOf(parsed: Record<string, unknown>): Record<string, unknown> {
  const providers = parsed.model_providers;
  return providers && typeof providers === 'object' ? (providers as Record<string, unknown>) : {};
}

// loadCodexConfig 三段：readCodexToml → normalizeProviders → applyProfiles。
// 红线：codexHome 只在入口解析一次。

/** normalizeProviders / applyProfiles 的中间产物：与 modelOptions 解耦的 provider 事实。 */
interface CodexProviderProfile {
  currentModel: string;
  currentProvider: string;
  providerNames: string[];
  /** provider -> env_key 映射（e.g. openai -> OPENAI_API_KEY），消费方据此取密钥。 */
  providerEnvKeys: Record<string, string>;
  providerModels: Record<string, string[]>;
}

/** 第 1 段：missing / parsed / invalid；任何错误都不向上抛。 */
function readCodexToml(
  codexHome: string,
):
  | { state: 'missing' }
  | { state: 'parsed'; parsed: Record<string, unknown> }
  | { state: 'invalid' } {
  const configFile = path.join(codexHome, 'config.toml');
  if (!fs.existsSync(configFile)) return { state: 'missing' };
  try {
    const raw = fs.readFileSync(configFile, 'utf-8');
    return { state: 'parsed', parsed: TOML.parse(raw) as Record<string, unknown> };
  } catch {
    return { state: 'invalid' };
  }
}

/** 目录上下文；纯转换不再读 IO。 */
interface ProviderNormalizeCtx {
  catalogMode: boolean;
  catalogSlugs: string[];
  allModels: string[];
  anthropicModels: string[];
}

/** 第 2 段：TOML + 目录 → provider/model 事实。 */
function normalizeProviders(
  parsed: Record<string, unknown>,
  ctx: ProviderNormalizeCtx,
): CodexProviderProfile {
  const modelKeyRaw =
    typeof parsed.model === 'string' && parsed.model.length > 0 ? parsed.model : undefined;

  // Extract model_providers section
  const modelProviders = providersOf(parsed) as Record<string, Record<string, unknown>>;
  const rawProviderNames = Object.keys(modelProviders);

  return ctx.catalogMode
    ? normalizeCatalogProviders(parsed, ctx, modelKeyRaw, modelProviders, rawProviderNames)
    : normalizeFallbackProviders(
        ctx,
        modelKeyRaw,
        String(parsed.model_provider ?? FALLBACK_PROVIDERS[0]),
        modelProviders,
        rawProviderNames,
      );
}

/** catalog 模式：内置 openai + 显式 providers；模型只来自活动目录。 */
function normalizeCatalogProviders(
  parsed: Record<string, unknown>,
  ctx: ProviderNormalizeCtx,
  modelKeyRaw: string | undefined,
  modelProviders: Record<string, Record<string, unknown>>,
  rawProviderNames: string[],
): CodexProviderProfile {
  const providerNames = rawProviderNames.includes('openai')
    ? rawProviderNames
    : ['openai', ...rawProviderNames];

  // 目录全局共享；目录不可用时只回退 [currentModel]，禁止泄漏内置目录。
  const providerModelList =
    ctx.catalogSlugs.length > 0 ? ctx.catalogSlugs : modelKeyRaw ? [modelKeyRaw] : [];
  const providerModels: Record<string, string[]> = {};
  for (const name of providerNames) {
    providerModels[name] = providerModelList;
  }

  return {
    currentModel: modelKeyRaw ?? ctx.catalogSlugs[0] ?? '',
    currentProvider:
      typeof parsed.model_provider === 'string' && parsed.model_provider.length > 0
        ? parsed.model_provider
        : 'openai',
    providerNames,
    providerEnvKeys: collectProviderEnvKeys(modelProviders, false),
    providerModels,
  };
}

/** fallback 模式：保持原行为（openai/anthropic 内置 + bundled 模型）。 */
function normalizeFallbackProviders(
  ctx: ProviderNormalizeCtx,
  modelKeyRaw: string | undefined,
  currentProvider: string,
  modelProviders: Record<string, Record<string, unknown>>,
  rawProviderNames: string[],
): CodexProviderProfile {
  const currentModel = modelKeyRaw ?? ctx.catalogSlugs[0] ?? 'o3';
  const providerNames = [...rawProviderNames];
  if (!providerNames.includes('openai')) {
    providerNames.unshift('openai');
  }

  const customProvider = extractCustomProvider(modelProviders);

  const providerEnvKeys = collectProviderEnvKeys(modelProviders, true);

  const providerModels: Record<string, string[]> = { openai: ctx.allModels };
  // anthropic 仅在显式配置时存在。
  if (rawProviderNames.includes('anthropic')) {
    providerModels['anthropic'] = ctx.anthropicModels;
  }
  if (customProvider) {
    // 端点清单探不到时只用当前模型，不虚构列表。
    const live = endpointModelsOf(modelProviders[customProvider]);
    providerModels[customProvider] = live && live.length > 0 ? live : [currentModel];
  }

  return {
    currentModel,
    currentProvider,
    providerNames,
    providerEnvKeys,
    providerModels,
  };
}

/** provider -> env_key；openai 恒有默认键，anthropic 的默认键只在 fallback 模式补。 */
function collectProviderEnvKeys(
  modelProviders: Record<string, Record<string, unknown>>,
  withAnthropicDefault: boolean,
): Record<string, string> {
  const keys: Record<string, string> = { openai: 'OPENAI_API_KEY' };
  for (const [name, config] of Object.entries(modelProviders)) {
    if (typeof config.env_key === 'string') keys[name] = config.env_key;
  }
  if (withAnthropicDefault && keys.anthropic === undefined && modelProviders['anthropic']) {
    keys.anthropic = 'ANTHROPIC_API_KEY';
  }
  return keys;
}

/** 第 3 段：挂 modelOptions 查询闭包。 */
function applyProfiles(profile: CodexProviderProfile): CodexConfigResult {
  return {
    ...profile,
    modelOptions: (provider?: string) =>
      buildModelOptions(
        profile.currentModel,
        profile.currentProvider,
        provider,
        profile.providerModels,
      ),
  };
}

/** 读 config.toml 并装配 provider/model。 */
export function loadCodexConfig(opts: LoadCodexConfigOpts = {}): CodexConfigResult {
  // codexHome 只在此解析一次。
  const codexHome = resolveCodexHome(opts.codexHome);
  const catalogMode = isCodexCatalogMode(codexHome);

  // catalog 模式用活动目录，否则用 bundled。
  const catalogSlugs = getCodexCatalogModels(codexHome).map((m) => m.slug);
  const allModels = catalogSlugs.length > 0 ? catalogSlugs : FALLBACK_MODELS;
  // anthropic 列表独立于 openai 兜底表。
  const anthropicModels =
    catalogSlugs.length > 0
      ? catalogSlugs.filter((m) => m.startsWith('claude-'))
      : ANTHROPIC_FALLBACK_MODELS;

  const toml = readCodexToml(codexHome);

  if (toml.state === 'missing') {
    // 无 config.toml：目录首个模型，否则 o3。
    const currentModel = allModels[0] ?? 'o3';
    // 只有 openai。
    return applyProfiles({
      currentModel,
      currentProvider: FALLBACK_PROVIDERS[0],
      providerNames: FALLBACK_PROVIDERS,
      providerEnvKeys: { openai: 'OPENAI_API_KEY' },
      providerModels: { openai: allModels },
    });
  }

  if (toml.state === 'invalid') {
    // 正常路径 catalogMode 为 false；保留 TOCTOU 防御，避免误降级。
    if (catalogMode) {
      return {
        currentModel: '',
        currentProvider: '',
        providerNames: [],
        providerEnvKeys: {},
        providerModels: {},
        modelOptions: () => [],
      };
    }
    return applyProfiles({
      currentModel: catalogSlugs[0] ?? 'o3',
      currentProvider: FALLBACK_PROVIDERS[0],
      providerNames: FALLBACK_PROVIDERS,
      providerEnvKeys: { openai: 'OPENAI_API_KEY' },
      providerModels: { openai: allModels },
    });
  }

  return applyProfiles(
    normalizeProviders(toml.parsed, { catalogMode, catalogSlugs, allModels, anthropicModels }),
  );
}

/** 指定 provider 时只返回该 provider 的模型；不跨 provider 泄漏当前模型。 */
function buildModelOptions(
  currentModel: string,
  currentProvider: string,
  provider: string | undefined,
  providerModels: Record<string, string[]>,
): string[] {
  // 空 currentModel 不虚构默认值。
  const cm = currentModel;

  if (provider && providerModels[provider]) {
    // 指定 provider。
    const models = providerModels[provider];
    // 只有 currentProvider 匹配时才补 currentModel。
    if (cm && !models.includes(cm) && currentProvider === provider) {
      return [cm, ...models];
    }
    return models;
  }

  // 未指定 provider：全部去重。
  const allModels = Object.values(providerModels).flat();
  const unique = [...new Set(allModels)];
  // currentModel 永远排第一。
  if (cm && !unique.includes(cm)) {
    return [cm, ...unique];
  }
  // 已在列表中但不在首位时前移。
  if (cm && unique[0] !== cm) {
    const filtered = unique.filter((m) => m !== cm);
    return [cm, ...filtered];
  }
  return unique;
}
