/** InboundAuthorizer：入站消息/媒体的统一 owner 授权入口。 */
import type { OwnerBinder } from '../binder.js';
import { getLogger } from '../logger/index.js';

type InboundAuthorization = 'owner' | 'bind_success' | 'rejected';

interface InboundAuthorizerOptions {
  binder: OwnerBinder;
  /**
   * 首次绑定时的副作用（同步设置默认 cwd + 异步发欢迎语/帮助卡）。
   * 同步部分必须在返回前完成：用户的下一条消息要能找到已写好的 cwd。
   */
  onBind: (userId: string, chatId: string) => void | Promise<void>;
}

export class InboundAuthorizer {
  private onboarding: Promise<void> | undefined;

  constructor(private readonly opts: InboundAuthorizerOptions) {}

  /** 绑定/授权判定 + 首次绑定时触发 onboarding。 */
  authorize(userId: string, chatId: string): InboundAuthorization {
    const decision = this.opts.binder.authorize(userId, chatId);
    if (decision.kind === 'bind_success' && this.onboarding === undefined) {
      // onBind 同步调用（默认 cwd 的写入必须在返回前生效，下一条消息才会命中
      // 已设置的 cwd）；只把它的异步后续（发欢迎语/帮助卡）挂到 promise 上。
      try {
        this.onboarding = Promise.resolve(this.opts.onBind(userId, chatId)).catch(
          (err: unknown) => {
            getLogger().error('[binder] onboarding failed:', err);
          },
        );
      } catch (err) {
        this.onboarding = Promise.resolve();
        getLogger().error('[binder] onboarding failed:', err);
      }
    }
    return decision.kind;
  }

  /** 等待首次绑定的 onboarding 完成（测试 / 收尾用；生产路径不阻塞）。 */
  whenBound(): Promise<void> {
    return this.onboarding ?? Promise.resolve();
  }
}
