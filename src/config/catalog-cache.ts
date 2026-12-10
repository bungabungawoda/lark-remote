/**
 * 配置卡模型目录的统一同步读契约（stale-while-revalidate）。 — buildFields 每次点击都会跑，若 TTL 过期就同步
 * spawn CLI（8–10s）会卡住事件循环，连正在流式 patch 的 run 卡一起卡。
 */
import { getLogger } from '../logger/index.js';

interface SyncCatalogOptions<T, C = void> {
  /** 日志里的 agent 名（pi/codex/opencode/kimi…）。 */
  agent: string;
  /** 缓存键默认值：binary/configDir/文件指纹等，变化时旧快照作废。 */
  key: () => string;
  /** 冷启动同步加载（仅无快照时调用一次）。 */
  loadSync: (ctx: C) => T;
  /** 后台异步刷新（不得使用同步 spawn）。 */
  loadAsync: (ctx: C) => Promise<T>;
  /** 无快照/刷新在途时的兜底值。 */
  fallback: () => T;
  /** 判定结果为空（失败），空结果走负缓存。 */
  isEmpty?: (value: T) => boolean;
  /** 成功快照 TTL。 */
  ttlMs?: number;
  /** 失败负缓存 TTL。 */
  negativeTtlMs?: number;
}

interface Snapshot<T> {
  key: string;
  value: T;
  ts: number;
  failed: boolean;
  /** true = 来自异步 loader；false = 冷启动同步占位（空清单不代表探测失败）。 */
  fromAsync: boolean;
}

const DEFAULT_TTL_MS = 5 * 60_000;
const DEFAULT_NEGATIVE_TTL_MS = 30_000;

export class SyncCatalog<T, C = void> {
  private snapshot: Snapshot<T> | undefined;
  private inFlight: Promise<T> | undefined;

  constructor(private readonly opts: SyncCatalogOptions<T, C>) {}

  /** 同步读：绝不因缓存过期而阻塞事件循环。keyOverride 供参数化 loader 传入。 */
  read(keyOverride?: string, ctx?: C): T {
    const key = keyOverride ?? this.opts.key();
    const snap = this.snapshot;
    const now = Date.now();

    if (snap) {
      const ttl = snap.failed
        ? (this.opts.negativeTtlMs ?? DEFAULT_NEGATIVE_TTL_MS)
        : (this.opts.ttlMs ?? DEFAULT_TTL_MS);
      if (snap.key === key && now - snap.ts < ttl) {
        return snap.value;
      }
      // 过期（stale）或键漂移：点火一次后台刷新（in-flight 去重）。
      void this.refresh(keyOverride, ctx);
      if (snap.key !== key) {
        // 键变了就是另一个身份：旧清单不得冒充新身份，交回 fallback。
        return this.opts.fallback();
      }
      return snap.value;
    }

    if (this.inFlight) {
      return this.opts.fallback();
    }

    // 冷启动：保留一次同步加载，首帧就能显示真实清单；后续全部走缓存/后台刷新。
    let value: T;
    let failed = false;
    try {
      value = this.opts.loadSync(ctx as C);
      failed = this.opts.isEmpty?.(value) ?? false;
    } catch (err) {
      getLogger().warn(`[catalog] ${this.opts.agent} cold load failed: ${(err as Error).message}`);
      value = this.opts.fallback();
      failed = true;
    }
    this.snapshot = { key, value, ts: Date.now(), failed, fromAsync: false };
    return value;
  }

  /** 后台刷新：单飞（并发点火只跑一次），返回刷新后的值。 */
  refresh(keyOverride?: string, ctx?: C): Promise<T> {
    if (this.inFlight) return this.inFlight;
    const key = keyOverride ?? this.opts.key();
    const previous = this.snapshot;
    const task = (async (): Promise<T> => {
      try {
        const value = await this.opts.loadAsync(ctx as C);
        const failed = this.opts.isEmpty?.(value) ?? false;
        this.snapshot = { key, value, ts: Date.now(), failed, fromAsync: true };
        return value;
      } catch (err) {
        getLogger().warn(`[catalog] ${this.opts.agent} refresh failed: ${(err as Error).message}`);
        // 负缓存保留上次成功快照：刷新失败不该让下拉框变空。
        this.snapshot = {
          key,
          // 键漂移后旧快照属于另一个身份，不能拿来冒充新身份的清单。
          value: previous?.key === key ? previous.value : this.opts.fallback(),
          ts: Date.now(),
          failed: true,
          fromAsync: true,
        };
        return this.snapshot.value;
      } finally {
        this.inFlight = undefined;
      }
    })();
    this.inFlight = task;
    return task;
  }

  /** 异步读：快照仍新鲜则直接返回，过期/缺失/键漂移时等待一次刷新。 */
  refreshIfStale(keyOverride?: string, ctx?: C): Promise<T> {
    const key = keyOverride ?? this.opts.key();
    const snap = this.snapshot;
    if (snap?.key === key) {
      // 冷启动同步占位若为空，必须让异步 loader 真跑一次；否则负缓存会把
      // 「还没探测」误判成「探测失败」，首次打开配置卡永远拿不到清单。
      if (!snap.fromAsync && snap.failed) return this.refresh(keyOverride, ctx);
      const ttl = snap.failed
        ? (this.opts.negativeTtlMs ?? DEFAULT_NEGATIVE_TTL_MS)
        : (this.opts.ttlMs ?? DEFAULT_TTL_MS);
      if (Date.now() - snap.ts < ttl) return Promise.resolve(snap.value);
    }
    return this.refresh(keyOverride, ctx);
  }

  /** 启动预热：fire-and-forget，让首次打开配置卡就命中快照。 */
  warm(): void {
    void this.refresh();
  }

  /** 测试用：清空快照与在途刷新。 */
  invalidate(): void {
    this.snapshot = undefined;
    this.inFlight = undefined;
  }
}
