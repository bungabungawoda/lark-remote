/**
 * OpencodeAcpRunner: workspace-lifetime runner using opencode's ACP mode
 * (`opencode acp`, JSON-RPC over stdio). Registered as the opencode agent's
 * runner.
 *
 * Flow per run: acquire persistent connection → session/new or session/resume
 * → synthetic init → session/prompt → consume session/update notifications
 * until prompt settles → result event.
 *
 * Turn/connection/compact/approval orchestration lives in BaseAcpRunner;
 * opencode-specific parts:
 * - session/set_mode applies the configured mode (build/plan; default 'build'
 *   keeps manual approvals flowing); opencode sends no set_mode notification,
 *   so the client refreshes the local mode view itself
 * - no wire.jsonl compaction polling (opencode /compact is synchronous:
 *   service.ts:555-571 summarize completes before the prompt response)
 * - text/thinking go to the assistant incremental channel (opencode wire
 *   deltas), not turn_diff snapshots
 * - OpencodeLogErrorMonitor tails opencode's own log for LLM stream errors
 *   the ACP protocol never forwards
 */

import type { AgentKind } from '../../../agent-kinds.js';
import type { AgentSessionReader } from '../../../session-contract.js';
import type { AgentStatusInfo } from '../../types.js';
import {
  ConnectionManager,
  type ConnectionManagerOptions,
} from '../../common/jsonrpc/connection-manager.js';
import { JsonRpcClient } from '../../common/jsonrpc/client.js';
import { OpencodeAcpTranslator } from './translator.js';
import {
  type SessionNewResult,
  type SessionResumeResult,
  type SessionSetModeParams,
  type ElicitationCreateResponse,
  ServerRequestMethod,
} from '../../common/acp/protocol-types.js';
import {
  OPENCODE_APPROVAL_KINDS,
  type AcpApprovalKinds,
  type AcpPendingApproval,
} from '../../common/acp/acp-approval.js';
import { encodeAnswersByIndex } from '../../question-common.js';
import { getLogger } from '../../../logger/index.js';
import { BaseAcpRunner } from '../../common/acp/base-acp-runner.js';
import { OpencodeLogErrorMonitor, resolveOpencodeLogPath } from './error-monitor.js';

// =============================================================================
// Configuration
// =============================================================================

export interface OpencodeAcpRunnerOptions {
  kind: AgentKind;
  sessionReader: AgentSessionReader;
  /** Path to the opencode binary. Defaults to `opencode`. */
  binary?: string;
  /** Environment variables. */
  env?: Record<string, string | undefined>;
  /** Args to spawn the ACP server with. Defaults to `['acp']`. Note: no
   *  explicit `--cwd` — opencode acp defaults --cwd to the process cwd, which
   *  the transport already sets to the cwd (cli/cmd/acp.ts:13-17). */
  acpArgs?: string[];
  /** Request timeout in milliseconds. */
  requestTimeoutMs?: number;
  /** Idle TTL for connection manager. */
  idleTtlMs?: number;
  /** How long to wait for turn output before failing. Defaults to 30 min. */
  turnIdleTimeoutMs?: number;
  model?: string;
  /** Configured session mode: 'build' (default) or 'plan' (opencode agent names). */
  mode?: 'build' | 'plan';
  /** Path to opencode's own log file (default: resolveOpencodeLogPath()). */
  errorMonitorLogPath?: string;
  /** Tail poll interval for the opencode log error monitor. Defaults to 2000ms. */
  errorMonitorPollIntervalMs?: number;
  /** Extra roots the agent may access (advertised via sessionCapabilities). */
  additionalDirectories?: string[];
}

/** opencode extension notification for subagent (child session) updates. */
const OPENCODE_CHILD_UPDATE_METHOD = 'opencode/session/child_update';

/** Minimal configOption shape we read back for the current session mode. */
interface SessionConfigOptionLike {
  id?: string;
  category?: string;
  currentValue?: unknown;
}

// =============================================================================
// Runner
// =============================================================================

export class OpencodeAcpRunner extends BaseAcpRunner<OpencodeAcpTranslator> {
  /** ACP usage_update 只有 context，没有 input/output：flow 走 jsonl。 */
  getUsageAuthority(): 'jsonl' {
    return 'jsonl';
  }
  /** Configured session mode applied via session/set_mode. */
  private configuredMode: 'build' | 'plan';
  /** Current session mode id, parsed from session/new|resume configOptions. */
  private currentModeId?: string;
  /** Current model value (`provider/model`), parsed from configOptions. */
  private currentModelValue?: string;
  /** Tails opencode's own log to surface LLM stream errors the ACP protocol
   *  never forwards (quota/limit errors back off for ~1h → turn would hang). */
  private readonly errorMonitor: OpencodeLogErrorMonitor;
  /** Child sessions seen this turn: id → announced (avoid a notice per update). */
  private readonly announcedChildSessions = new Set<string>();

  constructor(opts: OpencodeAcpRunnerOptions) {
    const managerOpts: ConnectionManagerOptions = {
      binary: opts.binary ?? 'opencode',
      args: opts.acpArgs ?? ['acp'],
      env: opts.env,
      requestTimeoutMs: opts.requestTimeoutMs,
      idleTtlMs: opts.idleTtlMs,
      // ACP handshake: declare no fs/terminal capabilities — opencode only
      // reads _meta['terminal-auth'] (service.ts:102) and gates edit-apply on
      // the client's fs capability (permission.ts:99-115), which we refuse.
      // elicitation.form opens AskUserQuestion (form === null/absent disables
      // the tool and the server cancels the question).
      initializeParams: {
        protocolVersion: 1,
        clientCapabilities: {
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false,
          elicitation: { form: {} },
          // opencode emits compaction_update only when the client declares it.
          session: { compaction: {} },
          _meta: { 'opencode/child-session-updates': true },
        },
      },
      onConnected: (result) => {
        this.captureInitializeResult(result);
        const version = (result as { agentInfo?: { version?: string } } | undefined)?.agentInfo
          ?.version;
        if (version) {
          getLogger().info(`[opencode-acp-runner] connected to OpenCode ${version}`);
        }
      },
    };
    super(
      {
        kind: opts.kind,
        sessionReader: opts.sessionReader,
        turnIdleTimeoutMs: opts.turnIdleTimeoutMs,
        additionalDirectories: opts.additionalDirectories,
      },
      new ConnectionManager(managerOpts),
    );
    this.model = opts.model;
    this.configuredMode = opts.mode ?? 'build';
    this.errorMonitor = new OpencodeLogErrorMonitor({
      logPath: opts.errorMonitorLogPath ?? resolveOpencodeLogPath(),
      pollIntervalMs: opts.errorMonitorPollIntervalMs,
    });
  }

  protected get logTag(): string {
    return 'opencode-acp-runner';
  }

  protected get turnTimeoutErrorMessage(): string {
    return 'opencode ACP turn timed out';
  }

  protected get turnInterruptedErrorMessage(): string {
    return 'opencode ACP turn interrupted';
  }

  protected get connectionClosedMessage(): string {
    return 'opencode ACP connection closed';
  }

  protected shouldDeferStop(): boolean {
    return !this.promptSent;
  }

  /**
   * Start watching opencode's own log for LLM stream errors of the active
   * session. opencode ACP does not surface retry/error state to the client
   * (no error/status notification type, session/list has no status field), so
   * the log is the only channel that carries the real provider error. Without
   * this, a quota error (e.g. opencode-go weekly limit) leaves session/prompt
   * pending for the full retry-after backoff (~1h) and the Feishu card hangs
   * until the idle watchdog.
   */
  private startErrorMonitor(sessionId: string): void {
    this.errorMonitor.start(sessionId, (message) => {
      getLogger().warn(
        `[${this.logTag}] opencode stream error detected (log), failing turn: ${message}`,
      );
      this.failTurn(`opencode LLM stream error: ${message}`);
    });
  }

  protected createTranslator(): OpencodeAcpTranslator {
    return new OpencodeAcpTranslator();
  }

  protected async applyTurnSettings(client: JsonRpcClient, sessionId: string): Promise<void> {
    // apply the configured mode (build/plan). If the session already
    // runs it (from session/new|resume configOptions), skip the wire call;
    // otherwise send session/set_mode and refresh the local view (opencode
    // sends no notification for set_mode).
    if (this.currentModeId !== this.configuredMode) {
      const modeParams: SessionSetModeParams = {
        sessionId,
        modeId: this.configuredMode,
      };
      try {
        await client.request('session/set_mode', modeParams);
        this.currentModeId = this.configuredMode;
      } catch (err) {
        getLogger().warn(
          `[${this.logTag}] session/set_mode failed (non-fatal): ${(err as Error).message}`,
        );
      }
    }

    // Apply the configured model (`provider/model`) via set_config_option.
    // Without this the session runs opencode's own default model (e.g.
    // opencode/big-pickle), which may be unusable: the default zen model can
    // leave session/prompt hanging with no response.
    // Non-fatal on failure (unknown model → server InvalidModelError).
    if (this.model && this.currentModelValue !== this.model) {
      try {
        await client.request('session/set_config_option', {
          sessionId,
          configId: 'model',
          value: this.model,
        });
        this.currentModelValue = this.model;
      } catch (err) {
        getLogger().warn(
          `[${this.logTag}] set_config_option model failed (non-fatal): ${(err as Error).message}`,
        );
      }
    }
  }

  /** opencode 的 option kind 候选表；默认 buildApprovalOutcome 消费它。 */
  protected override get approvalKinds(): AcpApprovalKinds {
    return OPENCODE_APPROVAL_KINDS;
  }

  /**
   * AskUserQuestion replies: the form channel expects
   * `{action:'accept', content:{q0..qn}}`; decline/cancel/超时 map to the
   * corresponding action. Non-question approvals keep the optionId mapping.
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
      const answers =
        (response as { answers?: Record<string, string | string[]> } | null)?.answers ?? {};
      return {
        action: 'accept',
        content: encodeAnswersByIndex(pending.view.questions ?? [], answers, (i) => `q${i}`),
      } satisfies ElicitationCreateResponse;
    }
    return {
      action: action === 'decline' ? 'decline' : 'cancel',
    } satisfies ElicitationCreateResponse;
  }

  /**
   * Unparseable elicitation frames must still be answered (otherwise the
   * server keeps the question tool pending forever); answer `cancel` and let
   * the model continue without an answer.
   */
  protected override handleServerRequest(
    id: number | string,
    method: string,
    params: unknown,
  ): void {
    if (method !== ServerRequestMethod.ELICITATION_CREATE) {
      super.handleServerRequest(id, method, params);
      return;
    }
    const events = this.currentTranslator?.handleServerRequest(id, method, params) ?? [];
    if (events.length === 0) {
      this.currentClient?.respond(id, { action: 'cancel' });
      getLogger().info(
        `[${this.logTag}] auto-responded cancel to unparseable elicitation requestId=${id}`,
      );
      return;
    }
    this.registerApprovalEvents(events, [], 'elicitation');
    this.pushEvents(events);
  }

  /**
   * opencode 2 is ACP client → shared background daemon. The daemon can be
   * starting or still activating location plugins when the first session is
   * created; both surface as a JSON-RPC internal error. Retry a few times
   * before failing the turn.
   *
   * 单次 attempt 自身还要等 opencode 侧超时（~10s），所以真实窗口 ≈ Σdelay +
   * 每次的等待。daemon 刚重启时 `/api/model` 会因模型目录拉取
   * 超时连续 503 约 7 分钟，旧退避 0.5/1.5/3s（合计 ~45s）全落在这段里，4 次
   * 重试无一成功。现在铺到 ~75s + 每次超时 ≈ 2 分钟，覆盖一次冷启动窗口，
   * 又不至于让真故障的用户干等太久。
   */
  protected override sessionSetupRetryDelaysMs(): number[] {
    return [500, 2000, 8000, 20000, 45000];
  }

  protected override isRetryableSessionSetupError(err: unknown): boolean {
    const message = err instanceof Error ? err.message : String(err);
    return /ServiceUnavailableError|Location plugins did not finish activating|Internal service failure|ECONNREFUSED|fetch failed/i.test(
      message,
    );
  }

  /**
   * 用户可见文案。这里刻意**不**建议 `opencode service restart`：卡住的是
   * opencode 的模型目录/位置服务冷启动，重启只会清掉刚热好的状态、重新回到
   * 同一个窗口（照提示重启两次仍然失败，等几分钟自己好了）。
   */
  protected override enrichSessionSetupError(err: unknown): Error {
    if (!this.isRetryableSessionSetupError(err)) {
      return super.enrichSessionSetupError(err);
    }
    const message = err instanceof Error ? err.message : String(err);
    return new Error(
      `opencode 后台服务尚未就绪（${message}）。这是 opencode 冷启动 / 模型目录加载期间的临时状态：等 1–2 分钟重发即可，重启服务只会重新进入同一窗口。`,
      { cause: err },
    );
  }

  getStatusInfo(): AgentStatusInfo {
    return {
      kind: this.kind,
      model: this.model ?? '(opencode-acp)',
      extras: {
        mode: 'acp',
        ...(this.currentModeId ? { sessionMode: this.currentModeId } : {}),
      },
    };
  }

  /**
   * Hot-apply a mode change to the live ACP session.
   *
   * opencode's session/set_mode sends no notification — the client refreshes
   * the local mode view itself. The local mode is always updated so
   * `getStatusInfo()` (and therefore `/s`) reflects the new value
   * immediately; when a session is connected, also re-sends session/set_mode
   * so the running session picks up the new mode without waiting for the
   * runner to be evicted/recreated. Failure is non-fatal: the next setupTurn
   * re-applies the cached mode when it differs from the session's current
   * mode.
   */
  async updateApprovalMode(settings: { mode?: 'build' | 'plan' }): Promise<void> {
    if (settings.mode !== undefined) {
      this.configuredMode = settings.mode;
      this.currentModeId = settings.mode;
    }
    await this.sendApprovalModeUpdate(this.configuredMode);
  }

  // =========================================================================
  // Internal
  // =========================================================================

  /**
   * Track the current session mode and model from a session/new|resume
   * result's configOptions (opencode buildModeSelectOption/buildModelSelectOption:
   * {id, category, currentValue}).
   */
  private trackConfigOptions(result: { configOptions?: unknown }): void {
    const options = result.configOptions;
    if (!Array.isArray(options)) return;
    const mode = (options as SessionConfigOptionLike[]).find(
      (opt) => opt?.category === 'mode' || opt?.id === 'mode',
    );
    if (typeof mode?.currentValue === 'string') {
      this.currentModeId = mode.currentValue;
    }
    const model = (options as SessionConfigOptionLike[]).find(
      (opt) => opt?.category === 'model' || opt?.id === 'model',
    );
    if (typeof model?.currentValue === 'string') {
      this.currentModelValue = model.currentValue;
    }
  }

  protected override onTurnSessionReady(sessionId: string): void {
    this.startErrorMonitor(sessionId);
  }

  protected override onSessionEstablished(result: SessionResumeResult | SessionNewResult): void {
    this.trackConfigOptions(result as { configOptions?: unknown });
  }

  protected override onClearTurnState(): void {
    this.errorMonitor.stop();
    this.announcedChildSessions.clear();
  }

  protected override handleNotification(method: string, params: unknown): void {
    if (method === OPENCODE_CHILD_UPDATE_METHOD) {
      this.handleChildSessionUpdate(params);
      return;
    }
    this.dispatchNotification(method, params);
    // config_option_update (agent-driven model/mode changes) is kept by the
    // translator; sync it into the local view so the next turn does not
    // re-send a stale set_mode/set_config_option.
    if (this.configOptions) {
      this.trackConfigOptions({ configOptions: this.configOptions });
    }
  }

  /**
   * opencode subagent activity (declared via
   * `_meta['opencode/child-session-updates']`). Child tool calls are forwarded
   * into the parent card with the child id prefixed, so a subagent's work is
   * visible without polluting the parent transcript; text deltas are ignored
   * (they belong to the child transcript). The first frame of each child adds
   * one notice line so the panel has a title.
   */
  private handleChildSessionUpdate(params: unknown): void {
    if (typeof params !== 'object' || params === null) return;
    const envelope = params as {
      rootSessionId?: string;
      childSessionId?: string;
      title?: string;
      update?: unknown;
    };
    const childSessionId = envelope.childSessionId;
    const raw = envelope.update;
    if (!childSessionId || typeof raw !== 'object' || raw === null) return;
    const update =
      (raw as { type?: string; update?: unknown }).type === 'update'
        ? (raw as { update?: unknown }).update
        : raw;
    if (typeof update !== 'object' || update === null) return;

    if (!this.announcedChildSessions.has(childSessionId)) {
      this.announcedChildSessions.add(childSessionId);
      const title = envelope.title?.trim();
      this.pushEvents([
        {
          type: 'notice',
          level: 'info',
          code: 'child-session',
          text: title ? `子会话「${title}」开始` : '子会话开始',
          timestamp: new Date().toISOString(),
        },
      ]);
    }

    const sessionUpdate = (update as { sessionUpdate?: unknown }).sessionUpdate;
    if (sessionUpdate !== 'tool_call' && sessionUpdate !== 'tool_call_update') return;
    const normalized = {
      ...(update as Record<string, unknown>),
      toolCallId: `${childSessionId}:${String((update as { toolCallId?: unknown }).toolCallId ?? '')}`,
      ...(typeof (update as { title?: unknown }).title === 'string'
        ? { title: `[子会话] ${(update as { title: string }).title}` }
        : {}),
    };
    this.dispatchNotification('session/update', {
      sessionId: envelope.rootSessionId ?? '',
      update: normalized,
    });
  }
}
