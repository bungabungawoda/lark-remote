/**
 * ACP (Agent Client Protocol) JSON-RPC Protocol Types — shared layer.
 *
 * Aligned with the real `kimi acp` protocol (kimi-code/packages/acp-server).
 * Method names and field names use the wire format exactly.
 * Only covers the methods and events needed for the integration
 * (§4 event mapping table + §5 approval + §6 compact).
 *
 * ============================================================================
 * 事件契约（translator 共享规范 —— 文档不是抽象，各家 translator 仍各自实现）
 * ============================================================================
 *
 * lark-remote 内部事件流对 ACP 系 agent（kimi acp、后续 opencode acp）的约定：
 *
 * 1. `assistant/text` 与 `assistant/thinking` 是**增量通道**：run-state 收到后
 *    向对应 item **逐字追加**文本，绝不插入分隔符。thinking 必须携带 `itemId`
 *    （wire 的 `messageId` 等块身份）：同一 itemId = 同一思考块的下一段 delta，
 *    itemId 变化才开新块。块生产者（pi）自己决定块内段落分隔。
 * 2. `turn_diff` 是**快照通道**：run-state 按 itemId **原地替换**全文（kimi ACP
 *    文本/思考固定 itemId `'text'`/`'thinking'`）。
 * 3. kimi wire 的 `content.text`（agent_message_chunk / agent_thought_chunk）
 *    是**增量 delta**（来源：kimi-code events-map.ts
 *    `assistantDeltaToSessionUpdate`）。translator 必须把 delta 累积成全文后
 *    以 `turn_diff` 快照发出——禁止把 delta 直接当快照或把全文当增量重复追加。
 * 4. `tool_call` 事件可能**没有 rawInput**（工具 lazy-create，参数在后续
 *    tool_call_update 才补齐）；translator 必须归一化为 `{}`，不得因缺失崩溃。
 * 5. `session/request_permission` 的 toolCall **不一定带 rawInput**（kimi 实测：
 *    审批门先于 tool.call.started，只有 title + content 截断摘要）；完整命令
 *    需按 toolCallId 关联审批前的流式 args 文本恢复（BaseAcpTranslator 追踪）。
 */

// =============================================================================
// JSON-RPC Base Types (shared: src/runner/common/jsonrpc/types.ts)
// =============================================================================

export type {
  JsonRpcRequest,
  JsonRpcNotification,
  JsonRpcSuccessResponse,
  JsonRpcErrorResponse,
} from '../jsonrpc/types.js';

/** Standard JSON-RPC error codes. */
export const RpcErrorCode = {
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
  /** Timeout error (custom, not standard JSON-RPC). */
  TIMEOUT_ERROR: -32000,
  /** Connection lost / transport error (custom). */
  CONNECTION_LOST: -32001,
} as const;

// =============================================================================
// Lifecycle: initialize
// Shape source: kimi-code/packages/acp-server/src/server.ts:180-182
//   + ACP SDK schema (protocolVersion required, number type)
//   + verified against kimi 0.36.0
// =============================================================================

export interface InitializeParams {
  /** Protocol version — must be 1 (number, not string). */
  protocolVersion: number;
  /** Client capabilities: declare only reverse-RPC surfaces we implement. */
  clientCapabilities: {
    fs: { readTextFile: boolean; writeTextFile: boolean };
    terminal: boolean;
    /** AskUserQuestion form channel (kimi/opencode/qoder). */
    elicitation?: { form: Record<string, never> };
    /** Client-side session features (opencode: compaction progress). */
    session?: { compaction?: Record<string, never> };
    /** Vendor gates (opencode child-session updates, codebuddy question). */
    _meta?: Record<string, unknown>;
  };
}

interface AgentInfo {
  name: string;
  version: string;
}

export interface InitializeResult {
  /** Protocol version returned by the server. */
  protocolVersion: number;
  /** Agent info — NOTE: field is `agentInfo`, NOT `serverInfo`. */
  agentInfo: AgentInfo;
  /** Authentication methods the server supports. */
  authMethods?: Array<{
    id: string;
    name?: string;
    type?: string;
    description?: string;
    args?: string[];
    env?: Record<string, string>;
    _meta?: Record<string, unknown>;
  }>;
  /** Agent capabilities declared by the server. */
  agentCapabilities?: Record<string, unknown>;
  /** Vendor metadata (opencode: `{steering:{supported:true}}`). */
  _meta?: Record<string, unknown>;
}

// =============================================================================
// ACP session modes (acp-server/src/modes.ts)
// =============================================================================

/**
 * ACP mode ids (what the server accepts in session/set_mode).
 * kimi exposes default/auto/yolo (plan not exposed in v1);
 * opencode uses agent names build/plan.
 */
export type AcpMode = 'default' | 'plan' | 'auto' | 'yolo' | 'build';

// =============================================================================
// Lifecycle: session
// Shape source: kimi-code/packages/acp-server/src/server.ts
//   session/new: line 236 (params.mcpServers consumed)
//   session/resume: line 293
//   session/set_mode: line 439 (params.modeId, NOT params.mode)
//   session/cancel: ACP spec notification (no id, no response)
//   + verified against kimi 0.36.0
// =============================================================================

export interface SessionNewParams {
  cwd: string;
  /** MCP servers config — REQUIRED (can be empty array). */
  mcpServers: unknown[];
  /** Extra roots the agent may access (advertised via sessionCapabilities). */
  additionalDirectories?: string[];
}

export interface SessionNewResult {
  sessionId: string;
  configOptions?: Record<string, unknown>;
}

export interface SessionResumeParams {
  sessionId: string;
  cwd: string;
  /** MCP servers config (optional on resume; omitted keeps existing servers). */
  mcpServers?: unknown[];
  additionalDirectories?: string[];
}

export interface SessionResumeResult {
  sessionId: string;
  configOptions?: Record<string, unknown>;
}

export interface SessionPromptParams {
  sessionId: string;
  prompt: SessionPromptContentBlock[];
}

/**
 * ACP prompt content blocks. Text is the only required channel; image is
 * advertised through `promptCapabilities.image` (kimi/opencode/codebuddy/
 * qoder handshakes all report true). Other block types are passed through
 * untouched when we have nothing better to do with them.
 */
export type SessionPromptContentBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string }
  | { type: 'resource_link'; uri: string; name?: string; mimeType?: string };

export interface SessionPromptResult {
  stopReason: 'end_turn' | 'cancelled' | string;
  /** ACP error variant (some servers use it for a subset of failures). */
  error?: unknown;
  /**
   * Vendor metadata. The real provider error may live here when `stopReason`
   * is only a coarse terminal state (CodeBuddy:
   * `_meta['codebuddy.ai/errorMessage']`).
   */
  _meta?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface SessionCancelParams {
  sessionId: string;
}

export interface SessionSetModeParams {
  sessionId: string;
  /** Parameter name is `modeId`, NOT `mode` (server.ts:439). */
  modeId: AcpMode;
}

// =============================================================================
// Notifications (server → client, via session/update)
// Shape source: kimi-code/packages/acp-server/src/events-map.ts
//   (each constructor below) + verified against kimi 0.36.0
//
// REAL envelope: {sessionId, update: {sessionUpdate: '<kind>', ...}}.
// The discriminator field is `update.sessionUpdate` — there is NO nested
// `event.type` / `event.delta` (旧实现读 params.event，
// 真实通知全部静默丢弃)。
// =============================================================================

/** Notification method names for ACP protocol. */
export const NotificationMethod = {
  /** Session update carries one of the event types below. */
  SESSION_UPDATE: 'session/update',
} as const;

/** Event types within session/update params. */
export const SessionEventType = {
  AGENT_MESSAGE_CHUNK: 'agent_message_chunk',
  AGENT_THOUGHT_CHUNK: 'agent_thought_chunk',
  TOOL_CALL: 'tool_call',
  TOOL_CALL_UPDATE: 'tool_call_update',
  PLAN: 'plan',
  PLAN_UPDATE: 'plan_update',
  PLAN_REMOVED: 'plan_removed',
  USER_MESSAGE_CHUNK: 'user_message_chunk',
  AVAILABLE_COMMANDS_UPDATE: 'available_commands_update',
  SESSION_INFO_UPDATE: 'session_info_update',
  CURRENT_MODE_UPDATE: 'current_mode_update',
  CONFIG_OPTION_UPDATE: 'config_option_update',
  USAGE_UPDATE: 'usage_update',
  NOTICE: 'notice',
  COMPACTION_UPDATE: 'compaction_update',
  COMPACTION_SUMMARY_CHUNK: 'compaction_summary_chunk',
  SUBAGENT_UPDATE: 'subagent_update',
  SESSION_MESSAGE: 'session_message',
  SESSION_MESSAGE_CHUNK: 'session_message_chunk',
} as const;

// =============================================================================
// session/update event shapes
// Shape source: events-map.ts — assistantDeltaToSessionUpdate (line ~30),
// thinkingDeltaToSessionUpdate (line ~280), toolCallStartToSessionUpdate
// (line ~170), toolResultToSessionUpdate (line ~330),
// usageUpdateNotification (line ~505-516)
// =============================================================================

export interface AgentMessageChunkEvent {
  sessionUpdate: 'agent_message_chunk';
  /** events-map.ts:30-37 — content.text, NOT delta. */
  content: { type: 'text'; text: string };
}

export interface AgentThoughtChunkEvent {
  sessionUpdate: 'agent_thought_chunk';
  /**
   * 思考块身份。opencode acp/event.ts 用
   * `${assistantMessageID}:reasoning:${ordinal}` 标识每个 reasoning part；
   * 同 id 的连续 chunk 是同一块的 delta（loadSession 回放时该通道发整块全文）。
   */
  messageId?: string;
  /** events-map.ts:280-288 — same content.text structure (delta, not snapshot). */
  content: { type: 'text'; text: string };
}

export interface ToolCallEvent {
  sessionUpdate: 'tool_call';
  toolCallId: string;
  title: string;
  /** events-map.ts toolCallStartToSessionUpdate — rawInput is the args
   *  OBJECT (not a JSON string). */
  kind: string;
  status: 'pending' | 'in_progress' | string;
  rawInput: unknown;
  locations?: unknown[];
  content?: unknown[];
  [key: string]: unknown;
}

export interface ToolCallUpdateEvent {
  sessionUpdate: 'tool_call_update';
  toolCallId: string;
  status: 'running' | 'completed' | 'failed';
  title?: string;
  rawInput?: unknown;
  /** events-map.ts toolResultToSessionUpdate — raw output of the tool. */
  rawOutput?: string;
  locations?: unknown[];
  content?: unknown[];
  [key: string]: unknown;
}

export interface AcpPlanEvent {
  sessionUpdate: 'plan';
  entries?: unknown[];
  [key: string]: unknown;
}

export interface AvailableCommand {
  name: string;
  description?: string;
  /** kimi: `{hint}` for commands that accept free-form input. */
  input?: { hint?: string };
  [key: string]: unknown;
}

export interface AvailableCommandsUpdateEvent {
  sessionUpdate: 'available_commands_update';
  availableCommands?: AvailableCommand[];
  [key: string]: unknown;
}

export interface SessionInfoUpdateEvent {
  sessionUpdate: 'session_info_update';
  title: string | null;
  [key: string]: unknown;
}

export interface CurrentModeUpdateEvent {
  sessionUpdate: 'current_mode_update';
  currentModeId: string;
  [key: string]: unknown;
}

export interface ConfigOptionUpdateEvent {
  sessionUpdate: 'config_option_update';
  configOptions?: unknown[];
  [key: string]: unknown;
}

/** opencode compaction progress (requires clientCapabilities.session.compaction). */
export interface CompactionUpdateEvent {
  sessionUpdate: 'compaction_update';
  compactionId?: string;
  status: 'in_progress' | 'completed' | 'cancelled' | 'failed' | string;
  /** opencode 1.0+：文本片段数组；旧版本/其他 agent 可能是纯字符串或 null。 */
  summary?: string | Array<{ type?: string; text?: string }> | null;
  [key: string]: unknown;
}

/** Generic notice frame (some agents forward warning/reroute messages). */
export interface NoticeSessionEvent {
  sessionUpdate: 'notice';
  level?: 'info' | 'warn' | 'error';
  message?: string;
  text?: string;
  [key: string]: unknown;
}

export interface UsageUpdateEvent {
  sessionUpdate: 'usage_update';
  /** events-map.ts:505-516 — current context occupancy (token count).
   *  There is NO inputTokens/outputTokens split. */
  used: number;
  /** Model context window upper bound. */
  size: number;
  [key: string]: unknown;
}

type SessionUpdateEvent =
  | AgentMessageChunkEvent
  | AgentThoughtChunkEvent
  | ToolCallEvent
  | ToolCallUpdateEvent
  | AcpPlanEvent
  | AvailableCommandsUpdateEvent
  | SessionInfoUpdateEvent
  | CurrentModeUpdateEvent
  | ConfigOptionUpdateEvent
  | UsageUpdateEvent
  | CompactionUpdateEvent
  | NoticeSessionEvent;

export interface SessionUpdateNotification {
  method: 'session/update';
  params: {
    sessionId: string;
    update: SessionUpdateEvent;
  };
}

// =============================================================================
// Server Requests (approval — reverse RPC)
// Shape source: kimi-code/packages/acp-server/src/approval.ts:28-29
//   options: [{optionId, name, kind}]; optionId is opaque, echo back as-is
//   + verified against kimi 0.36.0: approve_once / approve_always / reject
// =============================================================================

export const ServerRequestMethod = {
  REQUEST_PERMISSION: 'session/request_permission',
  /** Kimi AskUserQuestion elicitation form（客户端广告 elicitation.form 时启用）。 */
  ELICITATION_CREATE: 'elicitation/create',
  /** kimi terminal 工具 reverse RPC：Bash 执行下放客户端（acp-terminal）。 */
  TERMINAL_CREATE: 'terminal/create',
  TERMINAL_OUTPUT: 'terminal/output',
  TERMINAL_WAIT_FOR_EXIT: 'terminal/wait_for_exit',
  TERMINAL_KILL: 'terminal/kill',
  TERMINAL_RELEASE: 'terminal/release',
} as const;

export interface PermissionOption {
  /** Opaque option identifier — echo back in response outcome.optionId. */
  optionId: string;
  /** Human-readable option name. */
  name: string;
  /** Option kind: 'approve_once'/'allow_once', 'approve_always'/'allow_always', 'reject'/'reject_once'. */
  kind: string;
}

export interface RequestPermissionParams {
  sessionId: string;
  /**
   * Approval target. Divergence by server:
   *  - kimi 0.42: {toolCallId, title: toolName, content: [truncated summary
   *    text]} — NO rawInput; the approval gate fires BEFORE tool.call.started,
   *    so the full args only exist in the pre-approval tool_call/_update
   *    streaming deltas (correlate by toolCallId, see BaseAcpTranslator).
   *  - opencode: {toolCallId, title: full command for bash/shell, rawInput:
   *    full input object} — title/rawInput are directly usable.
   */
  toolCall?: {
    toolCallId?: string;
    title?: string;
    rawInput?: unknown;
    content?: unknown[];
    [key: string]: unknown;
  };
  options: PermissionOption[];
  /** Question elicitation marker: true when this is a question rather than
   *  a tool approval (§5.4). Identified by absence of toolCall and/or presence
   *  of options with Skip semantics. */
  isQuestion?: boolean;
  [key: string]: unknown;
}

export interface RequestPermissionResponse {
  outcome: {
    outcome: 'selected' | 'cancelled';
    optionId?: string;
  };
}

// =============================================================================
// Elicitation（Kimi AskUserQuestion form 通道）
// 形状来源：kimi-code/packages/acp-server/src/question.ts
//   questionRequestToElicitationParams / elicitationResponseToQuestionAnswers
// =============================================================================

export interface ElicitationEnumOption {
  const: string;
  title?: string;
  description?: string;
}

export interface ElicitationPropertySchema {
  type: 'string' | 'array';
  title?: string;
  description?: string;
  minItems?: number;
  oneOf?: ElicitationEnumOption[];
  items?: { anyOf?: ElicitationEnumOption[] };
}

export interface ElicitationCreateParams {
  sessionId: string;
  toolCallId?: string;
  mode: 'form';
  message?: string;
  requestedSchema: {
    type: 'object';
    required?: string[];
    properties: Record<string, ElicitationPropertySchema>;
  };
}

export interface ElicitationCreateResponse {
  action: 'accept' | 'decline' | 'cancel';
  /** accept 时的答案，key 为 q0..qn（按问题顺序）。 */
  content?: Record<string, string | string[]>;
}

// =============================================================================
// Server Requests (terminal — Bash 下放客户端执行)
// Shape source: kimi-code/packages/acp-server/src/acp-terminal/acpTerminalRunner.ts
//   一次性 bash -c <script>，非交互 PTY、无 stdin 通道；服务端每 250ms 轮询
//   terminal/output 并自行按 emitted 偏移切片，客户端只回累计 stdout。
// =============================================================================

export interface TerminalCreateParams {
  sessionId: string;
  /** 恒为 'bash'（服务端 spawn 只接受 bash -c）。 */
  command: string;
  /** ['-c', <script>]：-c 在 args[0]，脚本在 args[1]。 */
  args: string[];
  env?: Array<{ name: string; value: string }>;
  /** 可能为 null → 回退 session cwd。 */
  cwd?: string | null;
  /** 输出缓冲上限（字节），默认 4MB。 */
  outputByteLimit?: number;
}

export interface TerminalOutputParams {
  sessionId: string;
  terminalId: string;
}

export interface TerminalWaitForExitParams {
  sessionId: string;
  terminalId: string;
}

export interface TerminalKillParams {
  sessionId: string;
  terminalId: string;
}

export interface TerminalReleaseParams {
  sessionId: string;
  terminalId: string;
}
