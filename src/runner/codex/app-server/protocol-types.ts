/**
 * Codex App Server JSON-RPC Protocol Types
 *
 * Aligned with the real `codex app-server` protocol (v2, generated via
 * `codex app-server generate-json-schema --experimental`). Method names and
 * field names use the wire format exactly: camelCase paths for methods
 * (`item/agentMessage/delta`) and snake_case only where the server requires it
 * (e.g. permission profile fields).
 *
 * 本文件是上游 schema 的完整镜像，不是"用到什么抄什么"：少数导出类型当前没有
 * consumer，是有意保留（接新通知/新方法时不必回头重抄 schema）。静态扫描再报
 * "零引用导出类型"指的就是这一批，别据此删除。
 */

// =============================================================================
// JSON-RPC Base Types (shared: src/runner/common/jsonrpc/types.ts)
// =============================================================================

export type {
  JsonRpcRequest,
  JsonRpcNotification,
  JsonRpcSuccessResponse,
  JsonRpcErrorResponse,
} from '../../common/jsonrpc/types.js';

// =============================================================================
// Lifecycle: initialize
// =============================================================================

interface ClientInfo {
  name: string;
  version: string;
}

interface InitializeCapabilities {
  experimentalApi?: boolean;
  requestAttestation?: boolean;
  optOutNotificationMethods?: string[];
  mcpServerOpenaiFormElicitation?: boolean;
}

export interface InitializeParams {
  clientInfo: ClientInfo;
  capabilities?: InitializeCapabilities;
}

export interface InitializeResult {
  serverInfo?: {
    name?: string;
    version?: string;
  };
  protocolVersion?: string;
  capabilities?: Record<string, unknown>;
}

// =============================================================================
// Sandbox / Approval enums
// =============================================================================

export type SandboxMode = 'read-only' | 'workspace-write' | 'danger-full-access';

/** Structured sandbox policy used by turn/settings updates and responses.
 *  `thread/start` and `thread/resume` still use `SandboxMode` strings. */
export interface SandboxPolicy {
  type: 'dangerFullAccess' | 'readOnly' | 'externalSandbox' | 'workspaceWrite';
  networkAccess?: boolean;
  writableRoots?: string[];
  [key: string]: unknown;
}

export type AskForApproval =
  | 'untrusted'
  | 'on-request'
  | 'never'
  | {
      granular: {
        mcp_elicitations: boolean;
        rules: boolean;
        sandbox_approval: boolean;
        request_permissions: boolean;
        skill_approval: boolean;
      };
    };

// =============================================================================
// Lifecycle: thread
// =============================================================================

export interface ThreadStartParams {
  cwd?: string | null;
  model?: string | null;
  modelProvider?: string | null;
  approvalPolicy?: AskForApproval;
  sandbox?: SandboxMode;
  permissions?: string | null;
  config?: Record<string, unknown> | null;
}

export interface ThreadStartResponse {
  thread: Thread;
  cwd: string;
  model: string;
  modelProvider: string;
  approvalPolicy: AskForApproval;
  sandbox?: SandboxPolicy | null;
}

/** Real wire shape: ThreadStatus is a discriminated object, not a string. */
type ThreadStatus =
  | { type: 'notLoaded' }
  | { type: 'idle' }
  | { type: 'systemError' }
  | { type: 'active'; activeFlags: unknown[] };

export interface ThreadResumeParams {
  threadId: string;
  cwd?: string | null;
  model?: string | null;
  modelProvider?: string | null;
  approvalPolicy?: AskForApproval;
  sandbox?: SandboxMode;
  /** Configuration overrides for the resumed thread (codex v2 wire field). */
  config?: Record<string, unknown> | null;
  /**
   * Skip full-history hydration. Without this, a paginated thread returns every
   * turn as one JSON line; long sessions exceed the transport's 10MB line
   * limit and the connection is dropped as `parse_error`. The bridge never
   * consumes `thread.turns` — history is reachable via `thread/turns/list`.
   */
  excludeTurns?: boolean;
}

/** `thread/settings/update` params (real v2 protocol). */
export interface ThreadSettingsUpdateParams {
  threadId: string;
  /** Override the approval policy for subsequent turns. */
  approvalPolicy?: AskForApproval;
  /** Override the sandbox policy for subsequent turns. */
  sandboxPolicy?: SandboxPolicy;
  /** Override the model for subsequent turns. */
  model?: string | null;
  /** Override the model provider for subsequent turns. */
  modelProvider?: string | null;
}

export interface ThreadSettingsUpdateResponse {
  // Empty success body.
}

export interface Thread {
  id: string;
  sessionId: string;
  status: ThreadStatus;
  cwd: string;
  preview: string;
  turns: Turn[];
  createdAt: number;
  updatedAt: number;
  modelProvider: string;
  cliVersion: string;
  ephemeral: boolean;
  name?: string | null;
  forkedFromId?: string | null;
  parentThreadId?: string | null;
}

// =============================================================================
// Lifecycle: turn
// =============================================================================

interface UserInput {
  type: 'text';
  text: string;
  text_elements?: unknown[];
}

export interface TurnStartParams {
  threadId: string;
  input: UserInput[];
  model?: string | null;
  effort?: string | null;
  cwd?: string | null;
  approvalPolicy?: AskForApproval;
  sandboxPolicy?: SandboxPolicy | null;
}

export interface TurnStartResponse {
  turn: Turn;
}

type TurnStatus = 'inProgress' | 'completed' | 'failed' | 'interrupted';

interface TurnError {
  message: string;
  additionalDetails?: string | null;
  codexErrorInfo?: unknown;
}

export interface Turn {
  id: string;
  items: ThreadItem[];
  status: TurnStatus;
  error?: TurnError | null;
  startedAt?: number | null;
  completedAt?: number | null;
  durationMs?: number | null;
}

// =============================================================================
// Thread items
// =============================================================================

interface AgentMessageItem {
  type: 'agentMessage';
  id: string;
  text: string;
  phase?: string | null;
}

interface ReasoningItem {
  type: 'reasoning';
  id: string;
  content?: string[];
  summary?: string[];
}

interface CommandExecutionItem {
  type: 'commandExecution';
  id: string;
  command: string;
  cwd?: string | null;
  aggregatedOutput?: string | null;
  status?: string | null;
}

interface PlanItem {
  type: 'plan';
  id: string;
  text: string;
}

interface FileChangeItem {
  type: 'fileChange';
  id: string;
  changes: FileUpdateChange[];
  status: string;
}

export interface FileUpdateChangeKind {
  type: 'add' | 'delete' | 'update';
  /** Present only on `update` kind — the move destination, if any. */
  move_path?: string | null;
}

export interface FileUpdateChange {
  path: string;
  kind: FileUpdateChangeKind;
  diff: string;
}

interface ObservationItem {
  type: 'observation';
  id: string;
  content: string;
  timestamp: number;
}

interface DiffItem {
  type: 'diff';
  id: string;
  diff: string;
  timestamp: number;
}

/** Web search item（来源：codex-rs ThreadItem::WebSearch / v2 schema）。 */
interface WebSearchItem {
  type: 'webSearch';
  id: string;
  query: string;
  action?: unknown;
}

/** MCP tool call item（来源：codex-rs ThreadItem::McpToolCall / v2 schema）。 */
export interface McpToolCallItem {
  type: 'mcpToolCall';
  id: string;
  server: string;
  tool: string;
  arguments?: Record<string, unknown>;
  result?: unknown;
  error?: unknown;
  status?: string;
}

/** Dynamic (client-registered) tool call item（来源：ThreadItem::DynamicToolCall）。 */
export interface DynamicToolCallItem {
  type: 'dynamicToolCall';
  id: string;
  tool: string;
  arguments?: Record<string, unknown>;
  status?: string;
}

export type ThreadItem =
  | AgentMessageItem
  | ReasoningItem
  | CommandExecutionItem
  | PlanItem
  | FileChangeItem
  | WebSearchItem
  | McpToolCallItem
  | DynamicToolCallItem
  | ObservationItem
  | DiffItem
  | { type: 'userMessage'; id: string; content: unknown[] }
  | { type: 'contextCompaction'; id: string; [key: string]: unknown }
  | { type: string; id: string; [key: string]: unknown };

export interface TurnPlanStep {
  step: string;
  status: 'pending' | 'inProgress' | 'completed';
}

// =============================================================================
// Notifications (server → client)
// =============================================================================

export const NotificationMethod = {
  TURN_STARTED: 'turn/started',
  TURN_COMPLETED: 'turn/completed',
  TURN_DIFF_UPDATED: 'turn/diff/updated',
  TURN_PLAN_UPDATED: 'turn/plan/updated',
  ITEM_STARTED: 'item/started',
  ITEM_COMPLETED: 'item/completed',
  AGENT_MESSAGE_DELTA: 'item/agentMessage/delta',
  REASONING_SUMMARY_TEXT_DELTA: 'item/reasoning/summaryTextDelta',
  REASONING_SUMMARY_PART_ADDED: 'item/reasoning/summaryPartAdded',
  REASONING_TEXT_DELTA: 'item/reasoning/textDelta',
  COMMAND_EXECUTION_OUTPUT_DELTA: 'item/commandExecution/outputDelta',
  FILE_CHANGE_OUTPUT_DELTA: 'item/fileChange/outputDelta',
  PLAN_DELTA: 'item/plan/delta',
  TOKEN_USAGE_UPDATED: 'thread/tokenUsage/updated',
  SERVER_REQUEST_RESOLVED: 'serverRequest/resolved',
  ERROR: 'error',
  WARNING: 'warning',
  THREAD_STARTED: 'thread/started',
  THREAD_STATUS_CHANGED: 'thread/status/changed',
  THREAD_SETTINGS_UPDATED: 'thread/settings/updated',
  THREAD_COMPACTED: 'thread/compacted',
  MODEL_REROUTED: 'model/rerouted',
} as const;

export interface TurnStartedNotification {
  method: 'turn/started';
  params: {
    threadId: string;
    turn: Turn;
  };
}

export interface TurnCompletedNotification {
  method: 'turn/completed';
  params: {
    threadId: string;
    turn: Turn;
  };
}

export interface ItemStartedNotification {
  method: 'item/started';
  params: {
    threadId: string;
    turnId: string;
    item: ThreadItem;
    startedAtMs: number;
  };
}

export interface ItemCompletedNotification {
  method: 'item/completed';
  params: {
    threadId: string;
    turnId: string;
    item: ThreadItem;
    completedAtMs: number;
  };
}

export interface AgentMessageDeltaNotification {
  method: 'item/agentMessage/delta';
  params: {
    threadId: string;
    turnId: string;
    itemId: string;
    delta: string;
  };
}

export interface ReasoningSummaryTextDeltaNotification {
  method: 'item/reasoning/summaryTextDelta';
  params: {
    threadId: string;
    turnId: string;
    itemId: string;
    delta: string;
  };
}

export interface ReasoningTextDeltaNotification {
  method: 'item/reasoning/textDelta';
  params: {
    threadId: string;
    turnId: string;
    itemId: string;
    delta: string;
    contentIndex: number;
  };
}

export interface CommandExecutionOutputDeltaNotification {
  method: 'item/commandExecution/outputDelta';
  params: {
    threadId: string;
    turnId: string;
    itemId: string;
    delta: string;
  };
}

export interface PlanDeltaNotification {
  method: 'item/plan/delta';
  params: {
    threadId: string;
    turnId: string;
    itemId: string;
    /** EXPERIMENTAL — plain-text plan delta; do not assume concatenation
     *  matches the completed plan item content. */
    delta: string;
  };
}

interface TokenUsageBreakdown {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens?: number;
  totalTokens?: number;
  cacheReadTokens?: number;
  cacheCreationTokens?: number;
}

interface ThreadTokenUsage {
  last: TokenUsageBreakdown;
  total: TokenUsageBreakdown;
  /** 当前模型 context window 上限（v2 schema 中与 last/total 平级；
   *  app-server 模式下唯一携带该信息的通道，CLI token_count 无此字段）。 */
  modelContextWindow?: number;
}

export interface ThreadTokenUsageUpdatedNotification {
  method: 'thread/tokenUsage/updated';
  params: {
    threadId: string;
    turnId: string;
    tokenUsage: ThreadTokenUsage;
  };
}

export interface ServerRequestResolvedNotification {
  method: 'serverRequest/resolved';
  params: {
    threadId: string;
    requestId: number | string;
  };
}

export interface ErrorNotification {
  method: 'error';
  params: {
    error: TurnError;
    threadId: string;
    turnId: string;
    willRetry: boolean;
  };
}

export interface WarningNotification {
  method: 'warning';
  params: {
    /** Optional thread target when the warning applies to a specific thread. */
    threadId: string | null;
    message: string;
  };
}

export interface ModelReroutedNotification {
  method: 'model/rerouted';
  params: {
    threadId: string;
    turnId: string;
    fromModel: string;
    toModel: string;
    reason: 'highRiskCyberActivity';
  };
}

export interface TurnPlanUpdatedNotification {
  method: 'turn/plan/updated';
  params: {
    threadId: string;
    turnId: string;
    explanation: string | null;
    plan: TurnPlanStep[];
  };
}

// =============================================================================
// Server Requests (approval)
// =============================================================================

export const ServerRequestMethod = {
  COMMAND_EXECUTION_APPROVAL: 'item/commandExecution/requestApproval',
  FILE_CHANGE_APPROVAL: 'item/fileChange/requestApproval',
  PERMISSIONS_APPROVAL: 'item/permissions/requestApproval',
  REQUEST_USER_INPUT: 'item/tool/requestUserInput',
} as const;

interface NetworkApprovalContext {
  host: string;
  protocol: string;
  port?: number | null;
}

export interface CommandExecutionRequestApprovalParams {
  threadId: string;
  turnId: string;
  itemId: string;
  startedAtMs: number;
  command?: string | null;
  cwd?: string | null;
  reason?: string | null;
  availableDecisions?: CommandExecutionApprovalDecision[] | null;
  networkApprovalContext?: NetworkApprovalContext | null;
  approvalId?: string | null;
}

interface NetworkPolicyAmendment {
  host: string;
  action: 'allow' | 'deny';
}

/** Real wire shape: plain-string decisions plus structured decisions. */
export type CommandExecutionApprovalDecision =
  | 'accept'
  | 'acceptForSession'
  | 'decline'
  | 'cancel'
  | { acceptWithExecpolicyAmendment: { execpolicy_amendment: string[] } }
  | { applyNetworkPolicyAmendment: { network_policy_amendment: NetworkPolicyAmendment } };

export interface FileChangeRequestApprovalParams {
  threadId: string;
  turnId: string;
  itemId: string;
  startedAtMs: number;
  grantRoot?: string | null;
  reason?: string | null;
}

export type FileChangeApprovalDecision = 'accept' | 'acceptForSession' | 'decline' | 'cancel';

type FileSystemAccessMode = 'read' | 'write' | 'deny';

interface FileSystemSandboxEntry {
  path: string;
  access: FileSystemAccessMode;
}

/** Real wire shape: `read`/`write` are legacy string arrays; `entries` is the
 *  current structured form (`[{ path, access }]`). */
interface AdditionalFileSystemPermissions {
  entries?: FileSystemSandboxEntry[] | null;
  read?: string[] | null;
  write?: string[] | null;
}

export interface AdditionalNetworkPermissions {
  enabled?: boolean | null;
}

export interface RequestPermissionProfile {
  fileSystem?: AdditionalFileSystemPermissions | null;
  network?: AdditionalNetworkPermissions | null;
}

export interface GrantedPermissionProfile {
  fileSystem?: AdditionalFileSystemPermissions | null;
  network?: AdditionalNetworkPermissions | null;
}

export interface PermissionsRequestApprovalParams {
  threadId: string;
  turnId: string;
  itemId: string;
  startedAtMs: number;
  cwd: string;
  permissions: RequestPermissionProfile;
  reason?: string | null;
}

/**
 * Codex AskUserQuestion（request_user_input）协议形状。
 * 来源：codex-rs/codex-rs/protocol/src/request_user_input.rs +
 * app-server-protocol v2/item.rs ToolRequestUserInput*（EXPERIMENTAL）。
 * isOther=true → 渲染层提供自定义答案输入；options 为 null/空 → 自由文本题。
 */
interface ToolRequestUserInputOption {
  label: string;
  description: string;
}

export interface ToolRequestUserInputQuestion {
  id: string;
  header: string;
  question: string;
  isOther: boolean;
  isSecret: boolean;
  options: ToolRequestUserInputOption[] | null;
}

export interface ToolRequestUserInputParams {
  threadId: string;
  turnId: string;
  itemId: string;
  questions: ToolRequestUserInputQuestion[];
  isBlocking: boolean;
  /** @deprecated Use `isBlocking` to decide whether the request should block. */
  autoResolutionMs: number | null;
}

/** Unsupported / ignored server request methods. */
export const UNSUPPORTED_SERVER_REQUEST_METHODS = new Set<string>([
  'mcpServer/elicitation/request',
  'item/tool/call',
  'account/chatgptAuthTokens/refresh',
  'attestation/generate',
  'applyPatchApproval',
  'execCommandApproval',
]);
