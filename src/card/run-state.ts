import type {
  AgentEvent,
  AssistantEvent,
  BackgroundJobRoster,
  BackgroundJobsEvent,
  RunStatusEvent,
  UserEvent,
  PlanEvent,
  FileChangeEvent,
  ResultEvent,
  ApprovalView,
  TurnStartedEvent,
  TurnDiffEvent,
  FinalAnswerEvent,
  NoticeEvent,
  SessionInfoEvent,
  ToolHint,
  GoalView,
} from '../runner/index.js';
import { keepTail, frontOmissionMarker, FRONT_OMISSION_MARKER_RE } from '../common/truncate.js';
import { asRecord } from '../common/tool-summary.js';
import type { UsageSnapshot } from '../session-contract.js';
import type { GitStateView } from '../git/index.js';

const MAX_REASONING_CHARS = 4_000;
const MAX_TEXT_CHARS = 12_000;
const MAX_TOOL_DETAIL_CHARS = 3_000;
const MAX_BLOCKS = 24;

export type RunTerminal =
  'running' | 'finalizing' | 'done' | 'error' | 'interrupted' | 'idle_timeout' | 'goal_continuing';

const RUN_TERMINAL_STATES = [
  'done',
  'error',
  'interrupted',
  'idle_timeout',
  'goal_continuing',
] as const;
export type RunFinalTerminal = (typeof RUN_TERMINAL_STATES)[number];
export type RunFooter = 'thinking' | 'tool_running' | 'streaming' | null;
type InterruptedReason = 'approval_timeout' | 'user_stop' | 'approval_cancelled';
type ToolStatus = 'running' | 'ok' | 'error';

export const isRunTerminal = (terminal: RunTerminal): terminal is RunFinalTerminal =>
  (RUN_TERMINAL_STATES as readonly RunTerminal[]).includes(terminal);
export const isRunActive = (terminal: RunTerminal): terminal is 'running' | 'finalizing' =>
  terminal === 'running' || terminal === 'finalizing';

export type ToolEntry = {
  id: string;
  name: string;
  input: unknown;
  parsedInput?: Record<string, unknown> | null;
  output?: string;
  status: ToolStatus;
  startedAt?: string;
  completedAt?: string;
  toolHint?: ToolHint;
  summary?: string;
};

type Timestamps = { timestamp?: string; completedAt?: string };
export type RunBlock =
  | ({ kind: 'thinking'; itemId?: string; content: string; active: boolean } & Timestamps)
  | ({ kind: 'text'; itemId?: string; content: string; archivedAnswer?: true } & Timestamps)
  | { kind: 'tool'; tool: ToolEntry }
  | ({ kind: 'plan'; itemId?: string; content: string; active: boolean } & Timestamps)
  | ({
      kind: 'file_change';
      itemId?: string;
      path: string;
      operation: 'create' | 'edit' | 'delete' | 'read';
      diff?: string;
    } & Timestamps);

export type RunNotice = {
  level: 'info' | 'warn' | 'error';
  code?: string;
  text: string;
  timestamp?: string;
};

type FinalAnswerState = {
  content: string;
  timestamp?: string;
  complete: boolean;
  source: 'protocol' | 'inferred';
};

export type RunState = UsageSnapshot & {
  runId: string;
  terminal: RunTerminal;
  footer: RunFooter;
  startedAt?: number;
  finishedAt?: number;
  blocks: RunBlock[];
  finalAnswer?: FinalAnswerState;
  sessionId?: string;
  resultSubtype?: 'success' | 'error' | 'interrupted';
  interruptedReason?: InterruptedReason;
  errorMsg?: string;
  idleTimeoutMinutes?: number;
  plan?: string;
  model?: string;
  notices?: RunNotice[];
  omittedBlocks?: number;
  sessionTitle?: string;
  mode?: string;
  operationKind?: 'turn' | 'compaction';
  approvals?: Array<{ view: ApprovalView; expired?: boolean }>;
  approvalExpired?: boolean;
  liveStatus?: {
    contextUsed?: number;
    contextLimit?: number;
    steps?: number;
    toolMs?: number;
  };
  backgroundJobs?: BackgroundJobRoster[];
  goal?: GoalView;
  goalKnown?: boolean;
  git?: GitStateView;
};

export type FinishMeta = UsageSnapshot & {
  resultSubtype?: 'success' | 'error' | 'interrupted';
  interruptedReason?: InterruptedReason;
  errorMsg?: string;
  idleTimeoutMinutes?: number;
};

export const createInitialRunState = (runId: string): RunState => ({
  runId,
  terminal: 'running',
  footer: 'thinking',
  startedAt: Date.now(),
  blocks: [],
});

export function reduceRunState(state: RunState, event: AgentEvent): RunState {
  const next = reduceInner(state, event);
  if (next === state) return next;
  const blocks = capStaleTextBlocks(next.blocks);
  return blocks === next.blocks ? next : { ...next, blocks };
}

type Reducer = (state: RunState, event: AgentEvent) => RunState;
const EVENT_REDUCERS = new Map<string, Reducer>([
  ['system', reduceSystem],
  ['run_status', reduceRunStatus],
  ['goal_state', reduceGoalState],
  ['background_jobs', (s, e) => ({ ...s, backgroundJobs: (e as BackgroundJobsEvent).jobs })],
  ['result', reduceResult],
  ['final_answer', reduceFinalAnswer],
  ['assistant', reduceAssistant],
  ['user', reduceToolResult],
  ['plan', reducePlan],
  ['file_change', reduceFileChange],
  ['notice', reduceNotice],
  ['session_info', reduceSessionInfo],
  ['turn_started', reduceTurnStarted],
  ['turn_diff', reduceTurnDiff],
  ['approval_requested', reduceApprovalRequested],
  ['approval_resolved', reduceApprovalResolved],
  ['approval_view_updated', reduceApprovalViewUpdated],
  ['approval_expired', reduceApprovalExpired],
]);

function reduceInner(state: RunState, event: AgentEvent): RunState {
  if (isRunTerminal(state.terminal)) return state;
  return EVENT_REDUCERS.get(event.type)?.(state, event) ?? state;
}

function reduceGoalState(state: RunState, event: AgentEvent): RunState {
  const e = event as Extract<AgentEvent, { type: 'goal_state' }>;
  return { ...state, goal: e.goal ?? undefined, goalKnown: e.known };
}

function reduceApprovalRequested(state: RunState, event: AgentEvent): RunState {
  const e = event as Extract<AgentEvent, { type: 'approval_requested' }>;
  const approvals = state.approvals ?? [];
  const item = { view: e.view, expired: false };
  const index = approvals.findIndex((a) => a.view.requestId === e.requestId);
  const next = index < 0 ? [...approvals, item] : approvals.map((a, i) => (i === index ? item : a));
  return { ...state, approvals: next };
}

function reduceApprovalResolved(state: RunState, event: AgentEvent): RunState {
  const e = event as Extract<AgentEvent, { type: 'approval_resolved' }>;
  return {
    ...state,
    approvals: (state.approvals ?? []).filter((a) => a.view.requestId !== e.requestId),
  };
}

function reduceApprovalViewUpdated(state: RunState, event: AgentEvent): RunState {
  const e = event as Extract<AgentEvent, { type: 'approval_view_updated' }>;
  return {
    ...state,
    approvals: (state.approvals ?? []).map((a) =>
      a.view.requestId === e.requestId ? { ...a, view: e.view } : a,
    ),
  };
}

function reduceApprovalExpired(state: RunState, event: AgentEvent): RunState {
  const e = event as Extract<AgentEvent, { type: 'approval_expired' }>;
  return {
    ...state,
    approvalExpired: true,
    approvals: (state.approvals ?? []).map((a) =>
      a.view.requestId === e.requestId ? { ...a, expired: true } : a,
    ),
  };
}

function reduceTurnStarted(state: RunState, event: AgentEvent): RunState {
  const e = event as TurnStartedEvent;
  if (state.terminal !== 'finalizing') {
    return { ...state, operationKind: e.operationKind, footer: state.footer ?? 'thinking' };
  }
  const prev = state.finalAnswer;
  const blocks =
    prev && prev.content.trim()
      ? [
          ...state.blocks,
          {
            kind: 'text' as const,
            content: prev.content,
            ...(prev.timestamp ? { timestamp: prev.timestamp } : {}),
            archivedAnswer: true as const,
          },
        ]
      : state.blocks;
  return withCappedBlocks(
    {
      ...state,
      terminal: 'running',
      operationKind: e.operationKind,
      resultSubtype: undefined,
      errorMsg: undefined,
      finalAnswer: undefined,
    },
    blocks,
    'thinking',
  );
}

type DiffSpec = {
  has: (e: TurnDiffEvent) => boolean;
  match: (e: TurnDiffEvent, b: RunBlock) => boolean;
  make: (e: TurnDiffEvent, ts: string | undefined, complete: boolean) => RunBlock;
  update: (e: TurnDiffEvent, ts: string | undefined, complete: boolean, b: RunBlock) => RunBlock;
  footer?: RunFooter;
  before?: (s: RunState, e: TurnDiffEvent) => RunState;
  after?: (s: RunState, e: TurnDiffEvent) => RunState;
};

const isText = (b: RunBlock) => b.kind === 'text';
const isThinking = (b: RunBlock) => b.kind === 'thinking';
const isTool = (b: RunBlock) => b.kind === 'tool';
const isPlan = (b: RunBlock) => b.kind === 'plan';
const isFileChange = (b: RunBlock) => b.kind === 'file_change';
const sameItem = (e: TurnDiffEvent, b: RunBlock) => 'itemId' in b && b.itemId === e.itemId;
const withStamp = (complete: boolean, ts: string | undefined) =>
  complete ? { completedAt: ts } : {};

const TEXT_DIFF: DiffSpec = {
  has: (e) => e.text !== undefined,
  match: (e, b) => isText(b) && sameItem(e, b),
  before: (s) => ({ ...s, blocks: markThinkingInactive(s.blocks) }),
  footer: 'streaming',
  make: (e, ts, complete) => ({
    kind: 'text',
    itemId: e.itemId,
    content: e.text!,
    timestamp: ts,
    ...withStamp(complete, ts),
  }),
  update: (e, ts, complete, b) => ({
    ...(b as Extract<RunBlock, { kind: 'text' }>),
    content: e.text!,
    ...(e.refreshTimestamp ? { timestamp: ts } : {}),
    ...withStamp(complete, ts),
  }),
};

const REASONING_DIFF: DiffSpec = {
  has: (e) => e.reasoning !== undefined,
  match: (e, b) => isThinking(b) && sameItem(e, b),
  footer: 'thinking',
  make: (e, ts, complete) => ({
    kind: 'thinking',
    itemId: e.itemId,
    content: keepTailMarked(e.reasoning!, MAX_REASONING_CHARS),
    active: !complete,
    timestamp: ts,
    ...withStamp(complete, ts),
  }),
  update: (e, ts, complete, b) => ({
    ...(b as Extract<RunBlock, { kind: 'thinking' }>),
    content: keepTailMarked(e.reasoning!, MAX_REASONING_CHARS),
    active: !complete,
    ...(e.refreshTimestamp ? { timestamp: ts } : {}),
    ...withStamp(complete, ts),
  }),
};

const TOOL_DIFF: DiffSpec = {
  has: (e) => e.toolOutput !== undefined,
  match: (e, b) => isTool(b) && b.tool.id === e.itemId,
  footer: 'tool_running',
  make: (e, ts, complete) => {
    const input = truncateDetail(stringifyUnknown(e.toolInput ?? {}));
    return {
      kind: 'tool',
      tool: {
        id: e.itemId,
        name: e.toolName ?? 'command',
        input,
        parsedInput: asRecord(input),
        ...(e.toolHint !== undefined ? { toolHint: e.toolHint } : {}),
        output: keepTail(e.toolOutput!, MAX_TOOL_DETAIL_CHARS),
        status: complete ? (e.toolStatus ?? 'ok') : 'running',
        startedAt: ts,
        ...withStamp(complete, ts),
      },
    };
  },
  update: (e, ts, complete, b) => {
    const tool = (b as Extract<RunBlock, { kind: 'tool' }>).tool;
    return {
      kind: 'tool',
      tool: {
        ...tool,
        output: keepTail(e.toolOutput!, MAX_TOOL_DETAIL_CHARS),
        status: complete ? (e.toolStatus ?? 'ok') : tool.status,
        ...withStamp(complete, ts),
      },
    };
  },
};

const planText = (e: TurnDiffEvent) => keepTailMarked(e.plan!, MAX_REASONING_CHARS * 2);
const PLAN_DIFF: DiffSpec = {
  has: (e) => e.plan !== undefined,
  match: (e, b) => isPlan(b) && sameItem(e, b),
  after: (s, e) => ({ ...s, plan: planText(e) }),
  make: (e, ts, complete) => ({
    kind: 'plan',
    itemId: e.itemId,
    content: planText(e),
    active: !complete,
    timestamp: ts,
    ...withStamp(complete, ts),
  }),
  update: (e, ts, complete, b) => ({
    ...(b as Extract<RunBlock, { kind: 'plan' }>),
    content: planText(e),
    active: !complete,
    ...withStamp(complete, ts),
  }),
};

const DIFF_SPECS = [TEXT_DIFF, REASONING_DIFF, TOOL_DIFF, PLAN_DIFF] as const;

function reduceTurnDiff(state: RunState, event: AgentEvent): RunState {
  const e = event as TurnDiffEvent;
  let next = state;
  for (const spec of DIFF_SPECS) {
    if (!spec.has(e)) continue;
    const base = spec.after
      ? spec.after(spec.before ? spec.before(next, e) : next, e)
      : spec.before
        ? spec.before(next, e)
        : next;
    const ts = e.timestamp;
    const complete = e.complete === true;
    const blocks = upsertBlock(
      base.blocks,
      (b) => spec.match(e, b),
      () => spec.make(e, ts, complete),
      (b) => spec.update(e, ts, complete, b),
      !complete,
    );
    next = withCappedBlocks(base, blocks, spec.footer);
  }
  if (e.fileChanges === undefined) return next;
  const ts = e.timestamp;
  const complete = e.complete === true;
  let blocks = next.blocks;
  for (const fc of e.fileChanges) {
    const make = (): RunBlock => ({
      kind: 'file_change',
      itemId: e.itemId,
      path: fc.path,
      operation: fc.kind === 'add' ? 'create' : fc.kind === 'delete' ? 'delete' : 'edit',
      diff: fc.diff,
      timestamp: ts,
      ...withStamp(complete, ts),
    });
    const block = make();
    blocks = upsertBlock(
      blocks,
      (b) => isFileChange(b) && sameItem(e, b) && b.path === fc.path,
      () => block,
      () => block,
      !complete,
    );
  }
  return withCappedBlocks(next, blocks);
}

function upsertBlock(
  blocks: RunBlock[],
  match: (b: RunBlock) => boolean,
  make: () => RunBlock,
  update: (b: RunBlock) => RunBlock,
  moveToEnd = false,
): RunBlock[] {
  for (let i = blocks.length - 1; i >= 0; i--) {
    if (!match(blocks[i])) continue;
    const copy = blocks.slice();
    copy[i] = update(blocks[i]);
    if (moveToEnd && i < copy.length - 1) copy.push(...copy.splice(i, 1));
    return copy;
  }
  return [...blocks, make()];
}

function reduceSystem(state: RunState, event: AgentEvent): RunState {
  const e = event as Extract<AgentEvent, { type: 'system' }>;
  if (e.subtype === 'init') {
    return { ...state, sessionId: e.session_id, model: e.model, footer: 'thinking' };
  }
  if (e.subtype === 'compact_boundary' && e.compactMetadata) {
    return {
      ...state,
      contextLength: e.compactMetadata.postTokens,
      compactCount: (state.compactCount ?? 0) + 1,
    };
  }
  return state;
}

function reduceResult(state: RunState, event: AgentEvent): RunState {
  if (state.sessionId === undefined) return state;
  const e = event as ResultEvent;
  const promoted = promoteFinalAnswer(state, 'inferred', e.finalAnswerText);
  const incoming: 'success' | 'error' | 'interrupted' = e.subtype;
  let subtype: 'success' | 'error' | 'interrupted' = 'success';
  if (promoted.resultSubtype === 'error' || incoming === 'error') subtype = 'error';
  else if (promoted.resultSubtype === 'interrupted' || incoming === 'interrupted')
    subtype = 'interrupted';
  const incomingError = incoming === 'error' ? (e.errorMessage ?? 'Agent 返回错误结果') : undefined;
  return {
    ...promoted,
    terminal: 'finalizing',
    footer: null,
    blocks: markThinkingInactive(promoted.blocks),
    resultSubtype: subtype,
    errorMsg: promoted.errorMsg ?? incomingError,
  };
}

function reduceFinalAnswer(state: RunState, event: AgentEvent): RunState {
  const e = event as FinalAnswerEvent;
  if (!e.text.trim() && !state.finalAnswer) return state;
  const blocks = e.itemId
    ? state.blocks.filter((b) => b.kind !== 'text' || b.itemId !== e.itemId)
    : state.blocks;
  return {
    ...state,
    blocks,
    finalAnswer: {
      content: e.text.trim() ? e.text : (state.finalAnswer?.content ?? ''),
      timestamp: state.finalAnswer?.timestamp ?? e.timestamp,
      complete: e.complete ?? state.finalAnswer?.complete ?? false,
      source: 'protocol',
    },
    footer: 'streaming',
  };
}

function promoteFinalAnswer(
  state: RunState,
  source: 'protocol' | 'inferred',
  authoritativeText?: string,
): RunState {
  if (state.finalAnswer) {
    return state.finalAnswer.complete
      ? state
      : { ...state, finalAnswer: { ...state.finalAnswer, complete: true } };
  }
  const fullText = authoritativeText?.trim() ? authoritativeText : undefined;
  for (let i = state.blocks.length - 1; i >= 0; i--) {
    const b = state.blocks[i];
    if (b.kind !== 'text' || b.archivedAnswer || !b.content.trim()) continue;
    return {
      ...state,
      blocks: state.blocks.filter((_, j) => j !== i),
      finalAnswer: {
        content: fullText ?? b.content,
        timestamp: b.timestamp,
        complete: true,
        source,
      },
    };
  }
  return fullText
    ? { ...state, finalAnswer: { content: fullText, complete: true, source } }
    : state;
}

export const removeBackgroundJob = (state: RunState, jobId: string): RunState => ({
  ...state,
  backgroundJobs: (state.backgroundJobs ?? []).filter((j) => j.id !== jobId),
});

const RUNNING_JOB_STATUSES = new Set(['running', 'stopping']);
const ENDED_JOB_STATUSES = new Set([
  'completed',
  'failed',
  'cancelled',
  'canceled',
  'error',
  'ended',
  'killed',
  'timeout',
]);

export const isLiveBackgroundJob = (job: BackgroundJobRoster): boolean =>
  job.status === undefined || RUNNING_JOB_STATUSES.has(job.status);

const bridgeJobStatus = (status: string) =>
  RUNNING_JOB_STATUSES.has(status) ? status : ENDED_JOB_STATUSES.has(status) ? 'ended' : status;

function syncTrackedJob(
  job: BackgroundJobRoster,
  row: BackgroundJobRoster | undefined,
): BackgroundJobRoster {
  if (!row) return job.status === 'ended' ? job : { ...job, status: 'ended' };
  if (job.status === 'ended') return job;
  const status = row.status === undefined ? job.status : bridgeJobStatus(row.status);
  const label = row.label.trim() === '' ? job.label : row.label;
  const progress = row.progress ?? job.progress;
  if (status === job.status && label === job.label && progress === job.progress) return job;
  return {
    ...job,
    label,
    ...(status === undefined ? {} : { status }),
    ...(progress === undefined ? {} : { progress }),
  };
}

export function syncBackgroundJobs(
  state: RunState,
  roster: ReadonlyArray<BackgroundJobRoster>,
): RunState {
  const tracked = state.backgroundJobs ?? [];
  const byId = new Map(roster.map((j) => [j.id, j]));
  const next = tracked.map((j) => syncTrackedJob(j, byId.get(j.id)));
  const seen = new Set(tracked.map((j) => j.id));
  for (const row of roster) {
    if (seen.has(row.id)) continue;
    if (row.status !== undefined && !RUNNING_JOB_STATUSES.has(row.status)) continue;
    next.push({
      id: row.id,
      label: row.label,
      ...(row.status === undefined ? {} : { status: row.status }),
      ...(row.progress === undefined ? {} : { progress: row.progress }),
    });
  }
  const unchanged = next.length === tracked.length && next.every((j, i) => j === tracked[i]);
  return unchanged ? state : { ...state, backgroundJobs: next };
}

export function markBackgroundJobsUnknown(state: RunState): RunState {
  const jobs = state.backgroundJobs;
  if (!jobs?.length) return state;
  let changed = false;
  const next = jobs.map((job) => {
    if (!isLiveBackgroundJob(job)) return job;
    changed = true;
    return { ...job, status: 'unknown' };
  });
  return changed ? { ...state, backgroundJobs: next } : state;
}

function reduceRunStatus(state: RunState, event: AgentEvent): RunState {
  const e = event as RunStatusEvent;
  const live = {
    ...state.liveStatus,
    ...(e.contextUsed === undefined ? {} : { contextUsed: e.contextUsed }),
    ...(e.contextLimit === undefined ? {} : { contextLimit: e.contextLimit }),
    ...(e.steps === undefined ? {} : { steps: e.steps }),
    ...(e.toolMs === undefined ? {} : { toolMs: e.toolMs }),
  };
  return {
    ...state,
    liveStatus: live,
    ...(live.contextLimit === undefined ? {} : { contextLimit: live.contextLimit }),
  };
}

function reduceAssistant(state: RunState, event: AgentEvent): RunState {
  const e = event as AssistantEvent;
  let next = state;
  for (const content of e.message.content) {
    if (content.type === 'thinking') {
      const last = next.blocks[next.blocks.length - 1];
      const prev = last?.kind === 'thinking' ? last : undefined;
      const same = prev !== undefined && prev.itemId === content.itemId;
      const blocks = same
        ? [
            ...next.blocks.slice(0, -1),
            {
              ...prev,
              content: keepTailMarked(prev.content + content.thinking, MAX_REASONING_CHARS),
              active: true,
            },
          ]
        : [
            ...markThinkingInactive(next.blocks),
            {
              kind: 'thinking' as const,
              ...(content.itemId !== undefined ? { itemId: content.itemId } : {}),
              content: keepTailMarked(content.thinking, MAX_REASONING_CHARS),
              active: true,
              timestamp: e.timestamp,
            },
          ];
      next = withCappedBlocks(next, blocks, 'thinking');
    } else if (content.type === 'text') {
      const blocks = markThinkingInactive(next.blocks);
      const last = blocks[blocks.length - 1];
      const merged =
        last?.kind === 'text' && !last.archivedAnswer
          ? [
              ...blocks.slice(0, -1),
              {
                kind: 'text' as const,
                content: last.content + content.text,
                timestamp: last.timestamp ?? e.timestamp,
              },
            ]
          : [...blocks, { kind: 'text' as const, content: content.text, timestamp: e.timestamp }];
      next = withCappedBlocks(next, merged, 'streaming');
    } else {
      const input = truncateDetail(stringifyUnknown(content.input));
      const incoming: ToolEntry = {
        id: content.id,
        name: content.name,
        input,
        parsedInput: asRecord(input),
        ...(content.summary !== undefined ? { summary: content.summary } : {}),
        status: 'running',
        startedAt: e.timestamp,
      };
      const blocks = markThinkingInactive(next.blocks);
      const index = blocks.findIndex((b) => b.kind === 'tool' && b.tool.id === content.id);
      if (index < 0) {
        next = withCappedBlocks(
          next,
          [...blocks, { kind: 'tool', tool: incoming }],
          'tool_running',
        );
      } else {
        const existing = (blocks[index] as Extract<RunBlock, { kind: 'tool' }>).tool;
        const merged = blocks.slice();
        merged[index] = { kind: 'tool', tool: mergeToolUse(existing, incoming) };
        next = { ...next, blocks: keepLatestBlocks(merged), footer: 'tool_running' };
      }
    }
  }
  return next;
}

function mergeToolUse(existing: ToolEntry, incoming: ToolEntry): ToolEntry {
  const enriched = incoming.parsedInput != null && Object.keys(incoming.parsedInput).length > 0;
  return {
    ...existing,
    input: enriched ? incoming.input : existing.input,
    parsedInput: enriched ? incoming.parsedInput : existing.parsedInput,
    name: existing.name || incoming.name,
    ...(incoming.summary !== undefined ? { summary: incoming.summary } : {}),
    startedAt: existing.startedAt ?? incoming.startedAt,
  };
}

function reduceToolResult(state: RunState, event: AgentEvent): RunState {
  const e = event as UserEvent;
  let next = state;
  for (const content of e.message.content) {
    const index = next.blocks.findIndex(
      (b) => b.kind === 'tool' && b.tool.id === content.tool_use_id,
    );
    if (index < 0) {
      if (next.footer !== 'streaming') next = { ...next, footer: 'streaming' };
      continue;
    }
    const blocks = next.blocks.slice();
    const tool = (blocks[index] as Extract<RunBlock, { kind: 'tool' }>).tool;
    blocks[index] = {
      kind: 'tool',
      tool: {
        ...tool,
        output: truncateDetail(stringifyUnknown(content.content)),
        status: content.is_error ? 'error' : 'ok',
        completedAt: e.timestamp,
      },
    };
    next = { ...next, blocks, footer: 'streaming' };
  }
  return next;
}

function reduceNotice(state: RunState, event: AgentEvent): RunState {
  const e = event as NoticeEvent;
  return {
    ...state,
    notices: [
      ...(state.notices ?? []),
      {
        level: e.level,
        ...(e.code !== undefined ? { code: e.code } : {}),
        text: e.text,
        ...(e.timestamp !== undefined ? { timestamp: e.timestamp } : {}),
      },
    ],
  };
}

function reduceSessionInfo(state: RunState, event: AgentEvent): RunState {
  const e = event as SessionInfoEvent;
  return {
    ...state,
    ...(e.title !== undefined ? { sessionTitle: e.title } : {}),
    ...(e.mode !== undefined ? { mode: e.mode } : {}),
  };
}

function reducePlan(state: RunState, event: AgentEvent): RunState {
  const e = event as PlanEvent;
  const plan = keepTailMarked(e.plan, MAX_REASONING_CHARS * 2);
  const blocks = [
    ...state.blocks.filter((b) => b.kind !== 'plan'),
    { kind: 'plan' as const, content: plan, active: true, timestamp: e.timestamp },
  ];
  return withCappedBlocks({ ...state, plan }, blocks);
}

function reduceFileChange(state: RunState, event: AgentEvent): RunState {
  const e = event as FileChangeEvent;
  return withCappedBlocks(state, [
    ...state.blocks,
    {
      kind: 'file_change',
      path: e.path,
      operation: e.operation,
      diff: e.diff,
      timestamp: e.timestamp,
    },
  ]);
}

export function finishRun(
  state: RunState,
  terminal: RunFinalTerminal,
  meta: FinishMeta = {},
): RunState {
  const promoted = promoteFinalAnswer(state, 'inferred');
  if (!isRunActive(promoted.terminal)) {
    return Object.values(meta).some((v) => v !== undefined)
      ? { ...promoted, ...sanitizeMeta(meta) }
      : promoted;
  }
  const reason =
    meta.interruptedReason ??
    (terminal === 'interrupted' && promoted.approvalExpired ? 'approval_timeout' : undefined);
  return {
    ...promoted,
    terminal,
    footer: null,
    finishedAt: promoted.finishedAt ?? Date.now(),
    blocks: markThinkingInactive(promoted.blocks),
    ...sanitizeMeta(meta),
    ...(reason !== undefined ? { interruptedReason: reason } : {}),
  };
}

function sanitizeMeta(meta: FinishMeta): Partial<FinishMeta> {
  return Object.fromEntries(
    Object.entries(meta).filter(([, v]) => v !== undefined && v !== null),
  ) as Partial<FinishMeta>;
}

const markThinkingInactive = (blocks: RunBlock[]): RunBlock[] =>
  blocks.map((b) => (b.kind === 'thinking' && b.active ? { ...b, active: false } : b));

function stringifyUnknown(value: unknown): string {
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value) ?? '';
  } catch {
    return String(value);
  }
}

function withCappedBlocks(next: RunState, blocks: RunBlock[], footer?: RunFooter): RunState {
  return {
    ...next,
    blocks: blocks.length <= MAX_BLOCKS ? blocks : blocks.slice(-MAX_BLOCKS),
    omittedBlocks: (next.omittedBlocks ?? 0) + Math.max(0, blocks.length - MAX_BLOCKS),
    ...(footer === undefined ? {} : { footer }),
  };
}

const keepLatestBlocks = (blocks: RunBlock[]): RunBlock[] =>
  blocks.length <= MAX_BLOCKS ? blocks : blocks.slice(-MAX_BLOCKS);

function capStaleTextBlocks(blocks: RunBlock[]): RunBlock[] {
  let newest = -1;
  for (let i = blocks.length - 1; i >= 0; i--) {
    if (blocks[i].kind === 'text') {
      newest = i;
      break;
    }
  }
  if (newest < 0) return blocks;
  let changed = false;
  const next = blocks.map((b, i) => {
    if (i === newest || b.kind !== 'text') return b;
    const content = keepTailMarked(b.content, MAX_TEXT_CHARS);
    if (content === b.content) return b;
    changed = true;
    return { ...b, content };
  });
  return changed ? next : blocks;
}

function keepTailMarked(value: string, maxChars: number): string {
  const prior = FRONT_OMISSION_MARKER_RE.exec(value);
  const dropped = prior ? Number(prior[1]) : 0;
  const body = prior ? value.slice(prior[0].length) : value;
  if (dropped === 0 && body.length <= maxChars) return value;
  const base = dropped + body.length - maxChars + 12;
  let total = Math.max(dropped, base);
  for (;;) {
    const next = Math.max(dropped, base + String(total).length);
    if (next === total) break;
    total = next;
  }
  return frontOmissionMarker(total) + body.slice(total - dropped);
}

const truncateDetail = (value: string): string =>
  value.length <= MAX_TOOL_DETAIL_CHARS
    ? value
    : `${value.slice(0, MAX_TOOL_DETAIL_CHARS)}…（已截断）`;
