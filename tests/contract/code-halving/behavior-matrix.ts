import type { AgentKind } from '../../../src/agent-kinds.js';

/**
 * Behavior matrix for the code-halving refactor.
 *
 * This is the review artifact that decides what a generic TurnEngine must
 * preserve. It is intentionally declarative: the P1-P5 migrations are only
 * allowed to delete an agent-specific implementation when the corresponding
 * cell is covered by a fixture/contract test.
 *
 * `isSessionActive` evidence differs by agent (DSH server fact vs. local
 * file-mtime heuristics); the matrix records the capability, not the strength
 * of the evidence. Strength stays documented on `AgentSessionReader`.
 */
export const CAPABILITIES = [
  'launch',
  'resume',
  'text',
  'thinking',
  'tools',
  'approvals',
  'questions',
  'compact',
  'stop',
  'usage',
  'sessionList',
  'sessionContent',
  'sessionActive',
  'backgroundJobs',
  'goal',
] as const;

export type Capability = (typeof CAPABILITIES)[number];

/** `native` embeds images as protocol content blocks; `path` only sends paths. */
export type ImageSupport = 'native' | 'path';

export interface AgentBehavior {
  capabilities: Record<Capability, boolean>;
  images: ImageSupport;
  note: string;
}

export const BEHAVIOR_MATRIX: Record<AgentKind, AgentBehavior> = {
  claude: {
    capabilities: {
      launch: true,
      resume: true,
      text: true,
      thinking: true,
      tools: true,
      approvals: true,
      questions: true,
      compact: true,
      stop: true,
      usage: true,
      sessionList: true,
      sessionContent: true,
      sessionActive: true,
      backgroundJobs: false,
      goal: false,
    },
    images: 'path',
    note: 'stream-json 双向；control_request 审批；AskUserQuestion 同通道',
  },
  codex: {
    capabilities: {
      launch: true,
      resume: true,
      text: true,
      thinking: true,
      tools: true,
      approvals: true,
      questions: true,
      compact: true,
      stop: true,
      usage: true,
      sessionList: true,
      sessionContent: true,
      sessionActive: true,
      backgroundJobs: false,
      goal: false,
    },
    images: 'path',
    note: 'app-server；子 agent 线程通知必须按 threadId 过滤',
  },
  opencode: {
    capabilities: {
      launch: true,
      resume: true,
      text: true,
      thinking: true,
      tools: true,
      approvals: true,
      questions: true,
      compact: true,
      stop: true,
      usage: true,
      sessionList: true,
      sessionContent: true,
      sessionActive: true,
      backgroundJobs: false,
      goal: false,
    },
    images: 'native',
    note: 'ACP；text delta 直通；历史走 CLI export',
  },
  pi: {
    capabilities: {
      launch: true,
      resume: true,
      text: true,
      thinking: true,
      tools: true,
      approvals: false,
      questions: false,
      compact: true,
      stop: true,
      usage: true,
      sessionList: true,
      sessionContent: true,
      sessionActive: true,
      backgroundJobs: false,
      goal: false,
    },
    images: 'path',
    note: '极简 RPC；没有审批与 AskUserQuestion',
  },
  kimi: {
    capabilities: {
      launch: true,
      resume: true,
      text: true,
      thinking: true,
      tools: true,
      approvals: true,
      questions: true,
      compact: true,
      stop: true,
      usage: true,
      sessionList: true,
      sessionContent: true,
      sessionActive: true,
      backgroundJobs: false,
      goal: false,
    },
    images: 'native',
    note: 'ACP；text 累积成 turn_diff 快照；Bash 终端下放客户端',
  },
  dsh: {
    capabilities: {
      launch: true,
      resume: true,
      text: true,
      thinking: true,
      tools: true,
      approvals: true,
      questions: true,
      compact: true,
      stop: true,
      usage: true,
      sessionList: true,
      sessionContent: true,
      sessionActive: true,
      backgroundJobs: true,
      goal: true,
    },
    images: 'path',
    note: 'HTTP/WS；goal 与后台任务是独有能力；stop 返回可确认结果',
  },
  codebuddy: {
    capabilities: {
      launch: true,
      resume: true,
      text: true,
      thinking: true,
      tools: true,
      approvals: true,
      questions: true,
      compact: true,
      stop: true,
      usage: true,
      sessionList: true,
      sessionContent: true,
      sessionActive: true,
      backgroundJobs: false,
      goal: false,
    },
    images: 'native',
    note: 'ACP；AskUserQuestion 走 extMethod；目录随登录态/区域变化',
  },
  qoder: {
    capabilities: {
      launch: true,
      resume: true,
      text: true,
      thinking: true,
      tools: true,
      approvals: true,
      questions: true,
      compact: true,
      stop: true,
      usage: true,
      sessionList: true,
      sessionContent: true,
      sessionActive: true,
      backgroundJobs: false,
      goal: false,
    },
    images: 'native',
    note: 'ACP；会话历史目录与 Claude Code 同构',
  },
};
