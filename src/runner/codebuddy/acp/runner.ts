/**
 * CodebuddyAcpRunner: workspace-lifetime runner using CodeBuddy's ACP mode (`codebuddy --acp`, JSON-RPC over
 * stdio). — - 私有扩展过滤：`_meta` 带 `codebuddy.ai/teamUpdate`（团队状态）、
 * `codebuddy.ai/memberEvent`（成员消息）或 `codebuddy.ai/isCompactInternal` （compact
 * 广播）的事件不进主事件流（§9.28 子线程污染的同源教训）。
 */

import type { AgentKind } from '../../../agent-kinds.js';
import type { AgentSessionReader } from '../../../session-contract.js';
import type { AgentStatusInfo } from '../../types.js';
import { CODEBUDDY_ACP_ARGS } from '../../../config/codebuddy-catalog.js';
import {
  acpRunnerBaseOptions,
  BaseAcpRunner,
  createAcpConnectionManager,
} from '../../common/acp/base-acp-runner.js';
import { JsonRpcClient } from '../../common/jsonrpc/client.js';
import {
  CODEBUDDY_QUESTION_METHOD,
  codebuddyQuestionPermissionContext,
  CodebuddyAcpTranslator,
} from './translator.js';
import {
  type SessionResumeResult,
  type SessionNewResult,
  type SessionSetModeParams,
  type RequestPermissionParams,
  type AcpMode,
  NotificationMethod,
  ServerRequestMethod,
} from '../../common/acp/protocol-types.js';
import { CODEBUDDY_CLIENT_CAPABILITIES } from '../../../acp-protocol.js';
import {
  buildAcpPermissionOutcome,
  CODEBUDDY_APPROVAL_KINDS,
  type AcpApprovalKinds,
  type AcpPendingApproval,
} from '../../common/acp/acp-approval.js';
import { encodeAnswersByIndex } from '../../question-common.js';
import { getLogger } from '../../../logger/index.js';

/** CodeBuddy 的 AskUserQuestion 答案回传扩展方法（client → server）。 */
export const CODEBUDDY_RESOLVE_INTERRUPTION_METHOD = '_codebuddy.ai/resolveInterruption';

export interface CodebuddyAcpRunnerOptions {
  kind: AgentKind;
  sessionReader: AgentSessionReader;
  /** Path to the codebuddy binary. Defaults to `codebuddy`. */
  binary?: string;
  /** Environment variables（如 CN 版的 CODEBUDDY_INTERNET_ENVIRONMENT）。 */
  env?: Record<string, string | undefined>;
  /** Args to spawn the ACP server with. Defaults to `CODEBUDDY_ACP_ARGS`. */
  acpArgs?: string[];
  /** Request timeout in milliseconds. */
  requestTimeoutMs?: number;
  /** Idle TTL for connection manager. */
  idleTtlMs?: number;
  /** How long to wait for turn output before failing. Defaults to 30 min. */
  turnIdleTimeoutMs?: number;
  model?: string;
  /** CodeBuddy permission mode（官方 modes 枚举；'default' 省略下发）。 */
  permissionMode?: string;
  /** 思考档位（ACP thought_level；undefined = 不下发）。 */
  thinkingLevel?: string;
  /** 沙箱（ACP sandbox；undefined = 不下发）。 */
  sandbox?: boolean;
  /** Extra roots the agent may access (advertised via sessionCapabilities). */
  additionalDirectories?: string[];
}

/** session/new|resume 回读到的会话当前配置（只保留桥接会下发的三项）。 */
interface SessionCurrent {
  model?: string;
  thinkingLevel?: string;
  sandbox?: boolean;
}

/** 会话配置回读（纯函数）。 */
interface SessionConfigOption {
  id?: unknown;
  currentValue?: unknown;
}

/** 单条 configOption 折叠进 current；值必须是字符串，未知 id 忽略。 */
function mergeConfigOption(current: SessionCurrent, option: SessionConfigOption | null): void {
  if (!option) return;
  const value = option.currentValue;
  if (typeof value !== 'string') return;
  if (option.id === 'model' && current.model === undefined) current.model = value;
  if (option.id === 'thought_level') current.thinkingLevel = value;
  if (option.id === 'sandbox') current.sandbox = value === 'true';
}

export function sessionCurrentFrom(result: unknown): SessionCurrent {
  const rec = result as {
    models?: { currentModelId?: unknown };
    configOptions?: Array<SessionConfigOption | null>;
  };
  const current: SessionCurrent = {};
  const modelId = rec.models?.currentModelId;
  if (typeof modelId === 'string') current.model = modelId;
  for (const option of rec.configOptions ?? []) {
    mergeConfigOption(current, option);
  }
  return current;
}

export class CodebuddyAcpRunner extends BaseAcpRunner<CodebuddyAcpTranslator> {
  /** ACP `_meta.usage` 带逐请求 input/output：flow 用 live 的本 turn 累加。 */
  getUsageAuthority(): 'live' {
    return 'live';
  }

  private permissionMode: string;
  private readonly thinkingLevel?: string;
  private readonly sandbox?: boolean;
  /** 会话当前配置（session/new|resume 的 configOptions 回读）。 */
  private sessionCurrent?: SessionCurrent;

  /**
   * AskUserQuestion 的 request_permission 上下文：requestId → sessionId + toolCallId。 — 答案必须经
   * `_codebuddy.ai/resolveInterruption` 回传，不能只回 permission 的 optionId。
   */
  private readonly questionContexts = new Map<
    number | string,
    { sessionId: string; toolCallId: string }
  >();
  constructor(opts: CodebuddyAcpRunnerOptions) {
    super(
      acpRunnerBaseOptions(opts),
      createAcpConnectionManager(
        {
          kind: opts.kind,
          binary: opts.binary ?? 'codebuddy',
          args: opts.acpArgs ?? [...CODEBUDDY_ACP_ARGS],
          env: opts.env,
          requestTimeoutMs: opts.requestTimeoutMs,
          idleTtlMs: opts.idleTtlMs,
          clientCapabilities: CODEBUDDY_CLIENT_CAPABILITIES,
          displayName: 'CodeBuddy',
        },
        (result) => this.captureInitializeResult(result),
      ),
    );
    this.model = opts.model;
    this.permissionMode = opts.permissionMode ?? 'default';
    this.thinkingLevel = opts.thinkingLevel;
    this.sandbox = opts.sandbox;
  }

  /**
   * 回读会话当前配置（session/new|resume 都带 configOptions，真机实测字段为 currentValue；model 另有
   * models.currentModelId）。
   */
  protected override onSessionEstablished(result: SessionResumeResult | SessionNewResult): void {
    this.sessionCurrent = sessionCurrentFrom(result);
  }

  protected createTranslator(): CodebuddyAcpTranslator {
    return new CodebuddyAcpTranslator();
  }

  /** model / thought_level / sandbox 三段 set_config_option 的同构目标表。 */
  private configOptionTargets(): Array<{
    configId: 'model' | 'thought_level' | 'sandbox';
    key: 'model' | 'thinkingLevel' | 'sandbox';
    current: string | boolean | undefined;
    target: string | boolean | undefined;
    toWire: (v: string | boolean) => unknown;
  }> {
    return [
      {
        configId: 'model',
        key: 'model',
        current: this.sessionCurrent?.model,
        target: this.model || undefined,
        toWire: (v) => v,
      },
      {
        configId: 'thought_level',
        key: 'thinkingLevel',
        current: this.sessionCurrent?.thinkingLevel,
        target: this.thinkingLevel || undefined,
        toWire: (v) => v,
      },
      {
        configId: 'sandbox',
        key: 'sandbox',
        current: this.sessionCurrent?.sandbox,
        target: this.sandbox,
        toWire: (v) => (v ? 'true' : 'false'),
      },
    ];
  }

  protected async applyTurnSettings(client: JsonRpcClient, sessionId: string): Promise<void> {
    for (const { configId, key, current, target, toWire } of this.configOptionTargets()) {
      if (target === undefined || current === target) continue;
      try {
        await client.request('session/set_config_option', {
          sessionId,
          configId,
          value: toWire(target),
        });
        Object.assign((this.sessionCurrent ??= {}), { [key]: target });
      } catch (err) {
        getLogger().warn(
          `[${this.logTag}] set_config_option ${configId} failed (non-fatal): ${(err as Error).message}`,
        );
      }
    }

    // 权限模式下发：无条件发（含 'default'）。'default' 是官方 availableModes
    // 的合法 modeId；长驻连接跨 turn 复用，热切回 default 若跳过下发，旧模式
    // 会一直滞留在活会话上（kimi 的「无条件下发」教训同源）。真机实测
    // set_mode(acceptEdits) 接受并回推 current_mode_update；失败非致命。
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

  /** CodeBuddy 的 option kind 候选表；默认 buildApprovalOutcome 消费它。 */
  protected override get approvalKinds(): AcpApprovalKinds {
    return CODEBUDDY_APPROVAL_KINDS;
  }

  /**
   * `_codebuddy.ai/question` 扩展方法通道的回编（Web UI / 未来版本）： bridge 的 `{问题文本: 答案}` →
   * `{outcome:'submitted', answers:{q_0:…}}`。
   */
  protected override buildApprovalOutcome(
    action: string,
    pending: AcpPendingApproval,
    response: unknown,
  ): unknown {
    if (pending.kind !== 'question') {
      return super.buildApprovalOutcome(action, pending, response);
    }
    if (action === 'answer') {
      const answers = (response as { answers?: Record<string, string | string[]> }).answers ?? {};
      return {
        outcome: 'submitted',
        answers: encodeAnswersByIndex(pending.view.questions ?? [], answers, (i) => `q_${i}`),
      };
    }
    return { outcome: 'cancelled' };
  }

  /**
   * AskUserQuestion 在 permission 通道的答案回传：先把答案/跳过投递给
   * `_codebuddy.ai/resolveInterruption`，再结算原来的 permission 请求。 — 两条链路不能只做一条：- 只回
   * permission 的 allow（旧行为）→ AskService 收不到答案，10 分钟后超时，模型看到 "User declined"；- 只调
   * resolveInterruption → permission 请求仍挂着，工具审批不结算。
   */
  override async respondApproval(requestId: number | string, response: unknown): Promise<void> {
    const context = this.questionContexts.get(requestId);
    const pending = this.pendingApprovals.get(requestId);
    if (context && pending?.kind === 'question') {
      this.questionContexts.delete(requestId);
      await this.respondQuestionViaPermission(requestId, context, pending, response);
      return;
    }
    await super.respondApproval(requestId, response);
  }

  private async respondQuestionViaPermission(
    requestId: number | string,
    context: { sessionId: string; toolCallId: string },
    pending: AcpPendingApproval,
    response: unknown,
  ): Promise<void> {
    const action = (response as { action?: string } | null)?.action ?? 'decline';
    const rawAnswers =
      (response as { answers?: Record<string, string | string[]> } | null)?.answers ?? {};
    const answers =
      action === 'answer'
        ? encodeAnswersByIndex(pending.view.questions ?? [], rawAnswers, (i) => `q_${i}`)
        : {};
    const decision = action === 'answer' && Object.keys(answers).length > 0 ? 'allow' : 'deny';
    let delivered = false;
    try {
      const result = (await this.currentClient?.request(CODEBUDDY_RESOLVE_INTERRUPTION_METHOD, {
        sessionId: context.sessionId,
        toolCallId: context.toolCallId,
        decision,
        ...(Object.keys(answers).length > 0 ? { answers } : {}),
      })) as { resolved?: unknown; queued?: unknown } | undefined;
      // 服务端明确 resolved:false 且没有排队时视为失败；未知形状（mock/旧版）
      // 按成功处理，避免把已投递的答案误判成失败。
      delivered = !(result && result.resolved === false && result.queued !== true);
    } catch (err) {
      getLogger().warn(
        `[${this.logTag}] resolveInterruption failed requestId=${requestId}: ${
          (err as Error).message
        }`,
      );
    }
    const outcome = delivered
      ? buildAcpPermissionOutcome('accept', pending.options ?? [], CODEBUDDY_APPROVAL_KINDS)
      : { outcome: { outcome: 'cancelled' as const } };
    this.currentClient?.respond(requestId, outcome);
    this.pendingApprovals.delete(requestId);
    getLogger().info(
      `[${this.logTag}] question responded requestId=${requestId} action=${action} delivered=${delivered}`,
    );
  }

  getStatusInfo(): AgentStatusInfo {
    return {
      kind: this.kind,
      model: this.model ?? '(codebuddy-acp)',
      // 与 /config 卡片同口径：未配置时显示卡片哨兵 `default`（跟随 CodeBuddy
      // 默认），不把「会话回读的当前值」混进来——/status 反映配置态，与
      // model / permissionMode 一致。
      reasoning: this.thinkingLevel || 'default',
      extras: {
        mode: 'acp',
        permissionMode: this.permissionMode,
      },
    };
  }

  /** Hot-apply a permission-mode change to the live ACP session. */
  async updateApprovalMode(settings: { permissionMode?: string }): Promise<void> {
    if (settings.permissionMode !== undefined) {
      this.permissionMode = settings.permissionMode;
    }
    // 无条件重发（含 'default'）：'default' 是官方合法 modeId，热切回默认也
    // 必须到达活会话，否则旧模式滞留到连接回收。
    await this.sendApprovalModeUpdate(this.permissionMode);
  }

  // =========================================================================
  // Notification dispatch（server-request 兜底走 BaseAcpRunner 默认实现）
  // =========================================================================

  /** AskUserQuestion 的 extMethod 请求必须回信，否则服务端一直挂起等客户端。 */
  protected override handleServerRequest(
    id: number | string,
    method: string,
    params: unknown,
  ): void {
    if (method === CODEBUDDY_QUESTION_METHOD) {
      const events = this.currentTranslator?.handleServerRequest(id, method, params) ?? [];
      if (events.length === 0) {
        this.currentClient?.respond(id, { outcome: 'cancelled' });
        getLogger().info(
          `[${this.logTag}] auto-responded cancelled to unparseable question requestId=${id}`,
        );
        return;
      }
      // 提问帧没有 permission options；登记与推流复用基类同一套逻辑。
      this.registerApprovalEvents(events, []);
      this.pushEvents(events);
      return;
    }

    // CodeBuddy 2.181 的 AskUserQuestion 走 request_permission：先识别题目，
    // 登记 requestId → sessionId/toolCallId，答案在 respondApproval 里经
    // resolveInterruption 回传。普通权限请求继续走基类。
    if (method === ServerRequestMethod.REQUEST_PERMISSION) {
      const permission = params as RequestPermissionParams;
      const question = codebuddyQuestionPermissionContext(permission);
      if (question) {
        const events = this.currentTranslator?.handleServerRequest(id, method, params) ?? [];
        if (events.length > 0) {
          this.questionContexts.set(id, {
            sessionId: question.sessionId,
            toolCallId: question.toolCallId,
          });
          this.registerApprovalEvents(events, permission.options ?? [], 'permission');
          this.pushEvents(events);
          return;
        }
      }
    }

    super.handleServerRequest(id, method, params);
  }

  /** 轮次结束清掉未结算的提问上下文（连接长驻，不能跨轮复用 requestId）。 */
  protected override onClearTurnState(): void {
    this.questionContexts.clear();
    super.onClearTurnState();
  }

  protected override handleNotification(method: string, params: unknown): void {
    // CodeBuddy 私有扩展先过滤（Agent Teams 的团队状态/成员消息走 _meta 标记，
    // 属于成员时间线而非主对话；不滤会在 run 卡上出现无关面板）。
    if (method === NotificationMethod.SESSION_UPDATE && isCodebuddyMetaNoise(params)) {
      return;
    }
    this.dispatchNotification(method, params);
  }
}

/**
 * CodeBuddy 私有扩展噪声判定：`update._meta` 带 `codebuddy.ai/teamUpdate`
 * （团队状态推送）、`codebuddy.ai/memberEvent`（成员消息标记）或 `codebuddy.a…
 */
function isCodebuddyMetaNoise(params: unknown): boolean {
  if (typeof params !== 'object' || params === null) return false;
  const update = (params as { update?: Record<string, unknown> }).update;
  if (!update || typeof update !== 'object') return false;
  const meta = (update as { _meta?: Record<string, unknown> })._meta;
  if (!meta || typeof meta !== 'object') return false;
  return (
    'codebuddy.ai/teamUpdate' in meta ||
    'codebuddy.ai/memberEvent' in meta ||
    'codebuddy.ai/isCompactInternal' in meta
  );
}

/** bridge 的 `{问题文本: 答案}` → CodeBuddy `answers{q_0…q_n}`。 */
