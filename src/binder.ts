import { StartupContactStore } from './startup-contact.js';
import { getLogger } from './logger/index.js';

/** 入站私聊消息的绑定/授权判定结果。 */
type BindDecision = { kind: 'owner' } | { kind: 'rejected' } | { kind: 'bind_success' };

/** Owner 绑定器：首次私聊发送任意消息完成"认领"，此后仅该 userId 可用。 */
export class OwnerBinder {
  private rejectedTotal = 0;

  constructor(private readonly store: StartupContactStore) {}

  isBound(): boolean {
    return this.store.getContact() !== undefined;
  }

  /** 已绑定的 owner userId；未绑定时 undefined。 */
  boundUserId(): string | undefined {
    return this.store.getContact()?.userId;
  }

  /** 用户是否为已绑定的 owner（未绑定返回 false）。 */
  isOwner(userId: string): boolean {
    const bound = this.store.getContact()?.userId;
    return bound !== undefined && bound === userId;
  }

  /** 累计被拒（非 owner）消息/卡片数，用于 DoS 可观测。 */
  get rejectedCount(): number {
    return this.rejectedTotal;
  }

  /**
   * 对入站私聊消息做绑定/授权判定，含副作用：- `owner`：放行，调用方继续正常处理- `rejected`：已绑定但非
   * owner，静默丢弃（计数 + debug）- `bind_success`：未绑定收到首条消息，写入绑定（任意消…
   */
  authorize(userId: string, chatId: string): BindDecision {
    const bound = this.store.getContact();
    // 只有 chatId 没有 userId 的记录（老版本写入/手改文件）视同未绑定：
    // bound.userId === undefined 时任何真实 openId 都判不等，一切消息被
    // 静默 rejected 且永远无法重新认领——用户只能靠文档提示删文件。
    if (bound && bound.userId === undefined) {
      getLogger().warn(
        '[binder] startup contact has chatId but no userId; treating as unbound (re-claimable)',
      );
    } else if (bound) {
      if (userId === bound.userId) return { kind: 'owner' };
      this.rejectedTotal++;
      getLogger().debug(
        `[binder] rejected message from ${userId} (total rejected=${this.rejectedCount})`,
      );
      return { kind: 'rejected' };
    }

    // 未绑定：任意内容即绑定（首条消息完成认领）
    this.store.save({ chatId, userId });
    getLogger().info(`[binder] owner bound: userId=${userId} chatId=${chatId}`);
    return { kind: 'bind_success' };
  }

  /** 卡片操作被拒时计数（与消息路径共用计数器）。 */
  recordRejectedCardAction(userId: string): void {
    this.rejectedTotal++;
    getLogger().debug(
      `[binder] rejected card action from ${userId} (total rejected=${this.rejectedCount})`,
    );
  }
}

/** 控制台绑定引导文案（首次未绑定时输出到 stderr；守护模式下被 watchdog 重定向到 daemon 日志）。 */
export function formatBindGuidance(): string {
  return [
    '',
    '🔒 首次绑定',
    '请在飞书私聊本应用，发送任意消息完成绑定：',
    '',
    '绑定后仅该账号可使用本应用。',
    '需更换账号：删除 <configDir>/startup-contact.json 后重启。',
    '',
  ].join('\n');
}
