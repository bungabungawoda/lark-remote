/**
 * /config 卡片的后台渲染队列：把「刷新所有已交互卡片」移出飞书回调链。 — 其余兄弟卡的 PATCH
 * 与目录预取放在这里，串行 + 合并窗口执行：- 串行：PATCH
 * 全卡替换必须按序到达，否则后到的旧帧覆盖新帧（连点卡死）。
 */
import type { CommandContext } from '../../bridge/index.js';
import type { CommandRouter } from '../index.js';
import { MAX_CONFIG_CARDS, CONFIG_RENDER_DEBOUNCE_MS } from './shared.js';
import { getLogger } from '../../logger/index.js';
import { enforceCardBudget } from '../../card/card-budget.js';

interface ConfigRenderRequest {
  ctx: CommandContext;
  /** config.save 后需要刷新 DSH / CodeBuddy 动态目录。 */
  refreshCatalogs: boolean;
  /** 被响应体原地替换的卡片，兄弟卡 PATCH 要跳过它。 */
  inlineMessageId?: string;
  /** `/c` 文本命令的 ctx.messageId 是用户消息 id：不登记为 config 卡。 */
  skipRemember?: boolean;
}

/** 渲染队列状态挂在 router 上，避免模块级全局在多实例测试中互相串味。 */
export interface ConfigRenderState {
  timer: ReturnType<typeof setTimeout> | undefined;
  pending: ConfigRenderRequest | undefined;
  tail: Promise<void>;
}

export function createConfigRenderState(): ConfigRenderState {
  return { timer: undefined, pending: undefined, tail: Promise.resolve() };
}

/** 记住一张 config 卡片 messageId（有界：超限丢最早的一张）。 */
export function rememberConfigCard(host: CommandRouter, messageId: string | undefined): void {
  if (!messageId) return;
  host.configCardIds.delete(messageId);
  host.configCardIds.add(messageId);
  while (host.configCardIds.size > MAX_CONFIG_CARDS) {
    const oldest = host.configCardIds.values().next().value as string;
    host.configCardIds.delete(oldest);
  }
}

/** 配置卡的单一预算出口：inline 响应体与兄弟卡 PATCH 必须走同一套口径。 */
export function budgetConfigCard(card: object, where: 'inline' | 'patch'): object {
  const { card: safeCard, wasTruncated, reason, bytesAfter } = enforceCardBudget(card);
  if (wasTruncated) {
    getLogger().info(
      `[router] config card budget applied (${where}): reason=${reason} bytesAfter=${bytesAfter}`,
    );
  }
  return safeCard;
}

/** 把当前草稿刷到所有已知 config 卡片上（仅后台渲染队列调用）。 */
async function refreshConfigCards(host: CommandRouter, excludeMessageId?: string): Promise<number> {
  const built = host.buildConfigCard().card;
  // 与 inline 响应同一预算口径：超限卡的 PATCH 会被飞书整卡拒绝，
  // 再被 patchCard 的失败分支把这个 messageId 永久剔除。
  const card = built ? budgetConfigCard(built, 'patch') : undefined;
  if (!card) return 0;
  let patches = 0;
  for (const messageId of [...host.configCardIds]) {
    if (messageId === excludeMessageId) continue;
    const ok = await host.bridge.patchCard(messageId, card);
    if (ok) patches += 1;
    else host.configCardIds.delete(messageId);
  }
  return patches;
}

/** 调度一次后台渲染。 */
export function scheduleConfigRender(host: CommandRouter, req: ConfigRenderRequest): void {
  const state = host.configRenderState;
  // 登记是**调度时刻**的职责，同步完成：只有被点击的配置卡才进集合，
  // `/c` 文本命令的用户消息 id 通过 skipRemember 排除。
  if (!req.skipRemember) rememberConfigCard(host, req.ctx.messageId);

  // 合并语义：refreshCatalogs 取「或」；ctx / inlineMessageId 取最后一次。
  state.pending = {
    ctx: req.ctx,
    refreshCatalogs: (state.pending?.refreshCatalogs ?? false) || req.refreshCatalogs,
    inlineMessageId: req.inlineMessageId,
  };

  if (state.timer) clearTimeout(state.timer);
  state.timer = setTimeout(() => {
    state.timer = undefined;
    void runConfigRender(host);
  }, CONFIG_RENDER_DEBOUNCE_MS);
  // 计时器不许把进程钉住（/restart、测试退出都靠这个）。
  state.timer.unref?.();
}

/** 测试/关停用：立刻冲刷待渲染项并等待队列排空。 */
export async function flushConfigRender(host: CommandRouter): Promise<void> {
  const state = host.configRenderState;
  if (state.timer) {
    clearTimeout(state.timer);
    state.timer = undefined;
    await runConfigRender(host);
  }
  await state.tail;
}

async function runConfigRender(host: CommandRouter): Promise<void> {
  const state = host.configRenderState;
  const req = state.pending;
  if (!req) return;
  state.pending = undefined;

  const task = async (): Promise<void> => {
    try {
      if (req.refreshCatalogs) {
        await host.prefetchConfigCardCatalogs();
      }

      // 最后一次状态赢：从最新草稿重新建卡，不复用任何中间帧。
      // 复用 refreshConfigCards，兄弟卡同步语义单一事实源。
      await refreshConfigCards(host, req.inlineMessageId);
    } catch (err) {
      getLogger().error('[router] config 后台渲染失败:', err);
    }
  };

  state.tail = state.tail.then(task, task);
}
