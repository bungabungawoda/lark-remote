/** Runner 模块类型定义本文件包含所有 Agent 相关的类型定义，从 runner/index.ts 提取。 */
import type { AgentKind } from '../agent-kinds.js';
import type { AgentSessionReader } from '../session-contract.js';

// =============================================================================
// Agent Event Types
// =============================================================================

interface SystemInitEvent {
  type: 'system';
  subtype: 'init';
  session_id: string;
  cwd: string;
  model: string;
  timestamp?: string;
}

interface SystemCompactEvent {
  type: 'system';
  subtype: 'compact_boundary';
  timestamp?: string;
  compactMetadata?: {
    postTokens: number;
    preTokens: number;
  };
}

export interface ApprovalRequestedEvent {
  type: 'approval_requested';
  /** JSON-RPC id of the server request. Wire type is string | integer — keep raw. */
  requestId: number | string;
  kind: 'command' | 'file' | 'permissions' | 'question' | 'tool';
  threadId: string;
  turnId: string;
  itemId: string;
  view: ApprovalView;
  /** Per-request 审批超时覆盖（毫秒）。 */
  timeoutMs?: number;
  timestamp?: string;
}

export interface ApprovalResolvedEvent {
  type: 'approval_resolved';
  requestId: number | string;
  outcome: 'resolved' | 'expired';
  timestamp?: string;
}

/** Approval card content update (out-of-order item/started arrives late). */
export interface ApprovalViewUpdatedEvent {
  type: 'approval_view_updated';
  requestId: number | string;
  view: ApprovalView;
  timestamp?: string;
}

/** Approval expired locally (bridge-side timeout) — card should show expired UI. */
interface ApprovalExpiredEvent {
  type: 'approval_expired';
  requestId: number | string;
  timestamp?: string;
}

/** 审批决策（bridge ApprovalCoordinator → runner.respondApproval 的响应载荷）。 */
export type ApprovalAction =
  | { action: 'accept' }
  | { action: 'accept_for_session' }
  | { action: 'accept_with_execpolicy_amendment' }
  /** Claude：允许当前请求 + 本会话后续所有权限请求自动放行（允许所有）。 */
  | { action: 'accept_all' }
  /**
   * 计划审批「拒绝并附修改意见」：deny + message，Claude 留在 plan 模式
   * 按意见修订（等价 TUI「Tell Claude what to change」）。
   */
  | { action: 'decline_with_feedback'; message: string }
  /**
   * 计划审批「批准并采纳修改意见」：allow + updatedInput.plan（原计划追加
   * 意见），触发 Claude 侧 planWasEdited → tool_result 回显
   * "## Approved Plan (edited by user)"（等价 TUI shift+tab approve with feedback）。
   */
  | { action: 'accept_with_feedback'; plan: string }
  | { action: 'decline' }
  | { action: 'cancel' }
  /**
   * AskUserQuestion 答案（question → label 或 label[]）。
   * notes：Codex user_note 补充说明（question → 文本），runner 编码为
   * "user_note: <text>" 条目；其他 agent 忽略该字段。
   */
  | {
      action: 'answer';
      answers: Record<string, string | string[]>;
      notes?: Record<string, string>;
    };

/** AskUserQuestion 公共契约（Agent 无关）的单个选项。 */
interface UserQuestionOption {
  label: string;
  description?: string;
}

/**
 * AskUserQuestion 公共契约（Agent 无关）的单个问题。 — 接入约定（新 agent 接入 AskUserQuestion
 * 时在这里扩展，禁止在 coordinator / renderer / router 里写 agent 分支）： 1.
 */
export interface UserQuestion {
  /** Agent 侧问题唯一标识（Codex request_user_input 的 id 预留；Claude 无此字段）。 */
  id?: string;
  question: string;
  header?: string;
  multiSelect?: boolean;
  options: UserQuestionOption[];
  /**
   * 题面外的补充正文（DSH `AskUserQuestionItem.detail`）：plan-review 提问用它
   * 承载计划全文。渲染层折叠展示并截断，不能与 header / question 混写。
   */
  detail?: string;
  /** 是否允许自定义答案（Codex isOther 预留；当前单选渲染层恒提供 Other 输入）。 */
  isOther?: boolean;
  /** 自由文本题的输入框占位提示（渲染层自由文本题 input）。 */
  placeholder?: string;
  /** 是否渲染「补充说明（可选）」输入（Codex user_note；数据驱动无 agent 分支）。 */
  allowNote?: boolean;
  /** 当前已填写的补充说明（卡片回显；coordinator answerNote 回流）。 */
  note?: string;
  /** 当前已选选项 label（卡片渲染与多选切换用；单选在协调器内即时提交）。 */
  selected?: string[];
}

export interface ApprovalView {
  requestId: number | string;
  kind: 'command' | 'file' | 'permissions' | 'question' | 'tool';
  reason?: string;
  /**
   * Agent-agnostic scope note rendered at the top of the approval area (e.g. DSH's
   * "this grant applies to one call only"). Keep the audit reason untouched.
   */
  note?: string;
  /**
   * 提问卡顶部概要行（数据驱动，无 agent 分支）：Kimi elicitation form 的题面只在 form 级 message
   * 里合并出现，逐字段 title 可能只是短 header，概要行用于展示完整题干。
   */
  intro?: string;
  /**
   * 提问超时后是否还能在别处回答的提示（数据驱动，避免共享渲染层写死某个
   * agent 的语义：DSH 提问超时后 Web UI 仍可回答，Claude/Codex 不能）。
   */
  expiredHint?: string;
  command?: string;
  commandCwd?: string;
  /** 被审批的工具名（kind === 'tool' 时展示，如 ExitPlanMode）。 */
  toolName?: string;
  /** 计划全文（kind === 'tool' 且 toolName === 'ExitPlanMode' 时存在）。 */
  plan?: string;
  /** 计划文件路径（ExitPlanMode；input.planFilePath 或会话内跟踪所得）。 */
  planFilePath?: string;
  /** 用户已填写的计划修改意见（ExitPlanMode 反馈输入框；coordinator planFeedback 回流，卡片回显）。 */
  planFeedback?: string;
  /** 原始 input 的 JSON 字符串（kind === 'tool' 且 input 非空时展示）。 */
  toolInput?: string;
  fileChanges?: Array<{ path: string; kind: 'add' | 'update' | 'delete'; diff?: string }>;
  permissions?: {
    items: Array<{
      id: string;
      label: string;
      target: { kind: 'network' } | { kind: 'fsRead' | 'fsWrite'; path: string };
      selected: boolean;
    }>;
  };
  /** Claude AskUserQuestion 问题列表（kind === 'question' 时存在）。 */
  questions?: UserQuestion[];
  availableDecisions: string[];
  /** Raw payloads for structured decisions (e.g. acceptWithExecpolicyAmendment). */
  decisionPayloads?: Record<string, unknown>;
  /** 最近一次响应发送失败的原因。 */
  deliveryError?: string;
}

interface ThinkingContent {
  type: 'thinking';
  thinking: string;
  /** 思考块身份。 — 缺省表示"续写当前块"（块生产者必须显式给 id，避免与上一块粘连）。 */
  itemId?: string;
}

interface TextContent {
  type: 'text';
  text: string;
}

interface ToolUseContent {
  type: 'tool_use';
  id: string;
  name: string;
  input: unknown;
  /** 工具原始 title（ACP kind 映射后与 name 不同时保存；渲染层做面板副标题）。 */
  summary?: string;
}

interface ToolResultContent {
  type: 'tool_result';
  tool_use_id: string;
  content: unknown;
  is_error: boolean;
}

export type AssistantContent = ThinkingContent | TextContent | ToolUseContent;

export interface AssistantEvent {
  type: 'assistant';
  timestamp?: string;
  message: {
    content: AssistantContent[];
  };
}

/** Authoritative final answer from an agent protocol. */
export interface FinalAnswerEvent {
  type: 'final_answer';
  text: string;
  /** Source item id, used to remove the streamed progress copy of the answer. */
  itemId?: string;
  complete?: boolean;
  timestamp?: string;
}

export interface UserEvent {
  type: 'user';
  timestamp?: string;
  message: {
    content: ToolResultContent[];
  };
}

export interface ResultEvent {
  type: 'result';
  subtype: 'success' | 'error' | 'interrupted';
  session_id: string;
  timestamp?: string;
  /**
   * 本 run 的权威最终回答全文（runner 手里有一份完整文本时才填）。 — 为什么必须由 runner
   * 带过来：状态层对进度正文有 `MAX_TEXT_CHARS`（12000 字符）存储窗口，最终回答超过窗口时 blocks 里只剩尾部 +
   * `…（前 N 字符已省略）` 标记——渲染层再怎么「回答优先」也找不回被丢掉的头部。
   */
  finalAnswerText?: string;
  usage?: {
    /** Non-cached input tokens. */
    input_tokens: number;
    output_tokens: number;
    cache_read_tokens?: number;
    /** Cache-write (prompt-cache creation) tokens. Codex has none (0). */
    cache_creation_tokens?: number;
    /** Anthropic 原生命名，claude CLI 的 result 事件使用此字段名。 */
    cache_read_input_tokens?: number;
    cache_creation_input_tokens?: number;
    /** Agent-declared total; when present the display uses max(total, sum of parts). */
    total_tokens?: number;
    /** 当前模型 context window 上限（codex app-server tokenUsage.modelContextWindow
     *  透传）。仅 app-server 提供；缺省时卡片只显示绝对量、不显示百分比。 */
    context_limit?: number;
  };
  errorMessage?: string; // For auth errors and other run failures
  /** 上游明确报告认证失效（HTTP 401 / Authentication required），由 translator 打标。 */
  authFailure?: boolean;
}

/** TokenUsage = ResultEvent['usage'] without the optional wrapper. */
export type TokenUsage = NonNullable<ResultEvent['usage']>;

/** Plan event — full plan snapshot from agents that report execution plans. */
export interface PlanEvent {
  type: 'plan';
  plan: string; // whole current plan; replaces the previous snapshot
  timestamp?: string;
}

/** 运行期通知（warning、模型重路由、压缩提示等）。translator 产出，公共层无分支渲染。 */
export interface NoticeEvent {
  type: 'notice';
  level: 'info' | 'warn' | 'error';
  code?: string;
  text: string;
  timestamp?: string;
}

/** 会话元信息（ACP session_info_update / current_mode_update）。字段缺省表示本次未变。 */
export interface SessionInfoEvent {
  type: 'session_info';
  title?: string;
  mode?: string;
  timestamp?: string;
}

/** 运行期状态投影（上下文水位 / 会话累计统计）。 */
export interface RunStatusEvent {
  type: 'run_status';
  /** 已投影 token（官方口径 projectedTokens ?? pressureTokens）。 */
  contextUsed?: number;
  /** 上下文窗口上限（contextWindow）。 */
  contextLimit?: number;
  /** 会话累计步骤数（sessionStats.steps）。 */
  steps?: number;
  /** 会话累计工具耗时（毫秒，sessionStats.toolMs）。 */
  toolMs?: number;
  timestamp?: string;
}

/** 宿主是否还会自动起下一轮（进程内状态，见 {@link GoalView.activation}）。 */
type GoalActivation = 'armed' | 'disarmed';

/** 会话级长期目标（DSH `goal` 投影的渲染快照）。 */
export interface GoalView {
  id: string;
  /** 人类写下的目标全文（可能很长，渲染层负责截断/折叠）。 */
  objective: string;
  phase: 'active' | 'paused' | 'blocked' | 'complete';
  /** 已启动的轮次（最高 admitted round）。 */
  roundsStarted: number;
  /** 轮次上限；达到后 driver 把 goal 置为 blocked(round-limit)。 */
  maxGoalRounds: number;
  /** 仅在 phase='blocked' 时存在：阻断分类与人类可读原因。 */
  blockedReason?: { code: string; message: string };
  updatedAt?: number;
  /** 进程内续跑资格（宿主 `goals/get` 的 `activation`，投影里没有）。 */
  activation?: GoalActivation;
}

/**
 * goal 是否会自动续跑下一轮。 — Compact 按钮与 goal
 * 区块的文案共用这一条判据：只有"宿主马上会起下一轮"时会话才不空闲、压缩才会被拒，按钮才不能给；disarmed 的
 * active goal 不续跑，会话是空闲的，卡片照常给 Compact。
 */
export function goalWillAutoContinue(goal: GoalView | null | undefined): boolean {
  return goal?.phase === 'active' && goal.activation !== 'disarmed';
}

/**
 * 一次 goal 状态观测（seed / 变更事件 / 收尾复核共用）。 — 把探测失败降级成"没有 goal"会退回旧行为（goal
 * 还在跑、卡片却收尾），所以两者必须分开表达。
 */
export interface GoalStateEvent {
  type: 'goal_state';
  /** null = 宿主明确表示该会话没有 goal。 */
  goal: GoalView | null;
  /** false = 探测失败，`goal` 不具权威性，渲染层不得据此断言"已完成"。 */
  known: boolean;
  timestamp?: string;
}

/** 后台任务名单里的一行（宿主侧权威数据）。 */
export interface BackgroundJobRoster {
  id: string;
  label: string;
  status?: string;
  progress?: string;
}

/**
 * 运行结束后仍在后台运行的任务（终态卡展示 + 逐个停止入口）。 — 为什么必须出现在 run
 * 卡片上：后台任务的生命周期跨 turn（`bash run_in_background` 起的东西能活过 run
 * 结束），卡片收尾时如果不说，用户就以为这一轮真的结束了——机器上却还在跑。
 */
export interface BackgroundJobsEvent {
  type: 'background_jobs';
  jobs: BackgroundJobRoster[];
  timestamp?: string;
}

/** File change event — for agents that report file modifications (e.g. Codex). */
export interface FileChangeEvent {
  type: 'file_change';
  path: string;
  diff?: string; // optional diff text
  operation: 'create' | 'edit' | 'delete' | 'read';
  timestamp?: string;
}

export interface TurnStartedEvent {
  type: 'turn_started';
  threadId: string;
  turnId: string;
  operationKind: 'turn' | 'compaction';
  timestamp?: string;
}

export interface TurnDiffEvent {
  type: 'turn_diff';
  /** Thread item id this snapshot belongs to (app-server item-scoped stream). */
  itemId: string;
  /** Full accumulated assistant text snapshot for this item (replaces previous). */
  text?: string;
  /** Full accumulated reasoning snapshot for this item (replaces previous). */
  reasoning?: string;
  /** Full accumulated tool output snapshot for this item (replaces previous). */
  toolOutput?: string;
  /** Full accumulated plan text snapshot for this item (replaces previous). */
  plan?: string;
  /** Current set of file changes for this item (replaces previous). */
  fileChanges?: Array<{ path: string; kind: 'add' | 'update' | 'delete'; diff?: string }>;
  /** Authoritative completion snapshot (item/completed or turn/completed). — Never reorders blocks. */
  complete?: boolean;
  /**
   * Kimi ACP snapshot semantics: replace the existing block's anchor timestamp with THIS diff's timestamp on
   * every update (…
   */
  refreshTimestamp?: boolean;
  /** Authoritative tool status at completion (commandExecution item). */
  toolStatus?: 'ok' | 'error';
  /** 工具身份（commandExecution/mcpToolCall 等 item 首次发出时携带）。 */
  toolName?: string;
  toolInput?: Record<string, unknown>;
  toolHint?: ToolHint;
  threadId: string;
  turnId: string;
  timestamp?: string;
}

export type RunnerLifetime = 'turn' | 'workspace';

/** 工具渲染 hint：runner 自愿声明，渲染层只消费不推断。 */
export type ToolHint = 'shell' | 'file' | 'search' | 'web' | 'patch';

export type AgentEvent =
  | SystemInitEvent
  | SystemCompactEvent
  | ApprovalRequestedEvent
  | ApprovalResolvedEvent
  | ApprovalViewUpdatedEvent
  | ApprovalExpiredEvent
  | AssistantEvent
  | FinalAnswerEvent
  | UserEvent
  | ResultEvent
  | PlanEvent
  | FileChangeEvent
  | TurnStartedEvent
  | TurnDiffEvent
  | NoticeEvent
  | SessionInfoEvent
  | RunStatusEvent
  | BackgroundJobsEvent
  | GoalStateEvent;

// =============================================================================
// Runner Interface
// =============================================================================

export interface SpawnOptions {
  cwd: string;
  sessionId?: string;
  model?: string;
  effort?: string;
  /** Codex reasoning effort override (per-run, takes precedence over constructor default). */
  reasoningEffort?: string;
  settings?: string;
  /** Inbound attachments for this turn. */
  attachments?: SpawnAttachment[];
}

export interface SpawnAttachment {
  path: string;
  kind: 'image' | 'file' | 'video' | 'audio' | 'sticker';
}

/** What a stop request actually achieved. */
type StopStatus = 'withdrawn' | 'cancelled' | 'unconfirmed' | 'noop';

export interface StopOutcome {
  status: StopStatus;
  sessionId?: string;
  /** Human-readable reason for `unconfirmed` (logged, not shown verbatim). */
  detail?: string;
}

/**
 * DSH-only: a host-side turn can be cancelled by session id even when this bridge instance did not start it.
 */
export interface HostStopOutcome extends StopOutcome {
  goalPhase?: GoalView['phase'];
  goalActivation?: GoalView['activation'];
}

/**
 * Seam (§3): the contract any agent runner (claude/codex/opencode/pi/kimi/dsh) must satisfy for the
 * router/bridge.
 */
export interface Runner {
  readonly isRunning: boolean;
  readonly lifetime?: RunnerLifetime;
  dispose?(): Promise<void>;
  run(message: string, opts: SpawnOptions): AsyncGenerator<AgentEvent>;
  /**
   * Stop the running process. SIGTERM → grace → SIGKILL on the per-workspace
   * proc. `immediate: true` skips the grace period and SIGKILLs directly
   * (used by user-initiated `/stop`).
   *
   * Runners whose work is remote (DSH) return a {@link StopOutcome} instead of
   * `void` so callers can tell a confirmed stop from a best-effort request;
   * process runners keep returning `void`.
   */
  stop(opts?: { immediate?: boolean }): Promise<void | StopOutcome>;
  killOrphan(): void;
  registerExitHandlers(): void;
  /** Remove the runner from the process-level exit dispatcher. */
  unregisterExitHandlers?(): void;
}

// =============================================================================
// Multi-Agent Adapter Types
// =============================================================================

/**
 * Compact 能力声明（运行时门控的能力清单，编译期强制完整）。 — 键集就是 `AgentKind`：新增 agent 时缺一项 =
 * TypeScript 报错，必须显式回答「这个 agent 能不能压缩」。
 */
export const COMPACT_CAPABILITY: Readonly<Record<AgentKind, boolean>> = {
  claude: true,
  codex: true,
  opencode: true,
  pi: true,
  kimi: true,
  dsh: true,
  codebuddy: true,
  qoder: true,
};

/** 该 agent 是否声明支持 compact（渲染门控与执行门控共用的唯一判据）。 */
export function supportsCompact(kind: AgentKind): boolean {
  return COMPACT_CAPABILITY[kind];
}

/** AgentRunner extends Runner with agent identity and a session reader. */
export interface AgentRunner extends Runner {
  readonly kind: AgentKind;
  readonly sessionReader: AgentSessionReader;
  /** Return current status info for /status display. */
  getStatusInfo(): AgentStatusInfo;
  /** flow 字段的权威来源：live 有 input/output 用 live，否则用 jsonl。 */
  getUsageAuthority?(): 'live' | 'jsonl';
  /** 该 runner 的 result 事件是否具备 live 语义（pre-init result 处理与 session 写回）。 */
  usesLiveResultEvents?(): boolean;
  /** 回传审批决策（codex thread/permissions、ACP elicitation、DSH approval resolve）。 */
  respondApproval?(requestId: number | string, response: unknown): Promise<void>;
  /** 停止 agent 侧的一个后台任务（DSH 的 background job）。 */
  killJob?(sessionId: string, jobId: string): Promise<boolean>;
  /**
   * 订阅一个 session 的后台任务名单（整份替换），直到 `signal` abort 或宿主关闭流。 — 必须在 run
   * 结束之后仍然可用：后台任务的生命周期跨 turn，收尾那一刻的快照只能画一张会过期的卡。
   */
  watchJobs?(
    sessionId: string,
    signal: AbortSignal,
  ): AsyncIterable<ReadonlyArray<BackgroundJobRoster>>;
  /** 热更审批模式/权限预设（config.save 后推给在跑的 runner，不必重启会话）。 */
  updateApprovalMode?(settings: Record<string, unknown>): Promise<void>;
}

/** Agent self-describing status info for /status display. */
export interface AgentStatusInfo {
  /** Agent kind (claude/codex/opencode/pi/kimi/dsh). */
  kind: AgentKind;
  /** Display model name. */
  model: string;
  /** Optional provider name. */
  provider?: string;
  /** Reasoning/thinking level. */
  reasoning?: string;
  /** Agent-specific extra fields (e.g. codex.sandbox). */
  extras?: Record<string, string>;
}
