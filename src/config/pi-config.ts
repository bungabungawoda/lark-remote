/** pi 配置读取。 */

import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { runTextCommandAsync, runTextCommandSync } from '../platform/cli-command.js';
import { SyncCatalog } from './catalog-cache.js';

/** pi CLI 名（cross-spawn 负责 win32 .cmd 垫片解析）。 */
const PI_BINARY = 'pi';

/** 8s 留足 Windows 首次 node 冷启动；失败由负缓存兜住。 */
const PI_TIMEOUT_MS = 8_000;
const PI_MAX_BUFFER = 4 * 1024 * 1024;

/** 成功结果缓存：pi 的清单只在装/卸模型、登录登出时变。 */
const PI_CACHE_TTL_MS = 5 * 60 * 1000;
/** 失败负缓存：立刻重试只会再等满一次超时（未安装时尤其浪费）。 */
const PI_NEGATIVE_TTL_MS = 30 * 1000;

/** 探测调用的边界（共用实现见 platform/cli-command）。 */
const PI_COMMAND = {
  label: 'pi',
  timeoutMs: PI_TIMEOUT_MS,
  maxBuffer: PI_MAX_BUFFER,
} as const;

/** pi 列出的一个模型：provider 决定下拉分组，model 是喂给 `pi --model` 的 ID。 */
interface PiListedModel {
  provider: string;
  model: string;
}

/** loadPiConfig() 的返回类型，包含 provider 和 model 的聚合信息 */
interface PiConfigResult {
  /** provider 名称列表 */
  providerNames: string[];
  /** 获取指定 provider 的 model 选项 */
  modelOptions: (provider?: string) => string[];
}

/** PI_CONFIG_DIR 优先，默认 ~/.pi/agent；空串按未设置。 */
function getPiConfigDir(): string {
  return process.env.PI_CONFIG_DIR?.trim() || path.join(os.homedir(), '.pi', 'agent');
}

/** @internal Exported for testing only — verify env var is respected. */
export function _getModelsFilePath(): string {
  return path.join(getPiConfigDir(), 'models.json');
}

/** @internal Exported for testing only. */
export function _getAuthFilePath(): string {
  return path.join(getPiConfigDir(), 'auth.json');
}

/** CLI 缺失/超时/无凭据时使用；model 的 provider 必须存在于 provider fallback。 */
const FALLBACK_ENTRIES: Array<{ modelId: string; provider: string }> = [
  { modelId: 'glm-5.2', provider: 'Volcano' },
  { modelId: 'glm-5.1', provider: 'lt' },
  { modelId: 'claude-sonnet-4-20250514', provider: 'anthropic' },
  { modelId: 'gpt-4o', provider: 'openai' },
  { modelId: 'gemini-2.5-pro', provider: 'google' },
  { modelId: 'deepseek-chat', provider: 'deepseek' },
  { modelId: 'llama3', provider: 'ollama' },
];

function getPiProviderFallback(): string[] {
  return [...new Set(FALLBACK_ENTRIES.map((e) => e.provider))];
}

function getPiModelFallback(provider?: string): string[] {
  const all = FALLBACK_ENTRIES.map((e) => e.modelId);
  if (!provider) return all;
  return all.filter((m) => {
    const entry = FALLBACK_ENTRIES.find((e) => e.modelId === m);
    return entry?.provider === provider;
  });
}

/** 首行必须是表头；只取前两列，脏行/短行跳过，首行不是表头即空清单。 */
export function parsePiListModels(stdout: string): PiListedModel[] {
  const out: PiListedModel[] = [];
  let seenHeader = false;
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trimEnd();
    if (!line.trim()) continue;
    const cols = line.split(/ {2,}/);
    if (cols.length < 2) continue;
    const [provider, model] = cols;
    if (!seenHeader) {
      // 表头：provider / model。不是表头的第一行说明没有表格（提示文案等）
      if (provider.trim() !== 'provider' || model.trim() !== 'model') return [];
      seenHeader = true;
      continue;
    }
    out.push({ provider: provider.trim(), model: model.trim() });
  }
  return seenHeader ? out : [];
}

/** 键含 PI_CONFIG_DIR、models.json/auth.json 指纹，避免旧清单串味。 */
function computePiListKey(): string {
  const fingerprint = (file: string): string => {
    try {
      const st = fs.statSync(file);
      return `${st.mtimeMs}:${st.size}`;
    } catch {
      return '';
    }
  };
  return [
    PI_BINARY,
    getPiConfigDir(),
    fingerprint(_getModelsFilePath()),
    fingerprint(_getAuthFilePath()),
  ].join('\u0000');
}

/** `pi --list-models` 的同步输出；命令名进错误信息，stderr 片段随错误带出。 */
function runPiListSync(): string {
  return runTextCommandSync(PI_BINARY, ['--list-models'], PI_COMMAND);
}

/** `pi --list-models` 的异步输出，与同步路径同超时 / 输出上限。 */
function runPiListAsync(): Promise<string> {
  return runTextCommandAsync(PI_BINARY, ['--list-models'], PI_COMMAND);
}

/** SWR 缓存：同步读快照，后台异步刷新。 */
const piListCatalog = new SyncCatalog<PiListedModel[]>({
  agent: 'pi',
  key: computePiListKey,
  loadSync: () => parsePiListModels(runPiListSync()),
  loadAsync: async () => parsePiListModels(await runPiListAsync()),
  fallback: () => [],
  isEmpty: (models) => models.length === 0,
  ttlMs: PI_CACHE_TTL_MS,
  negativeTtlMs: PI_NEGATIVE_TTL_MS,
});

/** 同步读快照；冷启动允许一次同步加载。 */
export function loadPiListedModels(): PiListedModel[] {
  return piListCatalog.read();
}

/** 单飞异步刷新（warm / 测试）。 */
export async function loadPiListedModelsAsync(): Promise<PiListedModel[]> {
  return piListCatalog.refresh();
}

/** fire-and-forget 预热。 */
export function warmPiListCache(): void {
  piListCatalog.warm();
}

/** Test utility: clear the cache and any in-flight loads. */
export function _invalidatePiListCacheForTest(): void {
  piListCatalog.invalidate();
}

/** 未拿到模型或 provider 无模型时回退，避免下拉为空。 */
export function loadPiConfig(): PiConfigResult {
  const listed = loadPiListedModels();
  if (listed.length === 0) {
    return {
      providerNames: getPiProviderFallback(),
      modelOptions: (provider?: string) => getPiModelFallback(provider),
    };
  }

  const providerNames = [...new Set(listed.map((m) => m.provider))];

  const modelOptions = (provider?: string): string[] => {
    const models = listed.filter((m) => !provider || m.provider === provider).map((m) => m.model);
    const unique = [...new Set(models)];
    return unique.length > 0 ? unique : getPiModelFallback(provider);
  };

  return { providerNames, modelOptions };
}

/** 指定 provider 时只返回该 provider 的 model ID。 */
export function getPiModelOptions(provider?: string): string[] {
  return loadPiConfig().modelOptions(provider);
}
