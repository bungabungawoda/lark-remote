/**
 * Claude Runner 实现 ClaudeRunner 从「一次一跑」（claude -p <msg> --permission-mode
 * bypassPermissions）升级为长驻交互会话（--input-format stre…
 */
import type { AgentSessionReader } from '../../session-contract.js';
import {
  type AgentEvent,
  type SpawnOptions,
  type AgentRunner,
  type AgentStatusInfo,
} from '../types.js';
import { ClaudeSession } from './session.js';
import { MODEL_ID_TO_ALIAS } from '../../model-catalog.js';

/** Claude 内建压缩命令。 */
const COMPACT_COMMAND = '/compact';

/** Claude Agent Runner（长驻交互模式）。 */
export class ClaudeRunner implements AgentRunner {
  readonly kind = 'claude' as const;
  readonly lifetime = 'workspace' as const;
  readonly sessionReader: AgentSessionReader;

  private readonly session: ClaudeSession;
  private readonly defaultModel: string;
  private readonly defaultEffort: string;
  private readonly permissionMode: string;

  constructor(opts: {
    model?: string;
    effort?: string;
    settings?: string;
    stopGraceMs?: number;
    pidDir?: string;
    cwd: string;
    spawnHeartbeatMs?: number;
    /** 由组合根（`src/wiring/runners.ts`）注入，与 sessionReaderRegistry 里的**同一个**实例。 */
    sessionReader: AgentSessionReader;
    /** Claude 权限模式（官方 --permission-mode 枚举；'default'=省略参数）。 */
    permissionMode?: string;
    /** 会话级空闲回收 TTL（ms）；0=禁用。 */
    idleTtlMs?: number;
    /** 仅注入本 agent 进程树的环境覆盖。 */
    env?: NodeJS.ProcessEnv;
  }) {
    this.defaultModel = opts.model ?? 'claude-opus-4-8';
    this.defaultEffort = opts.effort ?? 'medium';
    this.permissionMode = opts.permissionMode ?? 'auto';
    this.sessionReader = opts.sessionReader;
    this.session = new ClaudeSession({
      pidDir: opts.pidDir,
      cwd: opts.cwd,
      stopGraceMs: opts.stopGraceMs,
      spawnHeartbeatMs: opts.spawnHeartbeatMs,
      permissionMode: this.permissionMode,
      settings: opts.settings,
      effort: this.defaultEffort,
      idleTtlMs: opts.idleTtlMs,
      env: opts.env,
    });
  }

  get isRunning(): boolean {
    return this.session.isRunning;
  }

  get pid(): number | undefined {
    return this.session.pid;
  }

  getStatusInfo(): AgentStatusInfo {
    const alias = MODEL_ID_TO_ALIAS[this.defaultModel] ?? this.defaultModel;
    const isHaiku = this.defaultModel.includes('haiku');
    return {
      kind: 'claude',
      model: alias,
      reasoning: isHaiku ? 'off' : this.defaultEffort,
      extras: { permissionMode: this.permissionMode },
    };
  }

  /** 每 turn 入口：委托 ClaudeSession（确保进程 → 写消息 → 消费到 result）。 */
  async *run(message: string, opts: SpawnOptions): AsyncGenerator<AgentEvent> {
    yield* this.session.run(message, opts);
  }

  /**
   * 压缩当前会话：把 CLI 内建 `/compact` 命令作为一条 user 消息写入 stream-json 通道，复用 run()
   * 的进程回收/长驻逻辑消费到 turn 终态。
   */
  async *runCompact(_message: string, opts: SpawnOptions): AsyncGenerator<AgentEvent> {
    if (!opts.sessionId) {
      throw new Error('compact requires a sessionId');
    }
    yield* this.session.run(COMPACT_COMMAND, opts);
  }

  /**
   * 审批响应：委托 ClaudeSession（stream-json 通道的 owner，claude / qoder
   * 共用同一份 ApprovalAction → control 协议映射）。
   */
  async respondApproval(requestId: number | string, response: unknown): Promise<void> {
    await this.session.respondApproval(requestId, response);
  }

  async stop(opts?: { immediate?: boolean }): Promise<void> {
    await this.session.stop(opts);
  }

  killOrphan(): void {
    this.session.killOrphan();
  }

  registerExitHandlers(): void {
    this.session.registerExitHandlers();
  }

  unregisterExitHandlers(): void {
    this.session.unregisterExitHandlers();
  }

  /** 进程级退出清理（SIGINT/SIGTERM/exit 分发器最终调 session.cleanupOnExit）。 */
  cleanupOnExit(): void {
    this.session.cleanupOnExit();
  }

  /** 释放会话（bridge 淘汰槽位时调用，进程组终止）。 */
  async dispose(): Promise<void> {
    await this.session.dispose();
  }
}
