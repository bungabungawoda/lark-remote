/** Qoder 目录读取。 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getLogger } from '../logger/index.js';
import { spawnProcess } from '../platform/spawn.js';
import { SyncCatalog } from './catalog-cache.js';

/** Qoder CLI 输出中模型的宽松形态（结构未承诺，字段全部可选）。 */
interface QoderModelEntryLike {
  id?: unknown;
  name?: unknown;
  model?: unknown;
}

interface QoderConfigResult {
  /** settings.json 里的当前模型（缺省 undefined = 跟随 Qoder 默认）。 */
  currentModel: string | undefined;
  /** --list-models 解析出的模型清单；解析失败为空列表。 */
  modelOptions: string[];
  /** 探测出的推理强度档位；探测不成立为空列表（卡片回退文本输入）。 */
  effortOptions: string[];
}

/** 目录快照（只含探测结果；currentModel 每次实时读 settings.json）。 */
interface QoderCatalogSnapshot {
  modelOptions: string[];
  effortOptions: string[];
}

/** 单次 CLI 调用超时（与旧同步路径的 10s 口径一致）。 */
const PROBE_TIMEOUT_MS = 10_000;
/** 单次 CLI 输出上限（防异常输出打爆内存；量级与旧 spawnSync 的 maxBuffer 一致）。 */
const MAX_OUTPUT_BYTES = 2 * 1024 * 1024;
/** 目录缓存 TTL。CLI 升级/模型增删在 5 分钟内可见。 */
const CATALOG_CACHE_TTL_MS = 5 * 60_000;

/** 上次成功快照（按 binary 隔离）：单个探测失败时按字段保留旧值。 */
let lastGoodCatalog: { binary: string; snapshot: QoderCatalogSnapshot } | undefined;
/** `off` 补充探测按 binary 永久缓存；失败不写缓存。 */
const effortSupplementCache = new Map<string, string[]>();

/** 清空缓存（仅供测试使用，生产代码无调用点）。 */
export function _invalidateQoderConfigCacheForTest(): void {
  qoderCatalog.invalidate();
  lastGoodCatalog = undefined;
  effortSupplementCache.clear();
}

/** 显式配置优先；否则 CN 目录存在取 CN，不存在仍返回 CN 空态。 */
export function resolveQoderConfigDir(explicit?: string): string {
  if (explicit && explicit.trim()) return explicit;
  const home = os.homedir();
  const cn = path.join(home, '.qoder-cn');
  if (fs.existsSync(cn)) return cn;
  return path.join(home, '.qoder');
}

/** Read model.name from `<configDir>/settings.json`（缺失/损坏 → undefined）。 */
function readCurrentModel(configDir: string): string | undefined {
  try {
    const raw = fs.readFileSync(path.join(configDir, 'settings.json'), 'utf-8');
    const parsed = JSON.parse(raw) as { model?: { name?: unknown } | string };
    if (typeof parsed.model === 'string') return parsed.model || undefined;
    const name = parsed.model?.name;
    return typeof name === 'string' && name ? name : undefined;
  } catch (err) {
    getLogger().warn(`[qoder-config] settings.json unreadable: ${(err as Error).message}`);
    return undefined;
  }
}

/** JSON（数组 / 对象 / {models}）优先，失败逐行兜底；都失败返回 []。 */
export function parseQoderModelList(output: string): string[] {
  const trimmed = output.trim();
  if (!trimmed) return [];
  try {
    const data = JSON.parse(trimmed) as unknown;
    const list = Array.isArray(data)
      ? data
      : Array.isArray((data as { models?: unknown }).models)
        ? ((data as { models: unknown[] }).models as unknown[])
        : null;
    if (list) {
      const names = list
        .map((item) => {
          if (typeof item === 'string') return item;
          const entry = item as QoderModelEntryLike;
          for (const key of ['id', 'name', 'model'] as const) {
            const value = entry[key];
            if (typeof value === 'string' && value) return value;
          }
          return '';
        })
        .filter((name: string) => name.length > 0);
      if (names.length > 0) return dedupe(names);
    }
  } catch {
    // 非 JSON：走逐行兜底
  }
  const lines = trimmed
    .split(/\r?\n/)
    .map(parseQoderModelLine)
    .filter((line): line is string => line !== undefined);
  return dedupe(lines);
}

/** Accept bare model names and `display · provider (id)` entries. */
function parseQoderModelLine(line: string): string | undefined {
  const text = line.replace(/^[\s*->]+/, '').trim();
  if (!text) return undefined;
  if (/^(model|usage|options|examples?):?$/i.test(text)) return undefined;
  const bare = text.replace(/\s+\([^()]*\)\s*$/, '').trim();
  if (/^[A-Za-z0-9._:/-]+$/.test(bare)) return bare;
  // `·` 是 U+00B7，不在 ASCII 区间，单独放行。
  if (bare.includes(' · ') && /^[\x20-\x7E·]+$/.test(bare)) return bare;
  return undefined;
}

function dedupe(names: string[]): string[] {
  return [...new Set(names)];
}

interface CapturedRun {
  status: number | null;
  stdout: string;
  stderr: string;
}

/** 一次性异步探测；超时/起不来 reject。 */
function runCaptured(binary: string, args: string[]): Promise<CapturedRun> {
  return new Promise((resolve, reject) => {
    const child = spawnProcess(binary, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const settle = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };
    const timer = setTimeout(() => {
      settle(() => {
        child.kill('SIGKILL');
        reject(new Error(`${binary} timed out after ${PROBE_TIMEOUT_MS}ms`));
      });
    }, PROBE_TIMEOUT_MS);
    child.stdout?.on('data', (chunk: Buffer | string) => {
      stdout += String(chunk);
      if (stdout.length > MAX_OUTPUT_BYTES) {
        settle(() => {
          child.kill('SIGKILL');
          reject(new Error(`${binary} stdout exceeded ${MAX_OUTPUT_BYTES} bytes`));
        });
      }
    });
    child.stderr?.on('data', (chunk: Buffer | string) => {
      stderr += String(chunk);
      if (stderr.length > MAX_OUTPUT_BYTES) {
        settle(() => {
          child.kill('SIGKILL');
          reject(new Error(`${binary} stderr exceeded ${MAX_OUTPUT_BYTES} bytes`));
        });
      }
    });
    child.on('error', (err: Error) => settle(() => reject(err)));
    child.on('close', (status: number | null) => settle(() => resolve({ status, stdout, stderr })));
  });
}

/** 任何失败返回 undefined，调用方保留上次成功快照。 */
async function fetchModelOptions(binary: string): Promise<string[] | undefined> {
  try {
    const res = await runCaptured(binary, ['--list-models']);
    if (res.status !== 0) {
      const stderr = res.stderr.trim();
      throw new Error(`${binary} exited ${res.status}${stderr ? `: ${stderr.slice(0, 200)}` : ''}`);
    }
    const modelOptions = parseQoderModelList(res.stdout);
    if (modelOptions.length === 0) {
      getLogger().warn(
        '[qoder-config] --list-models produced no model names, card falls back to input',
      );
    }
    return modelOptions;
  } catch (err) {
    getLogger().warn(
      `[qoder-config] failed to load models: ${(err as Error).message}, using empty list`,
    );
    return undefined;
  }
}

/** 哨兵档位：若未来被接受则解析为空，不会给出错误下拉。 */
const QODER_EFFORT_PROBE_SENTINEL = '__lark_remote_effort_probe__';

/** 报错漏列但 CLI 实际接受的档位；逐个探测通过才并入。 */
const QODER_EFFORT_SUPPLEMENT = ['off'] as const;

/** 解析 `Valid values are:` 后的逗号分隔档位；文案变了返回 []。 */
export function parseQoderEffortList(output: string): string[] {
  const match = output.match(/valid values are:\s*([^\r\n]+)/i);
  if (!match) return [];
  const levels = match[1]
    .split(',')
    .map((part) => part.trim().replace(/\.$/, ''))
    .filter((part) => /^[a-z][a-z0-9_-]*$/i.test(part));
  return [...new Set(levels)];
}

/** 空 prompt 不调模型；合法值静默退出，非法值报 Invalid。 */
async function probeAcceptsEffort(binary: string, level: string): Promise<boolean> {
  try {
    const res = await runCaptured(binary, ['--reasoning-effort', level, '-p', '']);
    return !/invalid reasoning effort/i.test(`${res.stdout}\n${res.stderr}`);
  } catch {
    return false;
  }
}

/** 哨兵触发全表；探不出返回 undefined，保留上次快照。 */
async function fetchEffortOptions(binary: string): Promise<string[] | undefined> {
  try {
    const probe = await runCaptured(binary, [
      '--reasoning-effort',
      QODER_EFFORT_PROBE_SENTINEL,
      '-p',
      '',
    ]);
    const parsed = parseQoderEffortList(`${probe.stdout}\n${probe.stderr}`);
    if (parsed.length === 0) {
      getLogger().warn('[qoder-config] effort probe produced no levels, card falls back to input');
      return undefined;
    }
    let supplements = effortSupplementCache.get(binary);
    if (supplements === undefined) {
      supplements = [];
      for (const level of QODER_EFFORT_SUPPLEMENT) {
        if (!parsed.includes(level) && (await probeAcceptsEffort(binary, level))) {
          supplements.push(level);
        }
      }
      effortSupplementCache.set(binary, supplements);
    }
    return [...parsed, ...supplements.filter((level) => !parsed.includes(level))];
  } catch (err) {
    getLogger().warn(
      `[qoder-config] effort probe failed: ${(err as Error).message}, using empty list`,
    );
    return undefined;
  }
}

/** 冷启动同步路径返回空清单，真实清单由异步刷新/预热填入。 */
const qoderCatalog = new SyncCatalog<QoderCatalogSnapshot, string>({
  agent: 'qoder',
  key: () => 'qodercn',
  loadSync: () => ({ modelOptions: [], effortOptions: [] }),
  loadAsync: async (binary) => {
    const previous = lastGoodCatalog?.binary === binary ? lastGoodCatalog.snapshot : undefined;
    const [modelOptions, effortOptions] = await Promise.all([
      fetchModelOptions(binary),
      fetchEffortOptions(binary),
    ]);
    if (modelOptions === undefined && effortOptions === undefined) {
      throw new Error('qoder catalog probe failed');
    }
    const snapshot: QoderCatalogSnapshot = {
      modelOptions: modelOptions ?? previous?.modelOptions ?? [],
      effortOptions: effortOptions ?? previous?.effortOptions ?? [],
    };
    lastGoodCatalog = { binary, snapshot };
    return snapshot;
  },
  fallback: () => ({ modelOptions: [], effortOptions: [] }),
  isEmpty: (value) => value.modelOptions.length === 0 && value.effortOptions.length === 0,
  ttlMs: CATALOG_CACHE_TTL_MS,
});

/** 同步读缓存，绝不 spawn；从未成功 → 空清单。 */
export function loadQoderConfig(binary = 'qodercn', configDir?: string): QoderConfigResult {
  const snapshot = qoderCatalog.read(binary, binary);
  return {
    currentModel: readCurrentModel(resolveQoderConfigDir(configDir)),
    ...snapshot,
  };
}

/** 异步刷新；并发点火复用 in-flight，失败保留快照。 */
export function refreshQoderConfig(
  binary = 'qodercn',
  configDir?: string,
): Promise<QoderConfigResult> {
  return qoderCatalog.refreshIfStale(binary, binary).then((snapshot) => {
    return { currentModel: readCurrentModel(resolveQoderConfigDir(configDir)), ...snapshot };
  });
}

/** fire-and-forget 预热。 */
export function warmQoderConfigCache(binary = 'qodercn'): void {
  void refreshQoderConfig(binary).catch(() => {});
}
