/** Runner 模块入口本文件负责： 1. */

// Re-export AgentRunner 实现（从各 agent 目录直连具体模块，不经过 barrel）
export { ClaudeRunner } from './claude/runner.js';
export { CodexAppServerRunner } from './codex/app-server/runner.js';
export { OpencodeAcpRunner } from './opencode/acp/runner.js';
export { PiRpcRunner } from './pi/rpc/runner.js';
export { KimiAcpRunner } from './kimi/acp/runner.js';
export { DshRunner } from './dsh/runner.js';
export { CodebuddyAcpRunner } from './codebuddy/acp/runner.js';
export { QoderAcpRunner } from './qoder/acp/runner.js';
export { BashProcessRunner, type BashRunner } from './bash/runner.js';

// Re-export registry
export { AgentRegistry } from './registry.js';

// =============================================================================
// 类型 re-export（从 types.ts）
//
// 会话读取契约（AgentSessionReader / AgentSession / SessionContent …）不在这里：
// 它住在中立模块 `src/session-contract.ts`，runner 与 session 同向依赖它。
// =============================================================================

export type {
  ResultEvent,
  PlanEvent,
  FileChangeEvent,
  AgentEvent,
  Runner,
  RunnerLifetime,
  AgentRunner,
  TurnStartedEvent,
  TurnDiffEvent,
  FinalAnswerEvent,
  NoticeEvent,
  SessionInfoEvent,
  SpawnOptions,
  SpawnAttachment,
  ToolHint,
  ApprovalView,
  ApprovalRequestedEvent,
  ApprovalResolvedEvent,
  BackgroundJobRoster,
  BackgroundJobsEvent,
  AssistantEvent,
  RunStatusEvent,
  UserEvent,
  GoalView,
  GoalStateEvent,
} from './types.js';
