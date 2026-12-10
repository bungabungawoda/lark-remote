import { CardSession, type CardChannel } from './card-session.js';
import { renderBashCard, type BashState, type BashRenderOptions } from './bash-renderer.js';
import { keepTail } from '../common/truncate.js';

/** Store-time 输出上限（字符，层①）。 */
export const BASH_OUTPUT_STORE_CAP = 24_000;

/** Store-time 截断入口（层①/层④共用）。 */
export function capBashOutput(value: string): string {
  return keepTail(value, BASH_OUTPUT_STORE_CAP);
}

/** Streaming card session for `!` bash commands — the bash analogue of RunCardSession. */
export class BashCardSession extends CardSession<BashState, BashRenderOptions> {
  constructor(opts: {
    connector: CardChannel;
    chatId: string;
    replyTo?: string;
    runId: string;
    command: string;
    renderOptions?: BashRenderOptions;
    startTimeoutMs?: number;
    settleTimeoutMs?: number;
    /** update 合批窗口，默认 100ms（0 = 禁用合批，每 update 立即 flush）。 */
    coalesceMs?: number;
  }) {
    super(
      {
        runId: opts.runId,
        terminal: 'running',
        output: '',
        stderr: '',
        exitCode: null,
        command: opts.command,
        startedAt: Date.now(),
      },
      {
        connector: opts.connector,
        chatId: opts.chatId,
        replyTo: opts.replyTo,
        renderOptions: opts.renderOptions,
        startTimeoutMs: opts.startTimeoutMs,
        settleTimeoutMs: opts.settleTimeoutMs,
        coalesceMs: opts.coalesceMs,
      },
    );
  }

  protected get logPrefix(): string {
    return '[bash-card]';
  }

  protected get errorPrefix(): string {
    return 'bash card';
  }

  protected renderCard(state: BashState, options: BashRenderOptions): object {
    return renderBashCard(state, options);
  }

  protected isFlushableState(): boolean {
    // finish() 已把 state 转终态后，in-flight/延迟 flush 不再用旧 state patch。
    return this.state.terminal === 'running';
  }

  /** Patch the card with updated bash state (e.g. new stdout/stderr). */
  async update(patch: Partial<BashState>): Promise<void> {
    this.state = this.applyCap(patch);
    if (this.coalesceMs <= 0) {
      await this.flush();
      return;
    }
    this.scheduleFlush();
  }

  /** Transition to a terminal state and patch the card. */
  async finish(
    terminal: Exclude<BashState['terminal'], 'running'>,
    meta: { exitCode?: number | null; stderr?: string; output?: string } = {},
  ): Promise<void> {
    // 终态守卫（与 run-state 的 finishRun 首终态优先同口径）：/stop 路径
    // （bridge.interruptCurrentRun）与 executeBashInternal 的自然收尾路径会对
    // 同一张卡并发 finish——SIGKILL 后 exitCode 为 -1，自然路径的
    // finish('error', { exitCode: -1 }) 会把 interrupt 路径刚写的 'interrupted'
    // 覆盖成「执行失败」，后落者胜出且取决于时序。首终态胜出后忽略后续 finish。
    if (this.state.terminal !== 'running') {
      return;
    }
    // 终态 patch 必须排在已开始的 pre-terminal flush 之后。
    await this.prepareTerminalUpdate();
    this.state = {
      ...this.state,
      terminal,
      finishedAt: Date.now(),
      ...(meta.exitCode !== undefined ? { exitCode: meta.exitCode } : {}),
      ...(meta.stderr !== undefined ? { stderr: capBashOutput(meta.stderr) } : {}),
      ...(meta.output !== undefined ? { output: capBashOutput(meta.output) } : {}),
    };
    await this.updateCard();
    // 同 run 卡：终态帧必须真的落地，否则停止后卡片仍显示停止按钮。
    await this.confirmTerminalFrame(`runId=${this.state.runId} terminal=${terminal}`);
    this.release();
  }

  /** 合并 patch 并对 output/stderr 做 store-time 截断（层①）。 */
  private applyCap(patch: Partial<BashState>): BashState {
    return {
      ...this.state,
      ...patch,
      ...(patch.output !== undefined ? { output: capBashOutput(patch.output) } : {}),
      ...(patch.stderr !== undefined ? { stderr: capBashOutput(patch.stderr) } : {}),
    };
  }
}
