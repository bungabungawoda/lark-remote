/**
 * QoderAcpRunner: workspace-lifetime runner using Qoder's ACP mode (`qodercn --acp`, JSON-RPC over
 * stdio；1.1.84 initializ…
 */

import type { AgentSessionReader } from '../../../session-contract.js';
import type { AgentStatusInfo, SpawnOptions } from '../../types.js';
import {
  acpRunnerBaseOptions,
  BaseAcpRunner,
  createAcpConnectionManager,
} from '../../common/acp/base-acp-runner.js';
import { JsonRpcClient } from '../../common/jsonrpc/client.js';
import { QoderAcpTranslator } from './translator.js';
import { type SessionSetModeParams, type AcpMode } from '../../common/acp/protocol-types.js';
import { QODER_CLIENT_CAPABILITIES } from '../../../acp-protocol.js';
import type { AcpApprovalKinds, AcpPendingApproval } from '../../common/acp/acp-approval.js';
import { encodeQuestionAnswerOutcome } from '../../common/acp/base-translator.js';
import { normalizeQoderPermissionMode } from '../../../config/index.js';
import { getLogger } from '../../../logger/index.js';

export interface QoderAcpRunnerOptions {
  kind: 'qoder';
  sessionReader: AgentSessionReader;
  /** CLI 二进制名（CN 版 `qodercn` / 国际版 `qoder`，config cli.binary）。 */
  binary?: string;
  /** Request timeout in milliseconds. */
  requestTimeoutMs?: number;
  /** Idle TTL for connection manager（config idleTtlMinutes）。 */
  idleTtlMs?: number;
  /** How long to wait for turn output before failing. */
  turnIdleTimeoutMs?: number;
  model?: string;
  /** 推理强度（--reasoning-effort；undefined = 不下发）。 */
  reasoningEffort?: string;
  /** 显式上下文窗口 tokens（--context-window；undefined = 不下发）。 */
  contextWindow?: number;
  /** 权限模式（卡片词汇或 stream-json 旧值，下发前归一为 ACP modeId）。 */
  permissionMode?: string;
  /** Extra roots the agent may access (advertised via sessionCapabilities). */
  additionalDirectories?: string[];
  /** Environment variables. */
  env?: Record<string, string | undefined>;
}

/** ACP 标准审批 option kind（qoder 未真机验证，与 mock-acp-server 同形）。 */
const QODER_APPROVAL_KINDS: AcpApprovalKinds = {
  accept: ['allow_once', 'allow_always'],
  acceptForSession: ['allow_always'],
  decline: ['reject_once', 'reject'],
};

/**
 * /status 里上下文窗口的人话格式：1000000 → '1M'、500000 → '500K'
 * （十进制口径，与 Qoder TUI 的 1M 标注一致）；百万以下带一位小数。
 */
export function formatContextWindow(n: number): string {
  if (n >= 1_000_000) {
    const m = Math.round((n / 1_000_000) * 10) / 10;
    return `${m}M`;
  }
  if (n >= 1000) return `${Math.round(n / 1000)}K`;
  return String(n);
}

/**
 * ACP 连接的 spawn 参数：`--acp` + 模型/推理强度/上下文窗口旗标（stream-json
 * 时代验证过的下发通道），未配置不下发。纯函数（测试钉住 wire 形状）。
 */
export function qoderAcpSpawnArgs(opts: {
  model?: string;
  reasoningEffort?: string;
  contextWindow?: number;
}): string[] {
  const args = ['--acp'];
  if (opts.model) args.push('--model', opts.model);
  if (opts.reasoningEffort) args.push('--reasoning-effort', opts.reasoningEffort);
  if (opts.contextWindow) args.push('--context-window', String(opts.contextWindow));
  return args;
}

export class QoderAcpRunner extends BaseAcpRunner<QoderAcpTranslator> {
  private readonly effort?: string;
  private readonly contextWindow?: number;
  private permissionMode: string;
  /**
   * 当前连接上已 open 的会话（1.1.84 真机：turn 结束后会话保持 active，对其再发 session/resume 会被拒 "already
   * open (state=active)"）。
   */
  private connectionSessionId: string | null = null;

  constructor(opts: QoderAcpRunnerOptions) {
    super(
      acpRunnerBaseOptions(opts),
      createAcpConnectionManager(
        {
          kind: opts.kind,
          binary: opts.binary ?? 'qodercn',
          args: qoderAcpSpawnArgs(opts),
          env: opts.env,
          requestTimeoutMs: opts.requestTimeoutMs,
          idleTtlMs: opts.idleTtlMs,
          clientCapabilities: QODER_CLIENT_CAPABILITIES,
          displayName: 'Qoder',
          // 连接重建 = 全新进程，open 会话记录作废
          onConnected: () => {
            this.connectionSessionId = null;
          },
        },
        (result) => this.captureInitializeResult(result),
      ),
    );
    this.model = opts.model;
    this.effort = opts.reasoningEffort;
    this.contextWindow = opts.contextWindow;
    this.permissionMode = normalizeQoderPermissionMode(opts.permissionMode ?? 'default');
  }

  protected createTranslator(): QoderAcpTranslator {
    return new QoderAcpTranslator();
  }

  /** 权限模式下发：无条件发（含 'default'，防止长驻连接滞留旧模式——codebuddy 同源教训）。 */
  protected async applyTurnSettings(client: JsonRpcClient, sessionId: string): Promise<void> {
    const modeParams: SessionSetModeParams = {
      sessionId,
      modeId: this.permissionMode as AcpMode,
    };
    try {
      await client.request('session/set_mode', modeParams);
    } catch (err) {
      getLogger().warn(
        `[${this.logTag}] session/set_mode failed (non-fatal): ${(err as Error).message}`,
      );
    }
  }

  /** qoder ACP 的审批 option kind 未真机验证，按 ACP 标准词汇。 */
  protected override get approvalKinds(): AcpApprovalKinds {
    return QODER_APPROVAL_KINDS;
  }

  /** 提问走 elicitation form 回编；其余审批沿用 option kind 映射。 */
  protected override buildApprovalOutcome(
    action: string,
    pending: AcpPendingApproval,
    response: unknown,
  ): unknown {
    return pending.kind === 'question'
      ? encodeQuestionAnswerOutcome(action, pending, response)
      : super.buildApprovalOutcome(action, pending, response);
  }

  /**
   * 帧无法解析成问题时回 `{action:'cancel'}`（Qoder 按「用户跳过提问」继续
   * turn），而不是默认的 METHOD_NOT_FOUND。
   */
  protected override unparseableElicitationResponse(): unknown {
    return { action: 'cancel' };
  }

  /**
   * 同连接同会话直接复用（跳过 session/resume）：qoder 对已 open 的会话再 resume 会报 "already open
   * (state=active)"（2026-11-07 真机）。
   */
  protected override turnSessionPlan(
    opts: SpawnOptions,
  ):
    { mode: 'new' } | { mode: 'resume'; sessionId: string } | { mode: 'reuse'; sessionId: string } {
    if (opts.sessionId && opts.sessionId === this.connectionSessionId) {
      return { mode: 'reuse', sessionId: opts.sessionId };
    }
    return super.turnSessionPlan(opts);
  }

  /** 会话就绪（setupTurn / runCompact 共用）：登记为本连接的 open 会话。 */
  protected override onTurnSessionReady(sessionId: string, _opts: SpawnOptions): void {
    this.connectionSessionId = sessionId;
  }

  protected override onConnectionClosed(): void {
    this.connectionSessionId = null;
  }

  getStatusInfo(): AgentStatusInfo {
    return {
      kind: this.kind,
      model: this.model ?? '(qoder-acp)',
      reasoning: this.effort,
      extras: {
        mode: 'acp',
        permissionMode: this.permissionMode,
        ...(this.contextWindow !== undefined
          ? { contextWindow: formatContextWindow(this.contextWindow) }
          : {}),
      },
    };
  }

  // =========================================================================
  // Notification dispatch（server-request 兜底走 BaseAcpRunner 默认实现）
  // =========================================================================

  protected override handleNotification(method: string, params: unknown): void {
    this.dispatchNotification(method, params);
  }
}
