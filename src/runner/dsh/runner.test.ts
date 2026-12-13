/**
 * DshRunner + DshClient + translator tests against a fake DSH HTTP server.
 *
 * All fixtures use synthetic data (AABB UUIDs, /home/user/project, generic
 * tool names) — no real agent sessions.
 */

import { describe, it, expect, afterEach } from 'vitest';
import path from 'node:path';
import { currentPlatform, isWin32 } from '../../../src/platform/select.js';
import { DshRunner } from './runner.js';
import { dshQuestionsOf, isTimedQuestionRequest } from './client.js';
import { DshInflightStore, reconcileInflightDshRuns } from './inflight.js';
import { DshApprovalTracker } from './approval.js';
import { DshTranslator, mapUsage } from './translator.js';
import { createInitialRunState, reduceRunState } from '../../../src/card/run-state.js';
import { FakeDshServer } from '../../../tests/lib/fake-dsh-server.js';
import { makeTempDir } from '../../../tests/lib/temp-dir.js';
import { sleep, waitFor } from '../../../tests/lib/wait-for.js';
import type { DshDaemon } from './daemon.js';
import type { DshAssistantStreamFrame, DshSessionEvent } from '../../dsh/types.js';
import type { AgentSessionReader } from '../../session-contract.js';
import type { AgentEvent } from '../types.js';

const CWD = '/home/user/project';
const SID = 'aaaaaaaa-1111-2222-3333-444444444444';
const NO_CREDENTIALS_FILE = '/nonexistent/lark-remote-test/.credentials.yaml';

const stubReader: AgentSessionReader = {
  listSessions: () => ({ sessions: [], total: 0 }),
  getNewestSession: () => null,
  readSessionContent: () => ({ events: [] }),
  isSessionActive: () => false,
};

function textChunk(delta: string, seq: number): DshSessionEvent {
  return {
    type: 'assistant/chunk',
    seq,
    time: 1700000000000,
    data: { turn: 0, step: 0, chunk: { type: 'text-delta', index: 0, text: delta } },
  };
}

function reasoningChunk(delta: string, seq: number): DshSessionEvent {
  return {
    type: 'assistant/chunk',
    seq,
    time: 1700000000000,
    data: { turn: 0, step: 0, chunk: { type: 'reasoning-delta', index: 0, text: delta } },
  };
}

function usageMessage(usage: Record<string, unknown>, seq: number): DshSessionEvent {
  return {
    type: 'assistant/message',
    seq,
    time: 1700000000000,
    data: { turn: 0, step: 0, message: { role: 'assistant', content: [] }, usage },
  };
}

function turnEnd(reason: string, seq: number): DshSessionEvent {
  return {
    type: 'turn/end',
    seq,
    time: 1700000000000,
    data: { turn: 0, reason: { kind: reason } },
  };
}

/** DSH 把 prompt 的 requestId 回写进 durable user/message 的 source.rpcId。 */
function promptMessage(rpcId: string, seq: number, text = 'queued prompt'): DshSessionEvent {
  return {
    type: 'user/message',
    seq,
    time: 1700000000000,
    data: {
      id: `msg-${rpcId}`,
      role: 'user',
      content: [{ type: 'text', text }],
      source: { kind: 'user', rpcId },
    },
  };
}

function toolCall(
  callId: string,
  name: string,
  args: Record<string, unknown>,
  seq: number,
): DshSessionEvent {
  return {
    type: 'tool/call',
    seq,
    time: 1700000000000,
    data: { turn: 1, step: 1, callId, name, arguments: JSON.stringify(args) },
  };
}

function toolResult(callId: string, text: string, isError: boolean, seq: number): DshSessionEvent {
  return {
    type: 'tool/result',
    seq,
    time: 1700000000000,
    data: {
      turn: 1,
      step: 1,
      message: {
        role: 'tool',
        toolCallId: callId,
        content: [{ type: 'text', text }],
        isError,
      },
    },
  };
}

function approvalAsked(
  approvalId: string,
  callId: string,
  toolName: string,
  reason: string,
  seq: number,
): DshSessionEvent {
  return {
    type: 'approval/asked',
    seq,
    time: 1700000000000,
    data: { id: approvalId, toolName, callId, reason },
  };
}

function sessionEventFrame(sessionId: string, ev: DshSessionEvent): object {
  return { type: 'session/event', sessionId, event: ev };
}

/** Register both the 0.3 and 0.2 model-catalog endpoints with one handler. */
function registerModelCatalog(
  server: FakeDshServer,
  handler: () => { ok: true; value: unknown },
): void {
  server.register('models/catalog', handler);
  server.register('session/modelCatalog', handler);
}

/**
 * One forwarded `ask_user_question` waterfall frame for the fake `$events` stream.
 * `extraRequest` carries protocol fields beside `questions` (e.g. `wait.timed`).
 */
function questionWaterfall(
  eventId: string,
  questions: Array<Record<string, unknown>>,
  agentId = SID,
  extraRequest: Record<string, unknown> = {},
): object {
  return {
    type: 'waterfall',
    event: 'user-questions/request',
    eventId,
    agentId,
    request: { questions, ...extraRequest },
  };
}

/** The question text used by the question-card fixtures (answers keyed by text). */
const NEXT_STEP_QUESTION = '要我动手修吗？';

async function collect(gen: AsyncGenerator<import('../types.js').AgentEvent>) {
  const out: import('../types.js').AgentEvent[] = [];
  for await (const ev of gen) out.push(ev);
  return out;
}

describe('DshTranslator', () => {
  it('maps text-delta chunk to incremental assistant text', () => {
    const t = new DshTranslator();
    const events = t.eventToAgentEvents(textChunk('Hello ', 1), SID);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: 'assistant',
      message: { content: [{ type: 'text', text: 'Hello ' }] },
    });
  });

  it('maps reasoning-delta chunk to assistant thinking', () => {
    const t = new DshTranslator();
    const events = t.eventToAgentEvents(reasoningChunk('thinking...', 1), SID);
    expect(events[0]).toMatchObject({
      type: 'assistant',
      message: {
        content: [{ type: 'thinking', thinking: 'thinking...', itemId: 'r:0:0' }],
      },
    });
  });

  it('stamps live reasoning deltas with attempt+block itemId and concatenates verbatim', () => {
    const liveChunk = (
      delta: string,
      index: number,
      attemptId = 'att-1',
    ): DshAssistantStreamFrame => ({
      type: 'chunk',
      attemptId,
      chunk: { type: 'reasoning-delta', index, text: delta },
    });

    const t = new DshTranslator();
    t.streamFrameToAgentEvents({ type: 'start', attemptId: 'att-1' }, SID);
    const [first] = t.streamFrameToAgentEvents(liveChunk('The', 0), SID);
    const [second] = t.streamFrameToAgentEvents(liveChunk(' file', 0), SID);
    const [nextBlock] = t.streamFrameToAgentEvents(liveChunk(' then', 1), SID);

    expect(first).toMatchObject({
      type: 'assistant',
      message: { content: [{ type: 'thinking', itemId: 'r:att-1:0' }] },
    });
    // 同一 reasoning block 的 token delta 共享 itemId。
    expect(second).toMatchObject({
      type: 'assistant',
      message: { content: [{ type: 'thinking', itemId: 'r:att-1:0' }] },
    });
    // 换 block index → 换 itemId。
    expect(nextBlock).toMatchObject({
      type: 'assistant',
      message: { content: [{ type: 'thinking', itemId: 'r:att-1:1' }] },
    });

    // 端到端缝：translator 输出 → reducer，正文逐字拼接、无注入换行。
    let state = createInitialRunState('run-dsh-seam');
    for (const ev of [first, second]) state = reduceRunState(state, ev);
    const block = state.blocks[0];
    expect(block?.kind === 'thinking' ? block.content : '').toBe('The file');
  });

  it('maps tool/call to an assistant tool_use with parsed arguments', () => {
    const t = new DshTranslator();
    const events = t.eventToAgentEvents(
      toolCall('call-1', 'bash', { command: 'npm test' }, 1),
      SID,
    );
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: 'assistant',
      message: {
        content: [{ type: 'tool_use', id: 'call-1', name: 'bash', input: { command: 'npm test' } }],
      },
    });
  });

  it('keeps non-JSON tool arguments verbatim instead of dropping the call', () => {
    const t = new DshTranslator();
    const event = toolCall('call-1', 'bash', {}, 1);
    event.data = { ...event.data, arguments: '{"command": "npm' };
    const [mapped] = t.eventToAgentEvents(event, SID);
    expect(mapped).toMatchObject({
      type: 'assistant',
      message: { content: [{ type: 'tool_use', input: '{"command": "npm' }] },
    });
  });

  it('drops tool/call without callId or name (malformed frame)', () => {
    const t = new DshTranslator();
    const event = toolCall('call-1', 'bash', { command: 'ls' }, 1);
    event.data = { turn: 1, callId: 'call-1' };
    expect(t.eventToAgentEvents(event, SID)).toEqual([]);
  });

  it('maps tool/result to a user tool_result carrying is_error', () => {
    const t = new DshTranslator();
    const ok = t.eventToAgentEvents(toolResult('call-1', 'all good', false, 2), SID);
    expect(ok[0]).toMatchObject({
      type: 'user',
      message: {
        content: [
          { type: 'tool_result', tool_use_id: 'call-1', content: 'all good', is_error: false },
        ],
      },
    });

    const failed = t.eventToAgentEvents(toolResult('call-1', 'boom', true, 3), SID);
    expect(failed[0]).toMatchObject({
      type: 'user',
      message: { content: [{ tool_use_id: 'call-1', content: 'boom', is_error: true }] },
    });
  });

  it('flattens block content and marks images in tool/result', () => {
    const t = new DshTranslator();
    const event = toolResult('call-1', '', false, 2);
    event.data = {
      turn: 1,
      step: 1,
      message: {
        role: 'tool',
        toolCallId: 'call-1',
        isError: false,
        content: [
          { type: 'text', text: 'line-1' },
          { type: 'image', data: 'base64...' },
          { type: 'text', text: 'line-2' },
        ],
      },
    };
    const [mapped] = t.eventToAgentEvents(event, SID);
    expect(mapped).toMatchObject({
      type: 'user',
      message: { content: [{ content: 'line-1\n[image]\nline-2' }] },
    });
  });

  it('reduces tool/call + tool/result into one ok tool block (card tool row)', () => {
    const t = new DshTranslator();
    let state = createInitialRunState('run-1');
    for (const ev of [
      toolCall('call-1', 'bash', { command: 'npm test' }, 1),
      toolResult('call-1', 'ok', false, 2),
    ]) {
      for (const mapped of t.eventToAgentEvents(ev, SID)) {
        state = reduceRunState(state, mapped);
      }
    }
    const tools = state.blocks.filter((b) => b.kind === 'tool');
    expect(tools).toHaveLength(1);
    expect(tools[0]).toMatchObject({
      tool: { id: 'call-1', name: 'bash', status: 'ok', output: 'ok' },
    });
  });

  it('maps turn/end completed → success result', () => {
    const t = new DshTranslator();
    const events = t.eventToAgentEvents(turnEnd('completed', 1), SID);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'result', subtype: 'success', session_id: SID });
  });

  it('carries the durable assistant text on the result as finalAnswerText', () => {
    // live chunk 是逐 delta 拼接、会被状态层 12000 字符窗口截断；durable
    // assistant/message 一次到齐全文。收 turn 时必须把它挂到 result 上，否则
    // 长回答的头部在卡片里永久丢失。
    const full = 'ANSWER-HEAD:' + 'x'.repeat(20_000) + ':ANSWER-TAIL';
    const t = new DshTranslator();
    const message: DshSessionEvent = {
      type: 'assistant/message',
      seq: 1,
      time: 1_700_000_000_000,
      data: {
        turn: 0,
        step: 0,
        message: {
          role: 'assistant',
          content: [
            { type: 'reasoning', text: 'internal' },
            { type: 'text', text: full },
          ],
        },
        usage: { inputTokens: 10, outputTokens: 20 },
      },
    };
    expect(t.eventToAgentEvents(message, SID)).toEqual([]);

    const events = t.eventToAgentEvents(turnEnd('completed', 2), SID);
    expect(events[0]).toMatchObject({ type: 'result', finalAnswerText: full });
  });

  it('omits finalAnswerText when the turn produced no assistant text', () => {
    const t = new DshTranslator();
    const events = t.eventToAgentEvents(turnEnd('completed', 1), SID);
    expect((events[0] as { finalAnswerText?: string }).finalAnswerText).toBeUndefined();
  });

  it('maps turn/end aborted and interrupted → interrupted result', () => {
    for (const reason of ['aborted', 'interrupted', 'forked']) {
      const t = new DshTranslator();
      const events = t.eventToAgentEvents(turnEnd(reason, 1), SID);
      expect(events[0]).toMatchObject({ type: 'result', subtype: 'interrupted' });
    }
  });

  it('maps turn/end blocked/error/max-tokens → error result with errorMessage', () => {
    for (const reason of ['blocked', 'error', 'max-tokens']) {
      const t = new DshTranslator();
      const events = t.eventToAgentEvents(turnEnd(reason, 1), SID);
      expect(events[0]).toMatchObject({
        type: 'result',
        subtype: 'error',
        errorMessage: `turn ended with reason: ${reason}`,
      });
    }
  });

  it('includes the LLM failure detail in an error result', () => {
    const t = new DshTranslator();
    const event = turnEnd('error', 1);
    event.data.reason = {
      kind: 'error',
      error: { name: 'LlmError', message: 'provider overloaded' },
    };
    const result = t.eventToAgentEvents(event, SID)[0];
    expect(result).toMatchObject({
      type: 'result',
      subtype: 'error',
      errorMessage: 'turn ended with reason: error: provider overloaded',
    });
  });

  it('records usage from assistant/message and attaches it to the result', () => {
    const t = new DshTranslator();
    t.eventToAgentEvents(
      usageMessage(
        { inputTokens: 100, outputTokens: 50, cacheReadTokens: 30, cacheWriteTokens: 20 },
        2,
      ),
      SID,
    );
    const result = t.eventToAgentEvents(turnEnd('completed', 3), SID)[0];
    expect(result.type === 'result' && result.usage).toEqual({
      input_tokens: 100,
      output_tokens: 50,
      cache_read_tokens: 30,
      cache_creation_tokens: 20,
      total_tokens: 200,
    });
  });

  it('sums usage across every sampling of the turn (multi-step tool loop)', () => {
    // DSH 每次模型调用（step）一条 usage；只取末条会把多步 run 低报
    // （实测 done 卡 Input 231 / Output 689，而整轮真实消耗是各 step 之和）。
    const t = new DshTranslator();
    t.eventToAgentEvents(
      usageMessage(
        { inputTokens: 100, outputTokens: 50, cacheReadTokens: 10_000, cacheWriteTokens: 20 },
        2,
      ),
      SID,
    );
    t.eventToAgentEvents(
      usageMessage(
        { inputTokens: 30, outputTokens: 80, cacheReadTokens: 10_200, cacheWriteTokens: 5 },
        4,
      ),
      SID,
    );
    const result = t.eventToAgentEvents(turnEnd('completed', 5), SID)[0];
    expect(result.type === 'result' && result.usage).toEqual({
      input_tokens: 130,
      output_tokens: 130,
      cache_read_tokens: 20_200,
      cache_creation_tokens: 25,
      total_tokens: 130 + 130 + 20_200 + 25,
    });
  });

  it('does not double count the live usage chunk of a step already in assistant/message', () => {
    // 同一次采样既走 live `usage` chunk，又落 durable assistant/message.usage。
    // 两条通道相加会把该 step 翻倍，所以只以 durable 事件为累加来源。
    const t = new DshTranslator();
    const usage = { inputTokens: 40, outputTokens: 9, cacheReadTokens: 700 };
    t.streamFrameToAgentEvents(
      { type: 'chunk', attemptId: 'attempt-1', chunk: { type: 'usage', usage } },
      SID,
    );
    t.eventToAgentEvents(usageMessage(usage, 2), SID);
    t.eventToAgentEvents(usageMessage({ inputTokens: 5, outputTokens: 3 }, 4), SID);
    const result = t.eventToAgentEvents(turnEnd('completed', 5), SID)[0];
    expect(result.type === 'result' && result.usage).toEqual({
      input_tokens: 45,
      output_tokens: 12,
      cache_read_tokens: 700,
      cache_creation_tokens: 0,
      total_tokens: 45 + 12 + 700,
    });
  });

  it('falls back to the last live usage chunk when no assistant/message usage persisted', () => {
    const t = new DshTranslator();
    t.streamFrameToAgentEvents(
      {
        type: 'chunk',
        attemptId: 'attempt-1',
        chunk: { type: 'usage', usage: { inputTokens: 7, outputTokens: 2 } },
      },
      SID,
    );
    const result = t.eventToAgentEvents(turnEnd('aborted', 2), SID)[0];
    expect(result.type === 'result' && result.usage).toMatchObject({
      input_tokens: 7,
      output_tokens: 2,
      total_tokens: 9,
    });
  });

  it('omits usage when no assistant/message usage was seen', () => {
    const t = new DshTranslator();
    const result = t.eventToAgentEvents(turnEnd('completed', 1), SID)[0];
    expect(result.type === 'result' && result.usage).toBeUndefined();
  });

  it('mapUsage maps cacheWrite to cache_creation_tokens', () => {
    expect(mapUsage({ inputTokens: 10, outputTokens: 5, cacheWriteTokens: 7 })).toMatchObject({
      input_tokens: 10,
      output_tokens: 5,
      cache_creation_tokens: 7,
      total_tokens: 22,
    });
  });
});

describe('DshApprovalTracker', () => {
  it('refreshes the answer client when the Host re-delivers a pending waterfall', () => {
    const tracker = new DshApprovalTracker();
    tracker.onAuditAsked({ approvalId: 'appr-1', callId: 'call-1', toolName: 'bash' });
    tracker.onWaterfall({
      eventId: 'evt-1',
      clientId: 'client-1',
      callId: 'call-1',
      toolName: 'bash',
    });
    tracker.onWaterfall({
      eventId: 'evt-1',
      clientId: 'client-2',
      callId: 'call-1',
      toolName: 'bash',
    });

    expect(tracker.getBinding('appr-1')?.waterfall.clientId).toBe('client-2');
  });
});

describe('dshQuestionsOf', () => {
  it('parses a question batch and keeps ids, headers and options', () => {
    expect(
      dshQuestionsOf({
        questions: [
          {
            id: 'next',
            header: '下一步',
            question: '要我动手修吗？',
            multiSelect: true,
            options: [{ label: '只修 P1', description: '修 1-7' }, { label: '先不改' }],
          },
        ],
      }),
    ).toEqual([
      {
        id: 'next',
        header: '下一步',
        question: '要我动手修吗？',
        multiSelect: true,
        options: [{ label: '只修 P1', description: '修 1-7' }, { label: '先不改' }],
      },
    ]);
  });

  it('rejects duplicate question texts (answers are keyed by text)', () => {
    expect(
      dshQuestionsOf({
        questions: [
          { id: 'a', question: '同名问题' },
          { id: 'b', question: '同名问题' },
        ],
      }),
    ).toBeUndefined();
  });

  it('rejects a batch missing an id or a question', () => {
    expect(dshQuestionsOf({ questions: [{ question: '无 id' }] })).toBeUndefined();
    expect(dshQuestionsOf({ questions: [{ id: 'a' }] })).toBeUndefined();
    expect(dshQuestionsOf({ questions: [] })).toBeUndefined();
    expect(dshQuestionsOf({})).toBeUndefined();
  });

  it('keeps the question detail and detects a timed wait', () => {
    // plan-review 提问的计划全文在 detail 里，必须随解析保留。
    expect(dshQuestionsOf({ questions: [{ id: 'a', question: 'Q', detail: '# 计划' }] })).toEqual([
      { id: 'a', question: 'Q', detail: '# 计划' },
    ]);
    expect(isTimedQuestionRequest({ questions: [], wait: { callId: 'c', timed: true } })).toBe(
      true,
    );
    // legacy blocking 提问没有 wait 字段，卡片必须照常展示。
    expect(isTimedQuestionRequest({ questions: [] })).toBe(false);
    expect(isTimedQuestionRequest({ questions: [], wait: { callId: 'c' } })).toBe(false);
  });
});

describe('DshClient / DshRunner integration', () => {
  let server: FakeDshServer;

  afterEach(async () => {
    await server?.stop();
  });

  it('runs a full turn to success: init → assistant deltas → result with usage', async () => {
    server = new FakeDshServer();
    server.register('session/create', () => ({ ok: true, value: { sessionId: SID } }));
    server.register('session/prompt', () => ({ ok: true, value: { accepted: true } }));
    server.setMuxFrames([
      sessionEventFrame(SID, textChunk('Hello ', 1)),
      sessionEventFrame(SID, textChunk('world', 2)),
      sessionEventFrame(SID, usageMessage({ inputTokens: 10, outputTokens: 4 }, 3)),
      sessionEventFrame(SID, turnEnd('completed', 4)),
    ]);
    await server.start();

    const runner = new DshRunner({ kind: 'dsh', sessionReader: stubReader, host: server.baseUrl });
    const events = await collect(runner.run('hi', { cwd: CWD }));

    const init = events.find((e) => e.type === 'system' && e.subtype === 'init');
    expect(init).toMatchObject({ session_id: SID, cwd: CWD, model: 'DSH' });

    const assistant = events.filter((e) => e.type === 'assistant');
    expect(assistant).toHaveLength(2);
    expect(assistant[0]).toMatchObject({
      type: 'assistant',
      message: { content: [{ type: 'text', text: 'Hello ' }] },
    });
    expect(assistant[1]).toMatchObject({
      type: 'assistant',
      message: { content: [{ type: 'text', text: 'world' }] },
    });

    const result = events.find((e) => e.type === 'result');
    expect(result).toMatchObject({ type: 'result', subtype: 'success', session_id: SID });
    expect(result?.type === 'result' && result.usage).toMatchObject({
      input_tokens: 10,
      output_tokens: 4,
      total_tokens: 14,
    });
  });

  it('surfaces control projections as run_status and fills result.usage.context_limit', async () => {
    server = new FakeDshServer();
    server.register('session/create', () => ({ ok: true, value: { sessionId: SID } }));
    server.register('session/prompt', () => ({ ok: true, value: { accepted: true } }));
    server.setControlFrames([
      {
        type: 'baseline',
        value: {
          projections: {
            [SID]: {
              asOfSeq: 0,
              values: {
                contextPressure: {
                  pressureTokens: 12_000,
                  projectedTokens: 12_500,
                  contextWindow: 100_000,
                },
                sessionStats: { turns: 1, steps: 7, toolMs: 1_500 },
              },
            },
            // 别的会话的投影必须被过滤掉，不能串到本 run 的状态行。
            'session-other': {
              asOfSeq: 0,
              values: { contextPressure: { projectedTokens: 99_000, contextWindow: 100_000 } },
            },
          },
        },
      },
    ]);
    server.setMuxFrames([
      sessionEventFrame(SID, textChunk('working', 1)),
      // context_limit 挂在 usage 上（DSH 的会话读取端不产出上限），
      // 所以这一 turn 必须有采样记录。
      sessionEventFrame(SID, usageMessage({ inputTokens: 20, outputTokens: 5 }, 2)),
      sessionEventFrame(SID, turnEnd('completed', 3)),
    ]);
    await server.start();

    const runner = new DshRunner({ kind: 'dsh', sessionReader: stubReader, host: server.baseUrl });
    const events = await collect(runner.run('hi', { cwd: CWD }));

    // baseline 里 contextPressure / sessionStats 是两帧，逐帧产出事件；
    // 末帧携带合并后的完整状态（卡片侧 reducer 同样逐帧合并）。
    const statuses = events.filter((e) => e.type === 'run_status');
    expect(statuses).toHaveLength(2);
    // 官方口径：projectedTokens 优先；steps 来自 sessionStats。
    expect(statuses[1]).toMatchObject({
      type: 'run_status',
      contextUsed: 12_500,
      contextLimit: 100_000,
      steps: 7,
    });

    const result = events.find((e) => e.type === 'result');
    expect(result?.type === 'result' && result.usage?.context_limit).toBe(100_000);
  });

  it('applies batched control-projection changes as live run_status updates', async () => {
    server = new FakeDshServer();
    server.register('session/create', () => ({ ok: true, value: { sessionId: SID } }));
    server.register('session/prompt', () => ({ ok: true, value: { accepted: true } }));
    server.setControlFrames([
      {
        type: 'baseline',
        value: {
          projections: {
            [SID]: { asOfSeq: 0, values: { sessionStats: { turns: 0, steps: 1 } } },
          },
        },
      },
      // 0.2.2 起宿主把一次提交里变更的多个 key 合成一帧下发；只认旧的一帧一个
      // key 时这些帧全被丢掉，卡片会停在 baseline（新会话就是「0 步」且没有百分比）。
      {
        type: 'projection',
        sessionId: SID,
        seq: 9,
        changes: [
          { key: 'sessionStats', val: { turns: 1, steps: 9, toolMs: 1_500 } },
          {
            key: 'contextPressure',
            val: { pressureTokens: 12_000, projectedTokens: 12_500, contextWindow: 100_000 },
          },
        ],
      },
    ]);
    server.setMuxFrames([
      // 多垫几帧，让变更帧（控制流 5ms 一帧）先于 turn/end 到达：
      // 否则 run 在 result 处结束，断言就变成两条定时器的竞速。
      sessionEventFrame(SID, textChunk('working', 1)),
      sessionEventFrame(SID, textChunk('still here', 2)),
      sessionEventFrame(SID, textChunk('still here', 3)),
      sessionEventFrame(SID, textChunk('still here', 4)),
      sessionEventFrame(SID, textChunk('still here', 5)),
      sessionEventFrame(SID, turnEnd('completed', 6)),
    ]);
    await server.start();

    const runner = new DshRunner({ kind: 'dsh', sessionReader: stubReader, host: server.baseUrl });
    const events = await collect(runner.run('hi', { cwd: CWD }));

    const statuses = events.filter((e) => e.type === 'run_status');
    expect(statuses[0]).toMatchObject({ type: 'run_status', steps: 1 });
    expect(statuses.at(-1)).toMatchObject({
      type: 'run_status',
      steps: 9,
      contextUsed: 12_500,
      contextLimit: 100_000,
    });
  });

  it('reports only still-running background jobs at turn end', async () => {
    server = new FakeDshServer();
    server.register('session/create', () => ({ ok: true, value: { sessionId: SID } }));
    server.register('session/prompt', () => ({ ok: true, value: { accepted: true } }));
    server.setJobRows([
      { id: 'bash-1', kind: 'bash', label: 'npm run dev', status: 'running', startedAt: 1 },
      { id: 'bash-2', kind: 'bash', label: 'old build', status: 'completed', startedAt: 1 },
      { id: 'bash-3', kind: 'bash', label: 'stopping now', status: 'stopping', startedAt: 1 },
    ]);
    server.setMuxFrames([
      sessionEventFrame(SID, textChunk('started', 1)),
      sessionEventFrame(SID, turnEnd('completed', 2)),
    ]);
    await server.start();

    const runner = new DshRunner({ kind: 'dsh', sessionReader: stubReader, host: server.baseUrl });
    const events = await collect(runner.run('hi', { cwd: CWD }));
    const jobs = events.find((e) => e.type === 'background_jobs');
    // 已完成的任务不进卡片（列出来会被读成"还在跑"）。
    expect(jobs).toMatchObject({
      type: 'background_jobs',
      jobs: [
        { id: 'bash-1', label: 'npm run dev', status: 'running' },
        { id: 'bash-3', label: 'stopping now', status: 'stopping' },
      ],
    });
    expect(events.findIndex((e) => e.type === 'background_jobs')).toBeLessThan(
      events.findIndex((e) => e.type === 'result'),
    );
  });

  it('omits the background-jobs event when the roster is unavailable or empty', async () => {
    server = new FakeDshServer();
    server.register('session/create', () => ({ ok: true, value: { sessionId: SID } }));
    server.register('session/prompt', () => ({ ok: true, value: { accepted: true } }));
    server.setJobRows([]);
    server.setMuxFrames([sessionEventFrame(SID, turnEnd('completed', 1))]);
    await server.start();

    const runner = new DshRunner({ kind: 'dsh', sessionReader: stubReader, host: server.baseUrl });
    const events = await collect(runner.run('hi', { cwd: CWD }));
    expect(events.find((e) => e.type === 'background_jobs')).toBeUndefined();
  });

  /**
   * 收尾后的卡片要能看出任务结束。`job/list` 本来就是"任务生命周期变化就推整
   * 份名单"的流，旧实现取第一帧就断开，等于把唯一的更新来源丢掉——于是卡片
   * 停在收尾那一刻，任务早就跑完了还写着「运行中」。
   */
  it('watchJobs 持续推送整份名单，直到订阅中止', async () => {
    server = new FakeDshServer();
    server.setJobFrames([
      [{ id: 'bash-1', label: 'kaggle poll', status: 'running' }],
      [
        { id: 'bash-1', label: 'kaggle poll', status: 'running' },
        { id: 'bash-2', label: 'npm run dev', status: 'running' },
      ],
      [{ id: 'bash-2', label: 'npm run dev', status: 'running' }],
    ]);
    await server.start();

    const runner = new DshRunner({ kind: 'dsh', sessionReader: stubReader, host: server.baseUrl });
    const ac = new AbortController();
    const rosters: string[][] = [];
    for await (const roster of runner.watchJobs(SID, ac.signal)) {
      rosters.push(roster.map((job) => job.id));
      if (rosters.length === 3) ac.abort();
    }

    expect(rosters).toEqual([['bash-1'], ['bash-1', 'bash-2'], ['bash-2']]);
  });

  it('watchJobs 在宿主关闭名单流时自然结束，不抛错', async () => {
    server = new FakeDshServer();
    server.setJobFrames([
      [{ id: 'bash-1', label: 'kaggle poll', status: 'running' }],
      { close: true },
    ]);
    await server.start();

    const runner = new DshRunner({ kind: 'dsh', sessionReader: stubReader, host: server.baseUrl });
    const rosters: string[][] = [];
    for await (const roster of runner.watchJobs(SID, new AbortController().signal)) {
      rosters.push(roster.map((job) => job.id));
    }

    expect(rosters).toEqual([['bash-1']]);
  });

  it('goal 探测失败时产 goal_state{known:false}，不静默当成没有目标', async () => {
    // 验证什么：goalState 的 known=false 是"读不到"，与 goal=null（明确没有）
    // 是两件事。旧实现两种都只是不产事件，卡片只能按"没有目标"收尾成已完成；
    // 现在必须显式把 unknown 传给卡片。
    server = new FakeDshServer();
    server.register('session/create', () => ({ ok: true, value: { sessionId: SID } }));
    server.register('session/prompt', () => ({ ok: true, value: { accepted: true } }));
    // 读不懂的 goal 投影 → goalFromProjection 返回 undefined → known:false。
    server.setProjectionValue({ asOfSeq: 0, values: { goal: { current: 42 } } });
    server.setMuxFrames([
      sessionEventFrame(SID, textChunk('working', 1)),
      sessionEventFrame(SID, turnEnd('completed', 2)),
    ]);
    await server.start();

    const runner = new DshRunner({
      kind: 'dsh',
      sessionReader: stubReader,
      host: server.baseUrl,
      goalQuiescenceMs: 20,
    });
    const events = await collect(runner.run('hi', { cwd: CWD }));

    const goalEvents = events.filter((e) => e.type === 'goal_state');
    // seed 与收尾复核都读不到：只产一次 unknown（去重），且不得被当成 clear。
    expect(goalEvents).toHaveLength(1);
    expect(goalEvents[0]).toMatchObject({ type: 'goal_state', goal: null, known: false });
  });

  it('投影里没有 goal 域（未用过 goal 的会话）不产 goal_state，也不报 unknown', async () => {
    // 验证什么：缺失 ≠ 读不懂。未用过 goal 的会话投影里没有 `goal` 键，必须按
    // 「明确没有目标」处理；否则每次普通 DSH 会话都会多出一条 unknown 事件，
    // 收尾卡被误标成「目标状态未确认」。
    server = new FakeDshServer();
    server.register('session/create', () => ({ ok: true, value: { sessionId: SID } }));
    server.register('session/prompt', () => ({ ok: true, value: { accepted: true } }));
    server.setMuxFrames([
      sessionEventFrame(SID, textChunk('plain', 1)),
      sessionEventFrame(SID, turnEnd('completed', 2)),
    ]);
    await server.start();

    const runner = new DshRunner({ kind: 'dsh', sessionReader: stubReader, host: server.baseUrl });
    const events = await collect(runner.run('hi', { cwd: CWD }));
    expect(events.find((e) => e.type === 'goal_state')).toBeUndefined();
  });

  /** goal/change 是权威变更：不等投影，直接按事件更新卡片目标状态。 */
  function goalChange(data: Record<string, unknown>, seq: number): DshSessionEvent {
    return { type: 'goal/change', seq, time: 1700000000000, data };
  }

  const GOAL_SNAPSHOT = {
    id: 'goal-1',
    objective: '把发布流程补齐',
    phase: 'active',
    maxGoalRounds: 3,
  };

  async function runWithGoalFrames(
    projectionValues: Record<string, unknown>,
    frames: DshSessionEvent[],
  ) {
    server = new FakeDshServer();
    server.register('session/create', () => ({ ok: true, value: { sessionId: SID } }));
    server.register('session/prompt', () => ({ ok: true, value: { accepted: true } }));
    server.setProjectionValue({ asOfSeq: 0, values: projectionValues });
    server.setMuxFrames(frames.map((ev) => sessionEventFrame(SID, ev)));
    await server.start();

    const runner = new DshRunner({
      kind: 'dsh',
      sessionReader: stubReader,
      host: server.baseUrl,
      goalQuiescenceMs: 20,
    });
    return collect(runner.run('hi', { cwd: CWD }));
  }

  it('goal/change create 立即产 goal_state，重复的等价变更帧被去重', async () => {
    const events = await runWithGoalFrames({}, [
      textChunk('working', 1),
      goalChange({ operation: 'create', goal: GOAL_SNAPSHOT, roundsStarted: 1 }, 2),
      goalChange({ operation: 'create', goal: GOAL_SNAPSHOT, roundsStarted: 1 }, 3),
      turnEnd('completed', 4),
    ]);

    const created = events.filter(
      (e) => e.type === 'goal_state' && (e as { goal?: { id?: string } }).goal?.id === 'goal-1',
    );
    // 权威变更只发一次：第二帧与当前目标等价，不重复触发重渲染。
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({
      type: 'goal_state',
      known: true,
      goal: {
        id: 'goal-1',
        objective: '把发布流程补齐',
        phase: 'active',
        roundsStarted: 1,
        maxGoalRounds: 3,
      },
    });
    expect(events.some((e) => e.type === 'result')).toBe(true);
  });

  it('goal/change clear 把目标清成 null（known:true），不是「读不到」', async () => {
    const events = await runWithGoalFrames(
      { goal: { current: { goal: GOAL_SNAPSHOT, roundsStarted: 1 } } },
      [
        goalChange({ operation: 'create', goal: GOAL_SNAPSHOT, roundsStarted: 1 }, 1),
        goalChange({ operation: 'clear' }, 2),
        turnEnd('completed', 3),
      ],
    );

    const cleared = events.filter(
      (e) => e.type === 'goal_state' && (e as { goal: unknown }).goal === null,
    );
    expect(cleared).toHaveLength(1);
    expect(cleared[0]).toMatchObject({ type: 'goal_state', goal: null, known: true });
  });

  it('goal/change payload 读不懂时不产 goal_state，也不误报 unknown', async () => {
    const events = await runWithGoalFrames({}, [
      textChunk('working', 1),
      goalChange({ operation: 'create', goal: 42 }, 2),
      turnEnd('completed', 3),
    ]);

    expect(events.filter((e) => e.type === 'goal_state')).toHaveLength(0);
    expect(events.some((e) => e.type === 'result')).toBe(true);
  });

  /** `turn/start` is the durable boundary that ends the quiescence wait. */
  function turnStart(turn: number, seq: number): DshSessionEvent {
    return { type: 'turn/start', seq, time: 1700000000000, data: { turn } };
  }

  /** A host-driven goal round's injected user message (source.kind='goal'). */
  function goalRoundMessage(goalId: string, round: number, seq: number): DshSessionEvent {
    return {
      type: 'user/message',
      seq,
      time: 1700000000000,
      data: {
        role: 'user',
        content: [{ type: 'text', text: `goal round ${round}` }],
        source: { kind: 'goal', goalId, round },
      },
    };
  }

  function answerMessage(text: string, seq: number): DshSessionEvent {
    return {
      type: 'assistant/message',
      seq,
      time: 1700000000000,
      data: {
        turn: 0,
        step: 0,
        message: { role: 'assistant', content: [{ type: 'text', text }] },
      },
    };
  }

  function goalProjectionValue(phase: string, roundsStarted: number): Record<string, unknown> {
    return {
      asOfSeq: 0,
      values: {
        goal: { current: { goal: { ...GOAL_SNAPSHOT, phase }, roundsStarted } },
      },
    };
  }

  function goalLiveView(activation: string): Record<string, unknown> {
    return { ...GOAL_SNAPSHOT, phase: 'active', roundsStarted: 1, activation };
  }

  it('goal 继续时同一条 run 跟到下一轮，goal complete 才收尾', async () => {
    // 验证什么：turn/end 不是 run 的终点。armed goal 的下一轮是宿主起的，
    // 桥必须从最后一个 seq 重开 follow，把第二轮继续渲进同一张卡；只有
    // goal complete（或 disarmed/无下一轮）才发终态 result。
    server = new FakeDshServer();
    server.register('session/create', () => ({ ok: true, value: { sessionId: SID } }));
    server.register('session/prompt', () => ({ ok: true, value: { accepted: true } }));
    // 调用顺序：1=goal seed，2=latestEventSeq，3=round1 收尾复核，4=round2 收尾复核。
    let projectionCalls = 0;
    server.register('session/projections', () => {
      projectionCalls++;
      const finished = projectionCalls >= 4;
      return {
        ok: true,
        value: goalProjectionValue(finished ? 'complete' : 'active', finished ? 2 : 1),
      };
    });
    server.register('goals/get', () => ({ ok: true, value: goalLiveView('armed') }));

    const round1: object[] = [
      { type: 'event', event: textChunk('first round', 1) },
      { type: 'event', event: answerMessage('first answer', 2) },
      { type: 'event', event: turnEnd('completed', 3) },
    ];
    const round2: object[] = [
      { type: 'event', event: turnStart(2, 4) },
      { type: 'event', event: goalRoundMessage('goal-1', 1, 5) },
      { type: 'event', event: textChunk('second round', 6) },
      { type: 'event', event: answerMessage('second answer', 7) },
      { type: 'event', event: turnEnd('completed', 8) },
    ];
    // 每次 follow 打开一份快照：第二轮的快照包含全量历史，客户端按 seq 去重，
    // 正好模拟真实 DSH 在重连/重开 follow 时的 durable 回放。
    server.setHistorySequence([
      { records: round1, hasMore: false },
      { records: [...round1, ...round2], hasMore: false },
    ]);
    await server.start();

    const runner = new DshRunner({ kind: 'dsh', sessionReader: stubReader, host: server.baseUrl });
    const events = await collect(runner.run('hi', { cwd: CWD }));

    const results = events.filter((e) => e.type === 'result');
    expect(results).toHaveLength(2);
    expect(results[0]).toMatchObject({ subtype: 'success', finalAnswerText: 'first answer' });
    expect(results[1]).toMatchObject({ subtype: 'success', finalAnswerText: 'second answer' });
    // 第二轮开始前必须把卡片从 finalizing 拉回 running（否则后续事件不渲染）。
    const resumed = events.filter((e) => e.type === 'turn_started');
    expect(resumed).toHaveLength(1);
    expect(resumed[0]).toMatchObject({ threadId: SID, operationKind: 'turn' });
    const secondRoundText = events.find(
      (e) => e.type === 'assistant' && JSON.stringify(e).includes('second round'),
    );
    expect(secondRoundText).toBeDefined();
    expect(events.indexOf(secondRoundText!)).toBeGreaterThan(events.indexOf(resumed[0]!));
    // 最后一轮收尾复核看到 complete，卡片才允许写「目标已完成」。
    const lastGoal = events.filter((e) => e.type === 'goal_state').at(-1);
    expect(lastGoal).toMatchObject({ known: true, goal: { phase: 'complete', roundsStarted: 2 } });
  });

  it('goal armed→disarmed：本轮结束后收尾，不再等下一轮', async () => {
    // 验证什么：/stop、宿主重启、agent error 之后 durable phase 仍是 active，
    // 但 goals/get 的 activation 已 disarmed——driver 不会再起轮，run 必须
    // 在本轮结束后收尾，不能空等 quiescence 窗口。
    server = new FakeDshServer();
    server.register('session/create', () => ({ ok: true, value: { sessionId: SID } }));
    server.register('session/prompt', () => ({ ok: true, value: { accepted: true } }));
    server.register('session/projections', () => ({
      ok: true,
      value: goalProjectionValue('active', 1),
    }));
    let activationCalls = 0;
    server.register('goals/get', () => {
      activationCalls++;
      return { ok: true, value: goalLiveView(activationCalls === 1 ? 'armed' : 'disarmed') };
    });
    server.setHistorySequence([
      {
        records: [
          { type: 'event', event: textChunk('working', 1) },
          { type: 'event', event: turnEnd('completed', 2) },
        ],
        hasMore: false,
      },
    ]);
    await server.start();

    const runner = new DshRunner({
      kind: 'dsh',
      sessionReader: stubReader,
      host: server.baseUrl,
      goalQuiescenceMs: 20,
    });
    const events = await collect(runner.run('hi', { cwd: CWD }));

    expect(events.filter((e) => e.type === 'result')).toHaveLength(1);
    expect(events.filter((e) => e.type === 'turn_started')).toHaveLength(0);
    const lastGoal = events.filter((e) => e.type === 'goal_state').at(-1);
    expect(lastGoal).toMatchObject({
      known: true,
      goal: { phase: 'active', activation: 'disarmed' },
    });
  });

  it('goal armed 但宿主没起下一轮：quiescence 窗口后收尾', async () => {
    // 验证什么：activation 读不到或 driver 异常时，不能把 run 永久挂在
    // follow 上。窗口内没有 turn/start 就按普通终态收尾（桥侧按 goal_continuing
    // 渲染），用户至少能拿到停止按钮。
    server = new FakeDshServer();
    server.register('session/create', () => ({ ok: true, value: { sessionId: SID } }));
    server.register('session/prompt', () => ({ ok: true, value: { accepted: true } }));
    server.register('session/projections', () => ({
      ok: true,
      value: goalProjectionValue('active', 1),
    }));
    server.register('goals/get', () => ({ ok: true, value: goalLiveView('armed') }));
    server.setHistorySequence([
      {
        records: [
          { type: 'event', event: textChunk('working', 1) },
          { type: 'event', event: turnEnd('completed', 2) },
        ],
        hasMore: false,
      },
    ]);
    await server.start();

    const runner = new DshRunner({
      kind: 'dsh',
      sessionReader: stubReader,
      host: server.baseUrl,
      goalQuiescenceMs: 30,
    });
    const events = await collect(runner.run('hi', { cwd: CWD }));

    expect(events.filter((e) => e.type === 'result')).toHaveLength(1);
    // 没等到下一轮就收尾：不得提前发 turn_started 把卡片伪造成运行中。
    expect(events.filter((e) => e.type === 'turn_started')).toHaveLength(0);
  });

  it('cross-round follow can be stopped while waiting for the next goal turn', async () => {
    // 验证什么：跟随 goal 的 run 仍由主 abort 控制。/stop 落在"等下一轮"的
    // 窗口里也必须立刻结束，不能被 quiescence 定时器或 follow 流挂住。
    server = new FakeDshServer();
    server.register('session/create', () => ({ ok: true, value: { sessionId: SID } }));
    server.register('session/prompt', () => ({ ok: true, value: { accepted: true } }));
    server.register('session/projections', () => ({
      ok: true,
      value: goalProjectionValue('active', 1),
    }));
    server.register('goals/get', () => ({ ok: true, value: goalLiveView('armed') }));
    server.setHistorySequence([
      {
        records: [
          { type: 'event', event: textChunk('working', 1) },
          { type: 'event', event: turnEnd('completed', 2) },
          { type: 'event', event: turnStart(2, 3) },
        ],
        hasMore: false,
      },
    ]);
    await server.start();

    const runner = new DshRunner({
      kind: 'dsh',
      sessionReader: stubReader,
      host: server.baseUrl,
      goalQuiescenceMs: 5_000,
    });
    const events: AgentEvent[] = [];
    const running = (async () => {
      for await (const ev of runner.run('hi', { cwd: CWD })) events.push(ev);
    })();

    await waitFor(() => events.some((e) => e.type === 'turn_started'));
    await runner.stop({ immediate: true });
    await running;

    const results = events.filter((e) => e.type === 'result');
    expect(results.at(-1)).toMatchObject({ subtype: 'interrupted' });
    expect(runner.isRunning).toBe(false);
  });

  it('result usage sums a multi-step turn instead of reporting the last sampling', async () => {
    server = new FakeDshServer();
    server.register('session/create', () => ({ ok: true, value: { sessionId: SID } }));
    server.register('session/prompt', () => ({ ok: true, value: { accepted: true } }));
    const step2 = { inputTokens: 40, outputTokens: 30, cacheReadTokens: 5100 };
    server.setMuxFrames([
      sessionEventFrame(
        SID,
        usageMessage({ inputTokens: 100, outputTokens: 20, cacheReadTokens: 5000 }, 1),
      ),
      sessionEventFrame(SID, usageMessage(step2, 2)),
      // 同一步的 live usage chunk：与 durable 事件同值，不得再加一次。
      {
        type: 'assistant-stream',
        frame: { type: 'chunk', attemptId: 'attempt-2', chunk: { type: 'usage', usage: step2 } },
      },
      sessionEventFrame(
        SID,
        usageMessage({ inputTokens: 12, outputTokens: 60, cacheReadTokens: 5200 }, 3),
      ),
      sessionEventFrame(SID, turnEnd('completed', 4)),
    ]);
    await server.start();

    const runner = new DshRunner({ kind: 'dsh', sessionReader: stubReader, host: server.baseUrl });
    const events = await collect(runner.run('iterate', { cwd: CWD }));
    const result = events.find((e) => e.type === 'result');
    expect(result?.type === 'result' && result.usage).toMatchObject({
      input_tokens: 152,
      output_tokens: 110,
      cache_read_tokens: 15_300,
      total_tokens: 152 + 110 + 15_300,
    });
  });

  it('prompt is sent with queue mode and text content', async () => {
    server = new FakeDshServer();
    let promptPayload: unknown;
    server.register('session/prompt', (p) => {
      promptPayload = p;
      return { ok: true, value: { accepted: true } };
    });
    server.setMuxFrames([sessionEventFrame(SID, turnEnd('completed', 1))]);
    await server.start();

    const runner = new DshRunner({ kind: 'dsh', sessionReader: stubReader, host: server.baseUrl });
    await collect(runner.run('please help', { cwd: CWD, sessionId: SID }));
    expect(promptPayload).toMatchObject({
      sessionId: SID,
      mode: 'queue',
      content: [{ type: 'text', text: 'please help' }],
    });
    expect((promptPayload as { requestId?: string }).requestId).toMatch(/^lark-remote-/);
  });

  /**
   * 验证什么：桥接进程退出时，dsh 的在途 turn 必须被 `session/cancel` 掉。
   * turn 跑在常驻共享 host 里，退出清理如果只杀本地子进程，turn 会继续无人
   * 接收地跑（实测过一个孤儿 turn 在桥接死后又跑了 2h21m / 345 个 step）。
   * 缺失后果：token 继续烧、工作区被静默改写、恢复卡永远落后。
   */
  it('cancels the in-flight turn on process exit so no orphan turn is left', async () => {
    server = new FakeDshServer();
    server.register('session/prompt', () => ({ ok: true, value: { accepted: true } }));
    // 不给 turn/end：run 会一直挂在 follow 上，正好模拟"退出时 turn 还没结束"。
    server.setMuxFrames([]);
    await server.start();

    const cancels: Array<{ baseUrl: string; sessionId: string }> = [];
    const runner = new DshRunner({
      kind: 'dsh',
      sessionReader: stubReader,
      host: server.baseUrl,
      cancelOnExit: (info) => cancels.push(info),
    });

    const gen = runner.run('hold the turn open', { cwd: CWD, sessionId: SID });
    const first = await gen.next();
    expect(first.done).toBe(false);
    expect(cancels).toEqual([]);

    runner.cleanupOnExit();

    expect(cancels).toEqual([{ baseUrl: server.baseUrl, sessionId: SID }]);
    await runner.stop();
  });

  /** 未在跑时退出不得误发 cancel。 */
  it('does not cancel anything on exit when no run is active', async () => {
    const cancels: Array<{ baseUrl: string; sessionId: string }> = [];
    const runner = new DshRunner({
      kind: 'dsh',
      sessionReader: stubReader,
      host: 'http://127.0.0.1:1',
      cancelOnExit: (info) => cancels.push(info),
      fetchImpl: (() => Promise.reject(new Error('unused'))) as unknown as typeof fetch,
    });

    runner.cleanupOnExit();

    expect(cancels).toEqual([]);
  });

  it('creates a session when no sessionId is provided', async () => {
    server = new FakeDshServer();
    let created = false;
    server.register('session/create', (p) => {
      created = true;
      expect(p).toEqual({ cwd: CWD });
      return { ok: true, value: { sessionId: SID } };
    });
    server.register('session/prompt', () => ({ ok: true, value: { accepted: true } }));
    server.setMuxFrames([sessionEventFrame(SID, turnEnd('completed', 1))]);
    await server.start();

    const runner = new DshRunner({ kind: 'dsh', sessionReader: stubReader, host: server.baseUrl });
    const events = await collect(runner.run('hi', { cwd: CWD }));
    expect(created).toBe(true);
    expect(events.find((e) => e.type === 'result')).toMatchObject({ subtype: 'success' });
  });

  it('waits for the shared DSH daemon before creating a session', async () => {
    server = new FakeDshServer();
    let ensured = false;
    server.register('session/create', () => {
      expect(ensured).toBe(true);
      return { ok: true, value: { sessionId: SID } };
    });
    server.register('session/prompt', () => ({ ok: true, value: { accepted: true } }));
    server.setMuxFrames([sessionEventFrame(SID, turnEnd('completed', 1))]);
    await server.start();

    const daemon = {
      ensure: async () => {
        ensured = true;
        return server.baseUrl;
      },
    } as unknown as DshDaemon;
    const runner = new DshRunner({
      kind: 'dsh',
      sessionReader: stubReader,
      daemon,
      host: server.baseUrl,
    });
    await collect(runner.run('hi', { cwd: CWD }));
    expect(ensured).toBe(true);
  });

  it('surfaces a daemon failure before any session call', async () => {
    server = new FakeDshServer();
    let created = false;
    server.register('session/create', () => {
      created = true;
      return { ok: true, value: { sessionId: SID } };
    });
    await server.start();

    const daemon = {
      ensure: async () => {
        throw new Error('DSH 未运行');
      },
    } as unknown as DshDaemon;
    const runner = new DshRunner({
      kind: 'dsh',
      sessionReader: stubReader,
      daemon,
      host: server.baseUrl,
    });

    const events = await collect(runner.run('hi', { cwd: CWD }));
    const result = events.find((event) => event.type === 'result');
    expect(result).toMatchObject({ subtype: 'error' });
    expect(result?.type === 'result' ? result.errorMessage : '').toContain('DSH 未运行');
    expect(created).toBe(false);
  });

  it('passes agentPreset to session/create and selectModel to align model before run', async () => {
    server = new FakeDshServer();
    let createPayload: unknown;
    let selectPayload: unknown;
    server.register('session/create', (p) => {
      createPayload = p;
      return { ok: true, value: { sessionId: SID } };
    });
    server.register('session/selectModel', (p) => {
      selectPayload = p;
      return {
        ok: true,
        value: {
          selected: {
            provider: 'deepseek-official',
            model: 'deepseek-v4-pro',
            reasoningEffort: 'max',
          },
        },
      };
    });
    server.register('session/prompt', () => ({ ok: true, value: { accepted: true } }));
    server.setMuxFrames([sessionEventFrame(SID, turnEnd('completed', 1))]);
    await server.start();

    const runner = new DshRunner({
      kind: 'dsh',
      sessionReader: stubReader,
      host: server.baseUrl,
      agentPreset: 'code',
      model: 'deepseek-v4-pro',
      reasoningEffort: 'max',
    });
    await collect(runner.run('hi', { cwd: CWD }));

    expect(createPayload).toEqual({ cwd: CWD, agentPreset: 'code' });
    expect(selectPayload).toEqual({
      sessionId: SID,
      provider: 'deepseek-official',
      model: 'deepseek-v4-pro',
      reasoningEffort: 'max',
    });
  });

  it('passes the configured provider to selectModel', async () => {
    server = new FakeDshServer();
    let selectPayload: unknown;
    server.register('session/create', () => ({ ok: true, value: { sessionId: SID } }));
    server.register('session/selectModel', (p) => {
      selectPayload = p;
      return {
        ok: true,
        value: {
          selected: { provider: 'anthropic', model: 'claude-sonnet-4-5' },
        },
      };
    });
    server.register('session/prompt', () => ({ ok: true, value: { accepted: true } }));
    server.setMuxFrames([sessionEventFrame(SID, turnEnd('completed', 1))]);
    await server.start();

    const runner = new DshRunner({
      kind: 'dsh',
      sessionReader: stubReader,
      host: server.baseUrl,
      provider: 'anthropic',
      model: 'claude-sonnet-4-5',
    });
    await collect(runner.run('hi', { cwd: CWD }));

    expect(selectPayload).toEqual({
      sessionId: SID,
      provider: 'anthropic',
      model: 'claude-sonnet-4-5',
    });
  });

  it('resolves a provider-only config to that provider default model', async () => {
    server = new FakeDshServer();
    let selectPayload: unknown;
    server.register('session/create', () => ({ ok: true, value: { sessionId: SID } }));
    registerModelCatalog(server, () => ({
      ok: true,
      value: {
        default: {
          provider: 'deepseek-official',
          model: 'deepseek-flash',
          reasoningEffort: 'high',
        },
        groups: [
          {
            id: 'deepseek-official',
            name: 'DeepSeek',
            models: [{ id: 'deepseek-flash', name: 'Flash' }],
          },
          {
            id: 'anthropic',
            name: 'anthropic',
            models: [
              {
                id: 'claude-sonnet-4-5',
                name: 'Sonnet',
                reasoning: {
                  efforts: [
                    { id: 'low', name: 'low' },
                    { id: 'high', name: 'high' },
                    { id: 'max', name: 'max' },
                  ],
                  defaultEffort: 'high',
                },
              },
            ],
          },
        ],
        failures: [],
      },
    }));
    server.register('session/selectModel', (p) => {
      selectPayload = p;
      return {
        ok: true,
        value: { selected: { provider: 'anthropic', model: 'claude-sonnet-4-5' } },
      };
    });
    server.register('session/prompt', () => ({ ok: true, value: { accepted: true } }));
    server.setMuxFrames([sessionEventFrame(SID, turnEnd('completed', 1))]);
    await server.start();

    const runner = new DshRunner({
      kind: 'dsh',
      sessionReader: stubReader,
      host: server.baseUrl,
      provider: 'anthropic',
      reasoningEffort: 'max',
    });
    await collect(runner.run('hi', { cwd: CWD }));

    expect(selectPayload).toEqual({
      sessionId: SID,
      provider: 'anthropic',
      model: 'claude-sonnet-4-5',
      reasoningEffort: 'max',
    });
  });

  it('drops an effort the provider default model does not support', async () => {
    server = new FakeDshServer();
    let selectPayload: Record<string, unknown> | undefined;
    server.register('session/create', () => ({ ok: true, value: { sessionId: SID } }));
    registerModelCatalog(server, () => ({
      ok: true,
      value: {
        default: { provider: 'anthropic', model: 'claude-sonnet-4-5' },
        groups: [
          {
            id: 'anthropic',
            name: 'anthropic',
            models: [
              {
                id: 'claude-sonnet-4-5',
                name: 'Sonnet',
                reasoning: {
                  efforts: [
                    { id: 'low', name: 'low' },
                    { id: 'high', name: 'high' },
                  ],
                },
              },
            ],
          },
        ],
        failures: [],
      },
    }));
    server.register('session/selectModel', (p) => {
      selectPayload = p as Record<string, unknown>;
      return {
        ok: true,
        value: { selected: { provider: 'anthropic', model: 'claude-sonnet-4-5' } },
      };
    });
    server.register('session/prompt', () => ({ ok: true, value: { accepted: true } }));
    server.setMuxFrames([sessionEventFrame(SID, turnEnd('completed', 1))]);
    await server.start();

    const runner = new DshRunner({
      kind: 'dsh',
      sessionReader: stubReader,
      host: server.baseUrl,
      provider: 'anthropic',
      reasoningEffort: 'off',
    });
    await collect(runner.run('hi', { cwd: CWD }));

    expect(selectPayload).toEqual({
      sessionId: SID,
      provider: 'anthropic',
      model: 'claude-sonnet-4-5',
    });
  });

  it('fails closed when a provider-only config names an unavailable provider', async () => {
    server = new FakeDshServer();
    let prompted = false;
    server.register('session/create', () => ({ ok: true, value: { sessionId: SID } }));
    registerModelCatalog(server, () => ({
      ok: true,
      value: {
        default: { provider: 'deepseek-official', model: 'deepseek-flash' },
        groups: [
          {
            id: 'deepseek-official',
            name: 'DeepSeek',
            models: [{ id: 'deepseek-flash', name: 'Flash' }],
          },
        ],
        failures: [],
      },
    }));
    server.register('session/prompt', () => {
      prompted = true;
      return { ok: true, value: { accepted: true } };
    });
    server.setMuxFrames([sessionEventFrame(SID, turnEnd('completed', 1))]);
    await server.start();

    const runner = new DshRunner({
      kind: 'dsh',
      sessionReader: stubReader,
      host: server.baseUrl,
      provider: 'anthropic',
    });
    const events = await collect(runner.run('hi', { cwd: CWD }));
    const result = events.find((event) => event.type === 'result');
    expect(result).toMatchObject({ subtype: 'error' });
    expect(result?.type === 'result' ? result.errorMessage : '').toContain(
      '在 DSH 模型目录中不可用',
    );
    expect(prompted).toBe(false);
  });

  it('fails closed when an explicit provider cannot be aligned', async () => {
    server = new FakeDshServer();
    let prompted = false;
    server.register('session/create', () => ({ ok: true, value: { sessionId: SID } }));
    server.register('session/selectModel', () => ({
      ok: false,
      error: { code: 'session/model-unavailable', message: 'Select an available model' },
    }));
    server.register('session/prompt', () => {
      prompted = true;
      return { ok: true, value: { accepted: true } };
    });
    await server.start();

    const runner = new DshRunner({
      kind: 'dsh',
      sessionReader: stubReader,
      host: server.baseUrl,
      provider: 'anthropic',
      model: 'claude-sonnet-4-5',
    });
    const events = await collect(runner.run('hi', { cwd: CWD }));
    const result = events.find((event) => event.type === 'result');
    expect(result).toMatchObject({ subtype: 'error' });
    expect(result?.type === 'result' ? result.errorMessage : '').toContain(
      'Provider "anthropic" 的模型对齐失败',
    );
    expect(result?.type === 'result' ? result.errorMessage : '').toContain('DSH Web UI');
    expect(prompted).toBe(false);
  });

  it('legacy model-only selectModel failure only warns and does not block the run', async () => {
    server = new FakeDshServer();
    let selectCalled = false;
    server.register('session/create', () => ({ ok: true, value: { sessionId: SID } }));
    server.register('session/selectModel', () => {
      selectCalled = true;
      return { ok: false, error: { code: 'model-not-found', message: 'no such model' } };
    });
    server.register('session/prompt', () => ({ ok: true, value: { accepted: true } }));
    server.setMuxFrames([sessionEventFrame(SID, turnEnd('completed', 1))]);
    await server.start();

    const runner = new DshRunner({
      kind: 'dsh',
      sessionReader: stubReader,
      host: server.baseUrl,
      model: 'deepseek-v4-pro',
    });
    const events = await collect(runner.run('hi', { cwd: CWD }));
    expect(selectCalled).toBe(true);
    // run 仍成功
    expect(events.find((e) => e.type === 'result')).toMatchObject({ subtype: 'success' });
  });

  it('applies permissionPreset once before prompt via commands/execute', async () => {
    server = new FakeDshServer();
    let promptCount = 0;
    server.register('session/create', () => ({ ok: true, value: { sessionId: SID } }));
    server.register('commands/execute', () => ({
      ok: true,
      value: { commandId: 'cmd-1', result: { kind: 'success' } },
    }));
    server.register('session/prompt', () => {
      promptCount += 1;
      server.pushMuxFrame(sessionEventFrame(SID, turnEnd('completed', promptCount)));
      return { ok: true, value: { accepted: true } };
    });
    await server.start();

    const runner = new DshRunner({
      kind: 'dsh',
      sessionReader: stubReader,
      host: server.baseUrl,
      permissionPreset: 'workspace-write',
    });
    await collect(runner.run('first', { cwd: CWD }));
    await collect(runner.run('second', { cwd: CWD, sessionId: SID }));

    const permissionCalls = server.requests.filter((r) => r.method === 'commands/execute');
    expect(permissionCalls).toHaveLength(1);
    expect(permissionCalls[0].payload).toEqual({
      agentId: SID,
      line: '/permission workspace-write',
      submittedAttachments: [],
    });
    const methods = server.requests.map((r) => r.method);
    expect(methods.indexOf('commands/execute')).toBeLessThan(methods.indexOf('session/prompt'));
  });

  it('fails closed when the permission preset cannot be applied', async () => {
    server = new FakeDshServer();
    let prompted = false;
    server.register('commands/execute', () => ({
      ok: true,
      value: { result: { kind: 'error', text: 'unknown preset' } },
    }));
    server.register('session/prompt', () => {
      prompted = true;
      return { ok: true, value: { accepted: true } };
    });
    await server.start();

    const runner = new DshRunner({
      kind: 'dsh',
      sessionReader: stubReader,
      host: server.baseUrl,
      permissionPreset: 'not-a-preset',
    });
    const events = await collect(runner.run('hi', { cwd: CWD, sessionId: SID }));
    const result = events.find((e) => e.type === 'result');
    expect(result).toMatchObject({ subtype: 'error' });
    expect(result?.type === 'result' ? result.errorMessage : '').toContain('unknown preset');
    expect(prompted).toBe(false);
  });

  it('updateApprovalMode re-aligns the preset on the next run', async () => {
    server = new FakeDshServer();
    let promptCount = 0;
    server.register('session/create', () => ({ ok: true, value: { sessionId: SID } }));
    server.register('commands/execute', () => ({
      ok: true,
      value: { commandId: 'cmd-1', result: { kind: 'success' } },
    }));
    server.register('session/prompt', () => {
      promptCount += 1;
      server.pushMuxFrame(sessionEventFrame(SID, turnEnd('completed', promptCount)));
      return { ok: true, value: { accepted: true } };
    });
    await server.start();

    const runner = new DshRunner({
      kind: 'dsh',
      sessionReader: stubReader,
      host: server.baseUrl,
      permissionPreset: 'workspace-write',
    });
    await collect(runner.run('first', { cwd: CWD }));
    await runner.updateApprovalMode({ permissionPreset: 'read-only' });
    await collect(runner.run('second', { cwd: CWD, sessionId: SID }));

    const lines = server.requests
      .filter((r) => r.method === 'commands/execute')
      .map((r) => (r.payload as { line?: string }).line);
    expect(lines).toEqual(['/permission workspace-write', '/permission read-only']);
  });

  it.skipIf(isWin32(currentPlatform))(
    'selectModel aligns once per session; repeat runs on the same session skip it',
    async () => {
      // Regression: session/selectModel writes the server global default, so a
      // repeat run on the same session must not re-send it (write amplification).
      // history always returns empty (fresh-session semantics); each run's turn/end
      // is pushed when that run's prompt is accepted (causal, no pre-queued frames).
      server = new FakeDshServer();
      let selectCount = 0;
      let promptCount = 0;
      server.register('session/create', () => ({ ok: true, value: { sessionId: SID } }));
      server.register('session/selectModel', () => {
        selectCount += 1;
        return {
          ok: true,
          value: {
            selected: { provider: 'deepseek-official', model: 'deepseek-v4-pro' },
          },
        };
      });
      server.register('session/prompt', () => {
        promptCount += 1;
        // 与真实 DSH 一致：turn/end 只在该 prompt 被接受后产生。若两帧预先入队，
        // 固定间隔推送会让 run1 尚未关闭的订阅吞掉第二帧，run2 饿死等自己的
        // turn/end（CI 调度抖动下 20s 超时的根因）。
        server.pushMuxFrame(sessionEventFrame(SID, turnEnd('completed', promptCount)));
        return { ok: true, value: { accepted: true } };
      });
      server.register('session/projections', () => ({
        ok: true,
        value: { asOfSeq: -1, values: {} },
      }));
      await server.start();

      const runner = new DshRunner({
        kind: 'dsh',
        sessionReader: stubReader,
        host: server.baseUrl,
        model: 'deepseek-v4-pro',
      });
      await collect(runner.run('first', { cwd: CWD }));
      await collect(runner.run('second', { cwd: CWD, sessionId: SID }));
      // 首次 run 对齐一次，复用同一 session 的二次 run 不重复写（selectModel 写全局默认）
      expect(selectCount).toBe(1);
    },
  );

  it('does not call selectModel when model is not configured', async () => {
    server = new FakeDshServer();
    let selectCalled = false;
    server.register('session/create', () => ({ ok: true, value: { sessionId: SID } }));
    server.register('session/selectModel', () => {
      selectCalled = true;
      return { ok: true, value: {} };
    });
    server.register('session/prompt', () => ({ ok: true, value: { accepted: true } }));
    server.setMuxFrames([sessionEventFrame(SID, turnEnd('completed', 1))]);
    await server.start();

    const runner = new DshRunner({ kind: 'dsh', sessionReader: stubReader, host: server.baseUrl });
    await collect(runner.run('hi', { cwd: CWD }));
    expect(selectCalled).toBe(false);
  });

  it('falls back to an assistant prompt when the live approval channel is unavailable', async () => {
    server = new FakeDshServer();
    server.setEventStreamError('gateway/interactions-forbidden');
    server.register('session/prompt', () => ({ ok: true, value: { accepted: true } }));
    server.setMuxFrames([
      {
        type: 'session/event',
        event: {
          type: 'approval/asked',
          seq: 1,
          time: 1700000000000,
          data: { id: 'appr-1', toolName: 'bash', reason: 'run command' },
        },
      },
      sessionEventFrame(SID, turnEnd('completed', 2)),
    ]);
    await server.start();

    const runner = new DshRunner({ kind: 'dsh', sessionReader: stubReader, host: server.baseUrl });
    const events = await collect(runner.run('hi', { cwd: CWD, sessionId: SID }));
    const prompts = events.filter(
      (e): e is Extract<AgentEvent, { type: 'assistant' }> =>
        e.type === 'assistant' && e.message.content.some((c) => c.type === 'text'),
    );
    expect(prompts.length).toBeGreaterThan(0);
    const text = prompts[0].message.content.find((c) => c.type === 'text');
    expect(text && 'text' in text ? text.text : '').toContain('需要授权');
    expect(events.find((e) => e.type === 'result')).toMatchObject({ subtype: 'success' });
  });

  it.each([
    ['accept', 'allowed-once'],
    ['decline', 'rejected'],
  ] as const)(
    'maps a DSH sandbox escalation to a Feishu approval and answers %s',
    async (action, expected) => {
      server = new FakeDshServer();
      let approval: Extract<AgentEvent, { type: 'approval_requested' }> | undefined;
      server.register('session/prompt', () => ({ ok: true, value: { accepted: true } }));
      server.register('$events/result', () => {
        server.pushMuxFrame(sessionEventFrame(SID, turnEnd('completed', 3)));
        return { ok: true, value: undefined };
      });
      server.setEventFrames([
        {
          type: 'waterfall',
          event: 'approval/request',
          eventId: 'evt-1',
          agentId: SID,
          request: {
            toolName: 'bash',
            callId: 'call-1',
            reason: 'escalate sandbox to danger-full-access',
          },
        },
      ]);
      server.setMuxFrames([
        sessionEventFrame(SID, toolCall('call-1', 'bash', { command: 'echo hi' }, 1)),
        sessionEventFrame(
          SID,
          approvalAsked('appr-1', 'call-1', 'bash', 'escalate sandbox to danger-full-access', 2),
        ),
      ]);
      await server.start();

      const runner = new DshRunner({
        kind: 'dsh',
        sessionReader: stubReader,
        host: server.baseUrl,
      });
      const events: AgentEvent[] = [];
      const runPromise = (async () => {
        for await (const ev of runner.run('hi', { cwd: CWD, sessionId: SID })) {
          events.push(ev);
          if (ev.type === 'approval_requested') approval = ev;
        }
      })();

      await waitFor(() => approval !== undefined);
      await sleep(50);
      if (!approval) throw new Error('approval was not surfaced');
      await runner.respondApproval(approval.requestId, { action });
      await runPromise;

      expect(approval).toMatchObject({
        type: 'approval_requested',
        requestId: 'appr-1',
        kind: 'command',
        view: {
          requestId: 'appr-1',
          command: 'echo hi',
          commandCwd: CWD,
          reason: 'escalate sandbox to danger-full-access',
          availableDecisions: ['accept', 'decline'],
          note: expect.stringContaining('仅放行这一次调用'),
        },
      });
      const answer = server.requests.find((r) => r.method === '$events/result');
      expect(answer?.payload).toMatchObject({
        clientId: expect.stringMatching(/^fake-client-/),
        eventId: 'evt-1',
        outcome: { kind: 'result', value: expected },
      });
      expect(events.find((e) => e.type === 'result')).toMatchObject({ subtype: 'success' });
    },
  );

  it('delegates a waterfall for another session with next', async () => {
    server = new FakeDshServer();
    server.register('session/prompt', () => ({ ok: true, value: { accepted: true } }));
    server.register('$events/result', () => {
      server.pushMuxFrame(sessionEventFrame(SID, turnEnd('completed', 1)));
      return { ok: true, value: undefined };
    });
    server.setEventFrames([
      {
        type: 'waterfall',
        event: 'approval/request',
        eventId: 'evt-other',
        agentId: 'other-session',
        request: { toolName: 'bash', reason: 'other workspace' },
      },
    ]);
    await server.start();

    const runner = new DshRunner({
      kind: 'dsh',
      sessionReader: stubReader,
      host: server.baseUrl,
    });
    const events = await collect(runner.run('hi', { cwd: CWD, sessionId: SID }));
    await waitFor(() => server.requests.some((r) => r.method === '$events/result'));

    expect(events.some((e) => e.type === 'approval_requested')).toBe(false);
    const answer = server.requests.find((r) => r.method === '$events/result');
    expect(answer?.payload).toMatchObject({
      clientId: expect.stringMatching(/^fake-client-/),
      eventId: 'evt-other',
      outcome: { kind: 'next' },
    });
    expect(events.find((e) => e.type === 'result')).toMatchObject({ subtype: 'success' });
  });

  it('removes the Feishu approval when the Host resolves it elsewhere', async () => {
    server = new FakeDshServer();
    let approvalId: string | number | undefined;
    server.register('session/prompt', () => ({ ok: true, value: { accepted: true } }));
    server.setEventFrames([
      {
        type: 'waterfall',
        event: 'approval/request',
        eventId: 'evt-1',
        agentId: SID,
        request: { toolName: 'bash', callId: 'call-1', reason: 'escalate' },
      },
    ]);
    server.setMuxFrames([
      sessionEventFrame(SID, toolCall('call-1', 'bash', { command: 'echo hi' }, 1)),
      sessionEventFrame(SID, approvalAsked('appr-1', 'call-1', 'bash', 'escalate', 2)),
    ]);
    await server.start();

    const runner = new DshRunner({
      kind: 'dsh',
      sessionReader: stubReader,
      host: server.baseUrl,
    });
    const events: AgentEvent[] = [];
    const runPromise = (async () => {
      for await (const ev of runner.run('hi', { cwd: CWD, sessionId: SID })) {
        events.push(ev);
        if (ev.type === 'approval_requested') approvalId = ev.requestId;
      }
    })();

    await waitFor(() => approvalId !== undefined);
    await sleep(50);
    server.pushEventFrame({ type: 'cancel', eventId: 'evt-1' });
    await waitFor(() => events.some((e) => e.type === 'approval_resolved'));
    server.pushMuxFrame(sessionEventFrame(SID, turnEnd('completed', 3)));
    await runPromise;

    expect(events.some((e) => e.type === 'approval_resolved' && e.requestId === 'appr-1')).toBe(
      true,
    );
    expect(events.find((e) => e.type === 'result')).toMatchObject({ subtype: 'success' });
  });

  it('surfaces a DSH ask_user_question prompt and answers it by option label', async () => {
    server = new FakeDshServer();
    let question: Extract<AgentEvent, { type: 'approval_requested' }> | undefined;
    server.register('session/prompt', () => ({ ok: true, value: { accepted: true } }));
    server.register('$events/result', () => {
      server.pushMuxFrame(sessionEventFrame(SID, turnEnd('completed', 2)));
      return { ok: true, value: undefined };
    });
    server.setEventFrames([
      questionWaterfall('q-1', [
        {
          id: 'next',
          header: '下一步',
          question: NEXT_STEP_QUESTION,
          multiSelect: false,
          options: [{ label: '只修 P1', description: '修 1-7' }, { label: '先不改' }],
        },
      ]),
    ]);
    await server.start();

    const runner = new DshRunner({ kind: 'dsh', sessionReader: stubReader, host: server.baseUrl });
    const events: AgentEvent[] = [];
    const runPromise = (async () => {
      for await (const ev of runner.run('review', { cwd: CWD, sessionId: SID })) {
        events.push(ev);
        if (ev.type === 'approval_requested') question = ev;
      }
    })();

    await waitFor(() => question !== undefined);
    if (!question) throw new Error('question was not surfaced');
    expect(question).toMatchObject({
      type: 'approval_requested',
      requestId: 'q-1',
      kind: 'question',
      timeoutMs: 30 * 60 * 1000,
      view: {
        requestId: 'q-1',
        kind: 'question',
        questions: [
          {
            id: 'next',
            header: '下一步',
            question: NEXT_STEP_QUESTION,
            options: [{ label: '只修 P1', description: '修 1-7' }, { label: '先不改' }],
          },
        ],
      },
    });

    await runner.respondApproval('q-1', {
      action: 'answer',
      answers: { [NEXT_STEP_QUESTION]: '只修 P1' },
    });
    await runPromise;

    const answer = server.requests.find((r) => r.method === '$events/result');
    expect(answer?.payload).toMatchObject({
      clientId: expect.stringMatching(/^fake-client-/),
      eventId: 'q-1',
      outcome: {
        kind: 'result',
        value: { answers: [{ id: 'next', selected: ['只修 P1'] }] },
      },
    });
    expect(events.find((e) => e.type === 'result')).toMatchObject({ subtype: 'success' });
  });

  it('maps a free-text question answer to custom instead of an option label', async () => {
    server = new FakeDshServer();
    let question: Extract<AgentEvent, { type: 'approval_requested' }> | undefined;
    server.register('session/prompt', () => ({ ok: true, value: { accepted: true } }));
    server.register('$events/result', () => {
      server.pushMuxFrame(sessionEventFrame(SID, turnEnd('completed', 2)));
      return { ok: true, value: undefined };
    });
    server.setEventFrames([
      questionWaterfall('q-custom', [
        {
          id: 'next',
          question: NEXT_STEP_QUESTION,
          options: [{ label: '只修 P1' }],
        },
      ]),
    ]);
    await server.start();

    const runner = new DshRunner({ kind: 'dsh', sessionReader: stubReader, host: server.baseUrl });
    const runPromise = (async () => {
      for await (const ev of runner.run('review', { cwd: CWD, sessionId: SID })) {
        if (ev.type === 'approval_requested') question = ev;
      }
    })();

    await waitFor(() => question !== undefined);
    await runner.respondApproval('q-custom', {
      action: 'answer',
      answers: { [NEXT_STEP_QUESTION]: '我自己处理' },
    });
    await runPromise;

    const answer = server.requests.find((r) => r.method === '$events/result');
    expect(answer?.payload).toMatchObject({
      eventId: 'q-custom',
      outcome: {
        kind: 'result',
        value: { answers: [{ id: 'next', selected: [], custom: '我自己处理' }] },
      },
    });
  });

  it('treats the skip button as an empty answer batch', async () => {
    server = new FakeDshServer();
    let question: Extract<AgentEvent, { type: 'approval_requested' }> | undefined;
    server.register('session/prompt', () => ({ ok: true, value: { accepted: true } }));
    server.register('$events/result', () => {
      server.pushMuxFrame(sessionEventFrame(SID, turnEnd('completed', 2)));
      return { ok: true, value: undefined };
    });
    server.setEventFrames([
      questionWaterfall('q-skip', [
        { id: 'a', question: '问题一', options: [{ label: '选项一' }] },
        { id: 'b', question: '问题二', multiSelect: true, options: [{ label: '选项二' }] },
      ]),
    ]);
    await server.start();

    const runner = new DshRunner({ kind: 'dsh', sessionReader: stubReader, host: server.baseUrl });
    const runPromise = (async () => {
      for await (const ev of runner.run('review', { cwd: CWD, sessionId: SID })) {
        if (ev.type === 'approval_requested') question = ev;
      }
    })();

    await waitFor(() => question !== undefined);
    await runner.respondApproval('q-skip', { action: 'decline' });
    await runPromise;

    const answer = server.requests.find((r) => r.method === '$events/result');
    expect(answer?.payload).toMatchObject({
      eventId: 'q-skip',
      outcome: {
        kind: 'result',
        value: {
          answers: [
            { id: 'a', selected: [] },
            { id: 'b', selected: [] },
          ],
        },
      },
    });
  });

  it('delegates a timed-out question with next without cancelling the turn', async () => {
    server = new FakeDshServer();
    let question: Extract<AgentEvent, { type: 'approval_requested' }> | undefined;
    server.register('session/prompt', () => ({ ok: true, value: { accepted: true } }));
    server.register('$events/result', () => ({ ok: true, value: undefined }));
    server.setEventFrames([
      questionWaterfall('q-timeout', [
        { id: 'next', question: NEXT_STEP_QUESTION, options: [{ label: '只修 P1' }] },
      ]),
    ]);
    await server.start();

    const runner = new DshRunner({ kind: 'dsh', sessionReader: stubReader, host: server.baseUrl });
    const runPromise = (async () => {
      for await (const ev of runner.run('review', { cwd: CWD, sessionId: SID })) {
        if (ev.type === 'approval_requested') question = ev;
      }
    })();

    await waitFor(() => question !== undefined);
    await runner.respondApproval('q-timeout', { action: 'cancel' });
    await waitFor(() => server.requests.some((r) => r.method === '$events/result'));

    // 交回应答权：不中断 turn，也不发 session/cancel（Web UI 仍可回答）。
    expect(server.requests.some((r) => r.method === 'session/cancel')).toBe(false);
    expect(server.requests.find((r) => r.method === '$events/result')?.payload).toMatchObject({
      eventId: 'q-timeout',
      outcome: { kind: 'next' },
    });

    server.pushMuxFrame(sessionEventFrame(SID, turnEnd('completed', 2)));
    await runPromise;
  });

  it('removes the Feishu question when the Host resolves it elsewhere', async () => {
    server = new FakeDshServer();
    let questionId: string | number | undefined;
    server.register('session/prompt', () => ({ ok: true, value: { accepted: true } }));
    server.setEventFrames([
      questionWaterfall('q-answered-elsewhere', [
        { id: 'next', question: NEXT_STEP_QUESTION, options: [{ label: '只修 P1' }] },
      ]),
    ]);
    await server.start();

    const runner = new DshRunner({ kind: 'dsh', sessionReader: stubReader, host: server.baseUrl });
    const events: AgentEvent[] = [];
    const runPromise = (async () => {
      for await (const ev of runner.run('review', { cwd: CWD, sessionId: SID })) {
        events.push(ev);
        if (ev.type === 'approval_requested') questionId = ev.requestId;
      }
    })();

    await waitFor(() => questionId !== undefined);
    server.pushEventFrame({ type: 'cancel', eventId: 'q-answered-elsewhere' });
    await waitFor(() =>
      events.some((e) => e.type === 'approval_resolved' && e.requestId === 'q-answered-elsewhere'),
    );
    server.pushMuxFrame(sessionEventFrame(SID, turnEnd('completed', 2)));
    await runPromise;

    expect(
      events.some((e) => e.type === 'approval_resolved' && e.requestId === 'q-answered-elsewhere'),
    ).toBe(true);
    expect(events.find((e) => e.type === 'result')).toMatchObject({ subtype: 'success' });
  });

  it('delegates a question batch with duplicate texts to the Web UI', async () => {
    server = new FakeDshServer();
    server.register('session/prompt', () => ({ ok: true, value: { accepted: true } }));
    server.register('$events/result', () => {
      server.pushMuxFrame(sessionEventFrame(SID, turnEnd('completed', 2)));
      return { ok: true, value: undefined };
    });
    server.setEventFrames([
      questionWaterfall('q-dup', [
        { id: 'a', question: '同名问题' },
        { id: 'b', question: '同名问题' },
      ]),
    ]);
    await server.start();

    const runner = new DshRunner({ kind: 'dsh', sessionReader: stubReader, host: server.baseUrl });
    const events = await collect(runner.run('review', { cwd: CWD, sessionId: SID }));
    await waitFor(() => server.requests.some((r) => r.method === '$events/result'));

    expect(events.some((e) => e.type === 'approval_requested')).toBe(false);
    expect(server.requests.find((r) => r.method === '$events/result')?.payload).toMatchObject({
      eventId: 'q-dup',
      outcome: { kind: 'next' },
    });
  });

  it('delegates another session question with next', async () => {
    server = new FakeDshServer();
    server.register('session/prompt', () => ({ ok: true, value: { accepted: true } }));
    server.register('$events/result', () => {
      server.pushMuxFrame(sessionEventFrame(SID, turnEnd('completed', 2)));
      return { ok: true, value: undefined };
    });
    server.setEventFrames([
      questionWaterfall('q-other', [{ id: 'next', question: '别的会话的问题' }], 'other-session'),
    ]);
    await server.start();

    const runner = new DshRunner({ kind: 'dsh', sessionReader: stubReader, host: server.baseUrl });
    const events = await collect(runner.run('review', { cwd: CWD, sessionId: SID }));
    await waitFor(() => server.requests.some((r) => r.method === '$events/result'));

    expect(events.some((e) => e.type === 'approval_requested')).toBe(false);
    expect(server.requests.find((r) => r.method === '$events/result')?.payload).toMatchObject({
      eventId: 'q-other',
      outcome: { kind: 'next' },
    });
  });

  it('carries the question detail (plan review) into the card view', async () => {
    server = new FakeDshServer();
    let question: Extract<AgentEvent, { type: 'approval_requested' }> | undefined;
    server.register('session/prompt', () => ({ ok: true, value: { accepted: true } }));
    server.register('$events/result', () => {
      server.pushMuxFrame(sessionEventFrame(SID, turnEnd('completed', 2)));
      return { ok: true, value: undefined };
    });
    server.setEventFrames([
      questionWaterfall('q-plan', [
        {
          id: 'plan-review',
          header: 'Plan review',
          question: 'Approve this plan and leave plan mode?',
          detail: '# 计划\n\n1. 改 A\n2. 跑测试',
          options: [{ label: 'Approve' }, { label: 'Keep planning' }],
        },
      ]),
    ]);
    await server.start();

    const runner = new DshRunner({ kind: 'dsh', sessionReader: stubReader, host: server.baseUrl });
    const runPromise = (async () => {
      for await (const ev of runner.run('review', { cwd: CWD, sessionId: SID })) {
        if (ev.type === 'approval_requested') question = ev;
      }
    })();

    await waitFor(() => question !== undefined);
    if (!question) throw new Error('question was not surfaced');
    // plan-review 提问把计划全文放在 detail：丢在 runner 侧就成了「看不见计划就批准」。
    expect(question.view.questions?.[0]?.detail).toContain('1. 改 A');

    await runner.respondApproval('q-plan', { action: 'decline' });
    await runPromise;
  });

  it('answers a multi-select question with every selected label', async () => {
    server = new FakeDshServer();
    let question: Extract<AgentEvent, { type: 'approval_requested' }> | undefined;
    server.register('session/prompt', () => ({ ok: true, value: { accepted: true } }));
    server.register('$events/result', () => {
      server.pushMuxFrame(sessionEventFrame(SID, turnEnd('completed', 2)));
      return { ok: true, value: undefined };
    });
    server.setEventFrames([
      questionWaterfall('q-multi', [
        {
          id: 'pick',
          question: '选哪些？',
          multiSelect: true,
          options: [{ label: 'A' }, { label: 'B' }, { label: 'C' }],
        },
      ]),
    ]);
    await server.start();

    const runner = new DshRunner({ kind: 'dsh', sessionReader: stubReader, host: server.baseUrl });
    const runPromise = (async () => {
      for await (const ev of runner.run('review', { cwd: CWD, sessionId: SID })) {
        if (ev.type === 'approval_requested') question = ev;
      }
    })();

    await waitFor(() => question !== undefined);
    if (!question) throw new Error('question was not surfaced');
    expect(question.view.questions?.[0]?.multiSelect).toBe(true);

    await runner.respondApproval('q-multi', {
      action: 'answer',
      answers: { '选哪些？': ['A', 'C'] },
    });
    await runPromise;

    expect(server.requests.find((r) => r.method === '$events/result')?.payload).toMatchObject({
      eventId: 'q-multi',
      outcome: {
        kind: 'result',
        value: { answers: [{ id: 'pick', selected: ['A', 'C'] }] },
      },
    });
  });

  it('treats a multi-select question without options as a free-text answer', async () => {
    server = new FakeDshServer();
    let question: Extract<AgentEvent, { type: 'approval_requested' }> | undefined;
    server.register('session/prompt', () => ({ ok: true, value: { accepted: true } }));
    server.register('$events/result', () => {
      server.pushMuxFrame(sessionEventFrame(SID, turnEnd('completed', 2)));
      return { ok: true, value: undefined };
    });
    server.setEventFrames([
      questionWaterfall('q-free', [{ id: 'note', question: '补充说明', multiSelect: true }]),
    ]);
    await server.start();

    const runner = new DshRunner({ kind: 'dsh', sessionReader: stubReader, host: server.baseUrl });
    const runPromise = (async () => {
      for await (const ev of runner.run('review', { cwd: CWD, sessionId: SID })) {
        if (ev.type === 'approval_requested') question = ev;
      }
    })();

    await waitFor(() => question !== undefined);
    if (!question) throw new Error('question was not surfaced');
    // 无选项的多选在卡片上没有可勾内容：必须按自由文本题渲染，否则
    // coordinator 的 answerCustom 会拒绝它（用户只剩「跳过」）。
    expect(question.view.questions?.[0]?.multiSelect).toBeUndefined();

    await runner.respondApproval('q-free', { action: 'answer', answers: { 补充说明: '我自己来' } });
    await runPromise;

    expect(server.requests.find((r) => r.method === '$events/result')?.payload).toMatchObject({
      eventId: 'q-free',
      outcome: {
        kind: 'result',
        value: { answers: [{ id: 'note', selected: [], custom: '我自己来' }] },
      },
    });
  });

  it('delegates a timed question to the Web UI instead of showing a card', async () => {
    server = new FakeDshServer();
    server.register('session/prompt', () => ({ ok: true, value: { accepted: true } }));
    server.register('$events/result', () => {
      server.pushMuxFrame(sessionEventFrame(SID, turnEnd('completed', 2)));
      return { ok: true, value: undefined };
    });
    server.setEventFrames([
      questionWaterfall(
        'q-timed',
        [{ id: 'next', question: NEXT_STEP_QUESTION, options: [{ label: '只修 P1' }] }],
        SID,
        // Timed asks settle at their own foreground deadline; a card answer
        // outside that window can never land, so the Web UI keeps them.
        { wait: { callId: 'call-timed-1', timed: true } },
      ),
    ]);
    await server.start();

    const runner = new DshRunner({ kind: 'dsh', sessionReader: stubReader, host: server.baseUrl });
    const events = await collect(runner.run('review', { cwd: CWD, sessionId: SID }));
    await waitFor(() => server.requests.some((r) => r.method === '$events/result'));

    expect(events.some((e) => e.type === 'approval_requested')).toBe(false);
    expect(server.requests.find((r) => r.method === '$events/result')?.payload).toMatchObject({
      eventId: 'q-timed',
      outcome: { kind: 'next' },
    });
  });

  it('answers a re-delivered question on the current $events stream', async () => {
    server = new FakeDshServer();
    server.register('session/prompt', () => ({ ok: true, value: { accepted: true } }));
    server.register('$events/result', () => {
      server.pushMuxFrame(sessionEventFrame(SID, turnEnd('completed', 2)));
      return { ok: true, value: undefined };
    });
    const waterfall = () =>
      questionWaterfall('q-redeliver', [
        { id: 'next', question: NEXT_STEP_QUESTION, options: [{ label: '只修 P1' }] },
      ]);
    server.setEventFrames([waterfall()]);
    await server.start();

    const runner = new DshRunner({ kind: 'dsh', sessionReader: stubReader, host: server.baseUrl });
    const seen: string[] = [];
    const runPromise = (async () => {
      for await (const ev of runner.run('review', { cwd: CWD, sessionId: SID })) {
        if (ev.type === 'approval_requested') seen.push(String(ev.requestId));
      }
    })();

    await waitFor(() => seen.length === 1);
    // Host drops `$events`; the reconnect replays the still-pending waterfall
    // with a fresh clientId (api-gateway replays pending events to new clients).
    server.pushEventFrame({ close: true });
    server.pushEventFrame(waterfall());
    // 重连有 200ms 退避 + 建连开销，默认 1s 轮询窗口太紧。
    await waitFor(() => seen.length === 2, 3000);
    expect(seen).toEqual(['q-redeliver', 'q-redeliver']);

    const currentClientId = server.lastEventClientId;
    expect(currentClientId).toBeDefined();
    await runner.respondApproval('q-redeliver', {
      action: 'answer',
      answers: { [NEXT_STEP_QUESTION]: '只修 P1' },
    });
    await runPromise;

    const answer = server.requests.find((r) => r.method === '$events/result');
    expect(answer?.payload).toMatchObject({
      clientId: currentClientId,
      eventId: 'q-redeliver',
      outcome: {
        kind: 'result',
        value: { answers: [{ id: 'next', selected: ['只修 P1'] }] },
      },
    });
  });

  it('reconnects after remote mux drop and replays the snapshot (dedup by seq)', async () => {
    server = new FakeDshServer();
    server.register('session/prompt', () => ({ ok: true, value: { accepted: true } }));
    // Connection 1 emits live-a + live-b then the server drops mid-turn
    // ({close:true}); the reconnect snapshot fills the replay-part gap and the
    // reconnected stream delivers turn/end. Dedup skips already-seen seqs.
    server.setHistorySequence([
      { records: [] },
      {
        records: [
          { type: 'event', event: textChunk('live-a', 1) },
          { type: 'event', event: textChunk('live-b', 2) },
          { type: 'event', event: textChunk('replay-part', 5) },
        ],
      },
    ]);
    server.setMuxFrames([
      sessionEventFrame(SID, textChunk('live-a', 1)),
      sessionEventFrame(SID, textChunk('live-b', 2)),
      { close: true },
      sessionEventFrame(SID, turnEnd('completed', 6)),
    ]);
    await server.start();

    const runner = new DshRunner({ kind: 'dsh', sessionReader: stubReader, host: server.baseUrl });
    const events = await collect(runner.run('hi', { cwd: CWD, sessionId: SID }));

    const texts = events
      .filter((e) => e.type === 'assistant')
      .map((e) => e.message.content.find((c) => c.type === 'text'))
      .filter((c): c is { type: 'text'; text: string } => !!c)
      .map((c) => c.text);
    expect(texts).toContain('live-a');
    expect(texts).toContain('live-b');
    expect(texts).toContain('replay-part');
    expect(server.connectionCount).toBeGreaterThanOrEqual(2);
    expect(events.find((e) => e.type === 'result')).toMatchObject({ subtype: 'success' });
  });

  it('recovers a turn that ends before the mux opens (follow snapshot)', async () => {
    // Prompt is accepted and the turn completes before the subscription opens.
    // The follow snapshot must replay the already-recorded turn/end so the run
    // reaches a success terminal instead of hanging until the idle watchdog.
    server = new FakeDshServer();
    server.register('session/prompt', () => ({ ok: true, value: { accepted: true } }));
    server.setHistoryValue({
      records: [
        { type: 'event', event: textChunk('already-done ', 1) },
        { type: 'event', event: turnEnd('completed', 2) },
      ],
    });
    server.setMuxFrames([]); // live stream carries nothing — the turn already ended
    await server.start();

    const runner = new DshRunner({ kind: 'dsh', sessionReader: stubReader, host: server.baseUrl });
    const events = await collect(runner.run('hi', { cwd: CWD, sessionId: SID }));

    const texts = events
      .filter((e) => e.type === 'assistant')
      .map((e) => e.message.content.find((c) => c.type === 'text'))
      .filter((c): c is { type: 'text'; text: string } => !!c)
      .map((c) => c.text);
    expect(texts).toContain('already-done ');
    expect(events.find((e) => e.type === 'result')).toMatchObject({ subtype: 'success' });
  });

  it('second prompt in the same session consumes the current turn, not the first turn', async () => {
    // The follow snapshot is the FULL session (multiple turns), so it must
    // start after the pre-prompt high-water mark instead of replaying turn 1
    // and stopping at its turn/end.
    server = new FakeDshServer();
    server.register('session/prompt', () => ({ ok: true, value: { accepted: true } }));

    const firstText = textChunk('first answer ', 1);
    const firstEnd = turnEnd('completed', 2);
    const secondText = textChunk('second answer ', 3);
    const secondEnd = turnEnd('completed', 4);

    // The session already committed turn 1; the pre-prompt watermark is seq 2.
    server.setProjectionValue({ asOfSeq: 2, values: {} });
    server.setHistoryValue({
      records: [
        { type: 'event', event: firstText },
        { type: 'event', event: firstEnd },
        { type: 'event', event: secondText },
        { type: 'event', event: secondEnd },
      ],
    });
    server.setMuxFrames([]);
    await server.start();

    const runner = new DshRunner({
      kind: 'dsh',
      sessionReader: stubReader,
      host: server.baseUrl,
    });
    const events = await collect(runner.run('second question', { cwd: CWD, sessionId: SID }));

    const texts = events
      .filter((e) => e.type === 'assistant')
      .map((e) => e.message.content.find((c) => c.type === 'text'))
      .filter((c): c is { type: 'text'; text: string } => !!c)
      .map((c) => c.text);

    expect(texts).toEqual(['second answer ']);
    expect(texts.join('')).not.toContain('first answer');
    expect(events.find((e) => e.type === 'result')).toMatchObject({ subtype: 'success' });
  });

  it('queued prompt stays on its own turn instead of ending on the turn it queues behind', async () => {
    // 验证什么：agent 忙时 DSH 会受理 prompt 并排队（mode:'queue'），follow
    // 快照先送来的是「正在跑的 turn」的尾巴和它的 turn/end。run 若在这里收尾，
    // 卡片会在自己的 turn 开始前显示「已完成」——用户据此点 Compact，DSH 以
    // agent 不空闲拒绝。run 必须丢掉 foreign 尾巴，等自己 rpcId 的 user/message。
    const srv = new FakeDshServer();
    server = srv;
    srv.setAutoPromptMessage(false);
    srv.register('session/prompt', (payload) => {
      const { requestId } = payload as { requestId: string };
      srv.pushMuxFrame(sessionEventFrame(SID, textChunk('previous turn tail ', 1)));
      srv.pushMuxFrame(sessionEventFrame(SID, turnEnd('completed', 2)));
      srv.pushMuxFrame(sessionEventFrame(SID, promptMessage(requestId, 3)));
      srv.pushMuxFrame(sessionEventFrame(SID, textChunk('queued answer ', 4)));
      srv.pushMuxFrame(sessionEventFrame(SID, turnEnd('completed', 5)));
      return { ok: true, value: { accepted: true } };
    });
    await srv.start();

    const runner = new DshRunner({ kind: 'dsh', sessionReader: stubReader, host: srv.baseUrl });
    const events = await collect(runner.run('queued', { cwd: CWD, sessionId: SID }));

    const texts = events
      .filter((e) => e.type === 'assistant')
      .map((e) => e.message.content.find((c) => c.type === 'text'))
      .filter((c): c is { type: 'text'; text: string } => !!c)
      .map((c) => c.text);

    expect(texts).toEqual(['queued answer ']);
    expect(events.find((e) => e.type === 'result')).toMatchObject({ subtype: 'success' });
  });

  it('compact precheck refuses a session whose newest event is mid-turn', async () => {
    // 验证什么：桥接重启后内存里没有在途 run，但 DSH 服务端可能还在跑上一轮。
    // runCompact 用只读探测兜底（session/projections 水位 + session/page 末条），
    // 末条是 turn 内事件就直接给明确原因，不把注定被拒的命令发出去。
    server = new FakeDshServer();
    let commandCalled = false;
    server.register('commands/execute', () => {
      commandCalled = true;
      return { ok: true, value: { kind: 'success', text: 'Compacted 1 history item.' } };
    });
    server.setProjectionValue({ asOfSeq: 12, values: {} });
    server.setHistoryValue({
      records: [
        {
          type: 'event',
          event: {
            type: 'step/start',
            seq: 12,
            time: 1700000000000,
            data: { turn: 3, step: 2 },
          },
        },
      ],
      hasMore: false,
    });
    await server.start();

    const runner = new DshRunner({ kind: 'dsh', sessionReader: stubReader, host: server.baseUrl });
    const events = await collect(runner.runCompact('', { cwd: CWD, sessionId: SID }));

    const result = events.find((e) => e.type === 'result');
    expect(result).toMatchObject({ subtype: 'error' });
    expect(result?.type === 'result' ? result.errorMessage : '').toContain('还有一轮在跑');
    expect(commandCalled).toBe(false);
  });

  it('compact precheck proceeds when the newest event is a turn end', async () => {
    // 验证什么：末条是 turn/end 说明服务端空闲，探测必须放行而不是误拒。
    server = new FakeDshServer();
    server.register('commands/execute', () => ({
      ok: true,
      value: { kind: 'success', text: 'Compacted 2 history items.' },
    }));
    server.setProjectionValue({ asOfSeq: 4, values: {} });
    server.setHistoryValue({
      records: [{ type: 'event', event: turnEnd('completed', 4) }],
      hasMore: false,
    });
    await server.start();

    const runner = new DshRunner({ kind: 'dsh', sessionReader: stubReader, host: server.baseUrl });
    const events = await collect(runner.runCompact('', { cwd: CWD, sessionId: SID }));

    expect(events.find((e) => e.type === 'result')).toMatchObject({ subtype: 'success' });
  });

  it('compact precheck trusts session/list running over the tail-event heuristic', async () => {
    // 验证什么：`running` 是服务端权威事实，比"末条事件类型"可靠——工具往返时
    // 末条常常是 job/registered/job/settled（不在 turn 内事件白名单里），只看
    // 末条会误判空闲，把注定被拒的 /compact 发出去。
    server = new FakeDshServer();
    let commandCalled = false;
    server.register('commands/execute', () => {
      commandCalled = true;
      return { ok: true, value: { kind: 'success', text: 'Compacted 1 history item.' } };
    });
    server.setListValue({ items: [{ sessionId: SID, running: true, cwd: CWD }] });
    server.setProjectionValue({ asOfSeq: 6, values: {} });
    // 末条是 turn/end（启发式会说"空闲"），但服务端说还在跑。
    server.setHistoryValue({
      records: [{ type: 'event', event: turnEnd('completed', 6) }],
      hasMore: false,
    });
    await server.start();

    const runner = new DshRunner({ kind: 'dsh', sessionReader: stubReader, host: server.baseUrl });
    const events = await collect(runner.runCompact('', { cwd: CWD, sessionId: SID }));

    const result = events.find((e) => e.type === 'result');
    expect(result).toMatchObject({ subtype: 'error' });
    expect(result?.type === 'result' ? result.errorMessage : '').toContain('还有一轮在跑');
    expect(commandCalled).toBe(false);
  });

  it('compact precheck proceeds when session/list reports the session idle', async () => {
    // 验证什么：`running:false` 时即使末条是 turn 内事件也放行——权威信号优先，
    // 别让启发式的假阳性挡住一次合法压缩。
    server = new FakeDshServer();
    server.register('commands/execute', () => ({
      ok: true,
      value: { kind: 'success', text: 'Compacted 3 history items.' },
    }));
    server.setListValue({ items: [{ sessionId: SID, running: false, cwd: CWD }] });
    server.setProjectionValue({ asOfSeq: 9, values: {} });
    server.setHistoryValue({
      records: [
        {
          type: 'event',
          event: { type: 'step/start', seq: 9, time: 1700000000000, data: { turn: 2, step: 5 } },
        },
      ],
      hasMore: false,
    });
    await server.start();

    const runner = new DshRunner({ kind: 'dsh', sessionReader: stubReader, host: server.baseUrl });
    const events = await collect(runner.runCompact('', { cwd: CWD, sessionId: SID }));

    expect(events.find((e) => e.type === 'result')).toMatchObject({ subtype: 'success' });
  });

  it('compact executes /compact through commands/execute and finishes success', async () => {
    // 验证什么：DSH 的压缩走 commands/execute（不是 session/prompt）——后者会把
    // 文本当普通 user message 交给模型，永远压不了上下文。
    server = new FakeDshServer();
    let commandPayload: unknown;
    server.register('commands/execute', (p) => {
      commandPayload = p;
      return {
        ok: true,
        value: { kind: 'success', text: 'Compacted 12 history items (~34000 tokens).' },
      };
    });
    await server.start();

    const runner = new DshRunner({ kind: 'dsh', sessionReader: stubReader, host: server.baseUrl });
    const events = await collect(runner.runCompact('', { cwd: CWD, sessionId: SID }));

    expect(commandPayload).toEqual({
      agentId: SID,
      line: '/compact',
      submittedAttachments: [],
    });
    expect(events.find((e) => e.type === 'system')).toMatchObject({
      subtype: 'init',
      session_id: SID,
    });
    const text = events
      .filter((e) => e.type === 'assistant')
      .flatMap((e) => (e.type === 'assistant' ? e.message.content : []))
      .find((c) => c.type === 'text') as { text: string } | undefined;
    expect(text?.text).toContain('Compacted 12 history items');
    expect(events.find((e) => e.type === 'result')).toMatchObject({ subtype: 'success' });
    // 压缩不得经过 prompt（DSH 侧只会把它当模型输入）。
    expect(server.requests.some((r) => r.method === 'session/prompt')).toBe(false);
  });

  it("compact maps DSH command kind:'error' to an error result", async () => {
    // 验证什么：busy / 无历史 / 摘要失败是 DSH 的「预期拒绝」，返回 value.kind='error'
    // 而不是 RPC 错误；卡片终态必须跟着它变 error，不能显示成功。
    server = new FakeDshServer();
    server.register('commands/execute', () => ({
      ok: true,
      value: {
        kind: 'error',
        text: 'Compaction is unavailable because this process has an active compaction.',
      },
    }));
    await server.start();

    const runner = new DshRunner({ kind: 'dsh', sessionReader: stubReader, host: server.baseUrl });
    const events = await collect(runner.runCompact('', { cwd: CWD, sessionId: SID }));

    const result = events.find((e) => e.type === 'result');
    expect(result).toMatchObject({ subtype: 'error' });
    expect(result?.type === 'result' ? result.errorMessage : '').toContain(
      'Compaction is unavailable',
    );
  });

  it('compact reports an admission miss (no such command) as an error result', async () => {
    // 验证什么：命令未注册时 commands/execute 返回 ok:true 无 value（admission
    // miss，什么都没执行）；不能把「没压」当成「压完了」。
    server = new FakeDshServer();
    server.register('commands/execute', () => ({ ok: true, value: undefined }));
    await server.start();

    const runner = new DshRunner({ kind: 'dsh', sessionReader: stubReader, host: server.baseUrl });
    const events = await collect(runner.runCompact('', { cwd: CWD, sessionId: SID }));

    const result = events.find((e) => e.type === 'result');
    expect(result).toMatchObject({ subtype: 'error' });
    expect(result?.type === 'result' ? result.errorMessage : '').toContain('/compact');
  });

  it('compact requires a sessionId', async () => {
    server = new FakeDshServer();
    await server.start();
    const runner = new DshRunner({ kind: 'dsh', sessionReader: stubReader, host: server.baseUrl });

    await expect(collect(runner.runCompact('', { cwd: CWD }))).rejects.toThrow(
      'compact requires a sessionId',
    );
  });

  it('compact rejects when a turn already owns the runner', async () => {
    server = new FakeDshServer();
    server.register('session/prompt', () => ({ ok: true, value: { accepted: true } }));
    server.setMuxFrames([sessionEventFrame(SID, textChunk('partial', 1))]);
    await server.start();
    const runner = new DshRunner({ kind: 'dsh', sessionReader: stubReader, host: server.baseUrl });

    const iterator = runner.run('hi', { cwd: CWD, sessionId: SID })[Symbol.asyncIterator]();
    await iterator.next();
    await expect(collect(runner.runCompact('', { cwd: CWD, sessionId: SID }))).rejects.toThrow(
      'already running',
    );
    await runner.stop({ immediate: true });
    await iterator.return?.(undefined);
  });

  it('stop() sends session/cancel', async () => {
    server = new FakeDshServer();
    let cancelled = false;
    server.register('session/prompt', () => ({ ok: true, value: { accepted: true } }));
    server.register('session/cancel', (p) => {
      cancelled = true;
      expect(p).toEqual({ sessionId: SID });
      return { ok: true, value: { accepted: true } };
    });
    // Keep the stream open with no turn/end so the run blocks.
    server.setMuxFrames([sessionEventFrame(SID, textChunk('partial', 1))]);
    await server.start();

    const runner = new DshRunner({ kind: 'dsh', sessionReader: stubReader, host: server.baseUrl });
    const iterator = runner.run('hi', { cwd: CWD, sessionId: SID })[Symbol.asyncIterator]();
    // Consume until the first assistant event to ensure prompt was sent.
    await iterator.next();
    await runner.stop({ immediate: true });
    expect(cancelled).toBe(true);
    await iterator.return?.(undefined);
  });

  it('stop during startup cancels the created session and does not prompt', async () => {
    // Regression: createSession 挂起期间 stop() 已 abort（此时 sessionId 未知，
    // stop() 无法 cancel）。createSession 返回后 run() 必须检查 abort——cancel
    // 刚建的 session 并中断，不得继续 selectModel/prompt。
    server = new FakeDshServer();
    let cancelCalled = false;
    let promptCalled = false;
    server.register('session/create', () => ({ ok: true, value: { sessionId: SID } }));
    server.register('session/cancel', (p) => {
      cancelCalled = true;
      expect(p).toEqual({ sessionId: SID });
      return { ok: true, value: { accepted: true } };
    });
    server.register('session/prompt', () => {
      promptCalled = true;
      return { ok: true, value: { accepted: true } };
    });
    server.setMuxFrames([]);
    await server.start();

    const runner = new DshRunner({ kind: 'dsh', sessionReader: stubReader, host: server.baseUrl });
    const iterator = runner.run('hi', { cwd: CWD })[Symbol.asyncIterator]();
    // 推进到 createSession 挂起（createSession resolve 后 run() 检查 abort）。
    const first = iterator.next();
    await runner.stop({ immediate: true });
    const firstResult = await first;
    // 必须产出 interrupted result（不能裸 return——调用方依赖 result 收尾 run 卡）
    expect(firstResult.value).toMatchObject({ type: 'result', subtype: 'interrupted' });
    await iterator.return?.(undefined);
    // create 不跟随 run abort（abort 会丢掉刚建的 sessionId），而是落定后在后台补
    // cancel：/stop 立即释放队列，孤儿 session 仍会被收起。
    expect(await waitFor(() => cancelCalled, 2000)).toBe(true);
    expect(promptCalled).toBe(false);
  });

  /**
   * 验证什么：两个信号都拿不到时（session/list 无该会话 + projections 为空），
   * stop 必须返回 unconfirmed，而不能把“无法判断”当成“已空闲”假报 cancelled。
   */
  it('stop reports unconfirmed when the turn state cannot be read', async () => {
    server = new FakeDshServer();
    let cancels = 0;
    server.register('session/prompt', () => ({ ok: true, value: { accepted: true } }));
    server.register('session/projections', () => ({ ok: true, value: null }));
    server.register('session/cancel', () => {
      cancels++;
      return { ok: true, value: { accepted: true } };
    });
    server.setMuxFrames([]);
    await server.start();

    const runner = new DshRunner({ kind: 'dsh', sessionReader: stubReader, host: server.baseUrl });
    const iterator = runner.run('running', { cwd: CWD, sessionId: SID })[Symbol.asyncIterator]();
    expect((await iterator.next()).value).toMatchObject({ type: 'system', subtype: 'init' });
    const pending = iterator.next();
    await waitFor(() => server.requests.some((r) => r.method === 'session/prompt'), 2000);

    const outcome = await runner.stop({ immediate: true });
    expect(outcome).toMatchObject({ status: 'unconfirmed', sessionId: SID });
    expect(cancels).toBe(1);
    await pending.catch(() => undefined);
    await iterator.return?.(undefined);
  });

  /**
   * 验证什么：prompt 被 Host 受理但还没被 turn 取走时点停止，必须把它从
   * inbox 撤掉，而不是 `session/cancel`（cancel 的 keepInbox 会留下它，之后
   * 自动开一个无人订阅的 turn）。缺失后果：用户看到"已停止"，消息稍后却
   * 在后台跑完。
   */
  it('stop withdraws a prompt that has not started yet (no orphan turn)', async () => {
    server = new FakeDshServer();
    const updates: unknown[] = [];
    let cancelCalled = false;
    server.register('session/prompt', () => ({ ok: true, value: { accepted: true } }));
    server.register('session/updateQueue', (payload) => {
      updates.push(payload);
      return { ok: true, value: { accepted: true } };
    });
    server.register('session/cancel', () => {
      cancelCalled = true;
      return { ok: true, value: { accepted: true } };
    });
    server.setMuxFrames([]);
    await server.start();

    const inflightPath = path.join(makeTempDir('lark-remote-dsh-inflight-'), 'inflight.json');
    const runner = new DshRunner({
      kind: 'dsh',
      sessionReader: stubReader,
      host: server.baseUrl,
      inflightPath,
    });
    const iterator = runner.run('queued', { cwd: CWD, sessionId: SID })[Symbol.asyncIterator]();
    expect((await iterator.next()).value).toMatchObject({ type: 'system', subtype: 'init' });
    const pending = iterator.next();
    await waitFor(() => server.requests.some((r) => r.method === 'session/prompt'), 2000);
    const prompt = server.requests.find((r) => r.method === 'session/prompt');
    const requestId = (prompt?.payload as { requestId: string } | undefined)?.requestId;
    expect(requestId).toMatch(/^lark-remote-/);
    const store = new DshInflightStore(inflightPath);
    expect(store.list()).toMatchObject([
      { sessionId: SID, promptRequestId: requestId, baseUrl: server.baseUrl },
    ]);
    server.setProjectionValue({
      asOfSeq: 2,
      values: {
        inbox: {
          'next-turn': [{ id: 'queue-item-1', source: { kind: 'user', rpcId: requestId } }],
          'next-step': [],
        },
      },
    });

    const outcome = await runner.stop({ immediate: true });
    expect(outcome).toMatchObject({ status: 'withdrawn', sessionId: SID });
    expect(updates).toEqual([
      { sessionId: SID, itemId: 'queue-item-1', action: { kind: 'remove' } },
    ]);
    expect(cancelCalled).toBe(false);
    expect(store.list()).toEqual([]);
    await pending.catch(() => undefined);
    await iterator.return?.(undefined);
  });

  /**
   * 验证什么：prompt 已被 turn claim 时，停止只能 cancel，并在 cancel 之后
   * 确认 host 已空闲（`session/list.running === false`）才报 cancelled。
   */
  it('stop cancels a claimed turn and verifies the session is idle', async () => {
    server = new FakeDshServer();
    let running = true;
    let cancels = 0;
    server.register('session/prompt', () => ({ ok: true, value: { accepted: true } }));
    server.register('session/list', () => ({
      ok: true,
      value: { items: [{ sessionId: SID, running }] },
    }));
    server.register('session/cancel', () => {
      cancels++;
      running = false;
      return { ok: true, value: { accepted: true } };
    });
    server.setMuxFrames([]);
    await server.start();

    const runner = new DshRunner({ kind: 'dsh', sessionReader: stubReader, host: server.baseUrl });
    const iterator = runner.run('running', { cwd: CWD, sessionId: SID })[Symbol.asyncIterator]();
    expect((await iterator.next()).value).toMatchObject({ type: 'system', subtype: 'init' });
    const pending = iterator.next();
    await waitFor(() => server.requests.some((r) => r.method === 'session/prompt'), 2000);

    const outcome = await runner.stop({ immediate: true });
    expect(outcome).toMatchObject({ status: 'cancelled', sessionId: SID });
    expect(cancels).toBe(1);
    await pending.catch(() => undefined);
    await iterator.return?.(undefined);
  });

  /**
   * 验证什么：cancel 被拒且 host 仍报 turn open 时，stop 必须返回
   * unconfirmed（调用方据此提示用户），不能假报已停止。
   */
  it('stop reports unconfirmed when the host keeps the turn open', async () => {
    server = new FakeDshServer();
    let cancels = 0;
    server.register('session/prompt', () => ({ ok: true, value: { accepted: true } }));
    server.register('session/list', () => ({
      ok: true,
      value: { items: [{ sessionId: SID, running: true }] },
    }));
    server.register('session/cancel', () => {
      cancels++;
      return { ok: false, error: { code: 'transport', message: 'host down' } };
    });
    server.setMuxFrames([]);
    await server.start();

    const runner = new DshRunner({ kind: 'dsh', sessionReader: stubReader, host: server.baseUrl });
    const iterator = runner.run('running', { cwd: CWD, sessionId: SID })[Symbol.asyncIterator]();
    expect((await iterator.next()).value).toMatchObject({ type: 'system', subtype: 'init' });
    const pending = iterator.next();
    await waitFor(() => server.requests.some((r) => r.method === 'session/prompt'), 2000);

    const outcome = await runner.stop({ immediate: true });
    expect(outcome).toMatchObject({ status: 'unconfirmed', sessionId: SID });
    expect(cancels).toBe(2);
    await pending.catch(() => undefined);
    await iterator.return?.(undefined);
  });

  /**
   * 验证什么：stop 与 `session/prompt` 在途竞态——客户端 abort 了请求，但
   * Host 仍可能受理；stop 必须在 abort 后补查 inbox，把迟到的那条撤掉，
   * 否则它会开一个无人订阅的 turn。
   */
  it('stop withdraws a prompt admitted after the abort (in-flight prompt race)', async () => {
    server = new FakeDshServer();
    const updates: unknown[] = [];
    let cancelCalled = false;
    server.register('session/prompt', (payload) => {
      const requestId = (payload as { requestId?: string } | undefined)?.requestId;
      // 模拟 Host 已受理但响应晚到（客户端先 abort）。
      server.setProjectionValue({
        asOfSeq: 1,
        values: {
          inbox: {
            'next-turn': [{ id: 'late-item', source: { kind: 'user', rpcId: requestId } }],
            'next-step': [],
          },
        },
      });
      return { ok: true, value: { accepted: true } };
    });
    server.register('session/updateQueue', (payload) => {
      updates.push(payload);
      return { ok: true, value: { accepted: true } };
    });
    server.register('session/cancel', () => {
      cancelCalled = true;
      return { ok: true, value: { accepted: true } };
    });
    server.setResponseDelayMs('session/prompt', 400);
    server.setMuxFrames([]);
    await server.start();

    const runner = new DshRunner({ kind: 'dsh', sessionReader: stubReader, host: server.baseUrl });
    const iterator = runner.run('slow admit', { cwd: CWD, sessionId: SID })[Symbol.asyncIterator]();
    expect((await iterator.next()).value).toMatchObject({ type: 'system', subtype: 'init' });
    const pending = iterator.next();
    await waitFor(() => server.requests.some((r) => r.method === 'session/prompt'), 2000);

    const outcome = await runner.stop({ immediate: true });
    expect(outcome).toMatchObject({ status: 'withdrawn', sessionId: SID });
    expect(updates).toHaveLength(1);
    expect(updates[0]).toMatchObject({ itemId: 'late-item', action: { kind: 'remove' } });
    expect(cancelCalled).toBe(false);
    await pending.catch(() => undefined);
    await iterator.return?.(undefined);
  });

  it('stop during the pre-prompt fetch keeps the durable prompt identity', async () => {
    server = new FakeDshServer();
    let requestId = '';
    server.setResponseDelayMs('session/prompt', 2000);
    server.register('session/prompt', () => ({ ok: true, value: { accepted: true } }));
    server.register('session/list', () => ({
      ok: true,
      value: { items: [{ sessionId: SID, running: false }] },
    }));
    server.setMuxFrames([]);
    await server.start();

    const inflightPath = path.join(makeTempDir('lark-remote-dsh-inflight-'), 'inflight.json');
    const runner = new DshRunner({
      kind: 'dsh',
      sessionReader: stubReader,
      host: server.baseUrl,
      inflightPath,
    });
    const iterator = runner.run('slow fetch', { cwd: CWD, sessionId: SID })[Symbol.asyncIterator]();
    expect((await iterator.next()).value).toMatchObject({ type: 'system', subtype: 'init' });
    const pending = iterator.next();
    expect(
      await waitFor(() => server.requests.some((r) => r.method === 'session/prompt'), 5000),
    ).toBe(true);
    const prompt = server.requests.find((r) => r.method === 'session/prompt');
    requestId = (prompt?.payload as { requestId?: string } | undefined)?.requestId ?? '';
    expect(requestId).toMatch(/^lark-remote-/);
    expect(await runner.stop({ immediate: true })).toMatchObject({ status: 'cancelled' });
    await pending.catch(() => undefined);
    const entries = new DshInflightStore(inflightPath).list();
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      sessionId: SID,
      promptRequestId: requestId,
      baseUrl: server.baseUrl,
      cwd: CWD,
    });
    await iterator.return?.(undefined);
  });

  /**
   * 验证什么：停止后本地 lane 立刻放行，但下一条 prompt 必须等 cancel 真正
   * 到达 Host 再发（否则 session 级 cancel 可能打在新 turn 上）。
   */
  it('the next prompt waits for the stop cancel to reach the host', async () => {
    server = new FakeDshServer();
    let running = true;
    let cancelAppliedAt = 0;
    const promptTimes: number[] = [];
    server.register('session/prompt', () => {
      promptTimes.push(Date.now());
      return { ok: true, value: { accepted: true } };
    });
    server.register('session/list', () => ({
      ok: true,
      value: { items: [{ sessionId: SID, running }] },
    }));
    server.register('session/cancel', () => {
      cancelAppliedAt = Date.now();
      running = false;
      return { ok: true, value: { accepted: true } };
    });
    server.setResponseDelayMs('session/cancel', 300);
    server.setMuxFrames([]);
    await server.start();

    const runner = new DshRunner({ kind: 'dsh', sessionReader: stubReader, host: server.baseUrl });
    const first = runner.run('first', { cwd: CWD, sessionId: SID })[Symbol.asyncIterator]();
    expect((await first.next()).value).toMatchObject({ type: 'system', subtype: 'init' });
    const firstTurn = first.next();
    await waitFor(() => promptTimes.length === 1, 2000);

    const stopPromise = runner.stop({ immediate: true });
    await firstTurn.catch(() => undefined);

    const second = runner.run('second', { cwd: CWD, sessionId: SID })[Symbol.asyncIterator]();
    expect((await second.next()).value).toMatchObject({ type: 'system', subtype: 'init' });
    const secondTurn = second.next();
    await waitFor(() => promptTimes.length === 2, 3000);
    expect(cancelAppliedAt).toBeGreaterThan(0);
    // 没有 gate 时第二条 prompt 会在 cancel 发出后立刻到达（个位数 ms）。
    expect(promptTimes[1]! - cancelAppliedAt).toBeGreaterThanOrEqual(250);

    expect(await stopPromise).toMatchObject({ status: 'cancelled' });
    await runner.stop({ immediate: true });
    await secondTurn.catch(() => undefined);
    await second.return?.(undefined);
  });

  /**
   * 验证什么：第一次 cancel 被接受但 host 仍报 running 时，stop 会补发第二次
   * cancel；这次重试是 session 级的，必须仍被 stop gate 挡住，不能打到下一条
   * prompt 新开的 turn 上。
   */
  it('stop retry cancel cannot hit the successor turn', async () => {
    server = new FakeDshServer();
    let running = true;
    let cancels = 0;
    const trace: string[] = [];
    server.register('session/prompt', () => {
      trace.push('prompt');
      return { ok: true, value: { accepted: true } };
    });
    server.register('session/list', () => ({
      ok: true,
      value: { items: [{ sessionId: SID, running }] },
    }));
    server.register('session/cancel', () => {
      cancels += 1;
      trace.push(`cancel-${cancels}`);
      if (cancels >= 2) running = false;
      return { ok: true, value: { accepted: true } };
    });
    server.setMuxFrames([]);
    await server.start();

    const runner = new DshRunner({ kind: 'dsh', sessionReader: stubReader, host: server.baseUrl });
    const first = runner.run('first', { cwd: CWD, sessionId: SID })[Symbol.asyncIterator]();
    expect((await first.next()).value).toMatchObject({ type: 'system', subtype: 'init' });
    const firstTurn = first.next();
    await waitFor(() => trace.length === 1, 2000);

    const stopPromise = runner.stop({ immediate: true });
    await firstTurn.catch(() => undefined);

    const second = runner.run('second', { cwd: CWD, sessionId: SID })[Symbol.asyncIterator]();
    expect((await second.next()).value).toMatchObject({ type: 'system', subtype: 'init' });
    const secondTurn = second.next();
    await waitFor(() => trace.filter((item) => item === 'prompt').length === 2, 3000);

    expect(await stopPromise).toMatchObject({ status: 'cancelled' });
    // The successor prompt must be submitted only after both cancel attempts.
    expect(trace).toEqual(['prompt', 'cancel-1', 'cancel-2', 'prompt']);

    await runner.stop({ immediate: true });
    await secondTurn.catch(() => undefined);
    await second.return?.(undefined);
  });

  it('inflight markers are recorded, cleared and reconciled on startup', async () => {
    const store = new DshInflightStore(
      path.join(makeTempDir('lark-remote-dsh-inflight-'), 'inflight.json'),
    );
    store.record({
      sessionId: SID,
      promptRequestId: 'lark-remote-p1',
      baseUrl: 'http://dsh.invalid',
      cwd: CWD,
    });
    expect(store.list()).toMatchObject([
      { sessionId: SID, promptRequestId: 'lark-remote-p1', baseUrl: 'http://dsh.invalid' },
    ]);

    const notices: string[] = [];
    const result = await reconcileInflightDshRuns({
      store,
      client: {
        baseUrl: 'http://dsh.invalid',
        findPendingPrompt: async () => 'item-1',
        removeQueuedPrompt: async () => true,
        openTurnState: async () => 'open',
      },
      notify: async (text) => {
        notices.push(text);
      },
    });
    expect(result).toMatchObject({ removed: 1, open: 1, skipped: false });
    expect(store.list()).toEqual([]);
    expect(notices[0]).toContain('DSH turn');
    expect(notices[0]).toContain(SID.slice(0, 8));
  });

  it('test_anchor_dsh_stop_with_hung_unary_releases_run', async () => {
    // 服务接受连接但不返回任何 unary 响应时，stop() 必须让 run 结束，
    // 否则 workspace 串行队列被永久占住。fetchImpl 永不 resolve，只在 abort 时
    // reject（模拟真实 fetch 的 AbortSignal 行为）。
    const fetchImpl = ((url: string, init?: { signal?: AbortSignal }) => {
      // cancel 照常应答（服务端还能处理控制请求），其余 unary 永不返回。
      if (String(url).endsWith('/api/session/cancel')) {
        return Promise.resolve(
          new Response(JSON.stringify({ result: { ok: true, value: { accepted: true } } }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        );
      }
      return new Promise((_resolve, reject) => {
        const onAbort = (): void => {
          reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
        };
        if (init?.signal?.aborted) onAbort();
        else init?.signal?.addEventListener('abort', onAbort, { once: true });
      });
    }) as unknown as typeof fetch;

    const runner = new DshRunner({
      kind: 'dsh',
      sessionReader: stubReader,
      host: 'http://127.0.0.1:1',
      credentialsFile: NO_CREDENTIALS_FILE,
      fetchImpl,
    });

    const events: AgentEvent[] = [];
    const done = (async () => {
      for await (const ev of runner.run('hi', { cwd: CWD, sessionId: SID })) {
        events.push(ev);
      }
    })();

    // 等 run 进入 unary 挂起（synthetic init 已产出）。
    expect(await waitFor(() => events.some((e) => e.type === 'system'), 2000)).toBe(true);
    await runner.stop({ immediate: true });

    // stop 后必须收尾（不能等 60s 超时）：generator 结束 + interrupted result。
    expect(await waitFor(() => !runner.isRunning, 2000)).toBe(true);
    await done;
    expect(events.find((e) => e.type === 'result')).toMatchObject({
      subtype: 'interrupted',
    });
  });

  it('approval for a tool/call frame without arguments/turn shows tool name and an empty turnId', async () => {
    server = new FakeDshServer();
    let approval: Extract<AgentEvent, { type: 'approval_requested' }> | undefined;
    server.register('session/prompt', () => ({ ok: true, value: { accepted: true } }));
    server.register('$events/result', () => {
      server.pushMuxFrame(sessionEventFrame(SID, turnEnd('completed', 3)));
      return { ok: true, value: undefined };
    });
    server.setEventFrames([
      {
        type: 'waterfall',
        event: 'approval/request',
        eventId: 'evt-1',
        agentId: SID,
        request: { toolName: 'bash', callId: 'call-1', reason: 'needs sandbox' },
      },
    ]);
    server.setMuxFrames([
      // 省略可选的 arguments / turn：审批卡不能凭空捏出命令或工具入参，
      // turnId 也必须为空（而不是把 undefined 拼成 "undefined"）。
      sessionEventFrame(SID, {
        type: 'tool/call',
        seq: 1,
        time: 1700000000000,
        data: { callId: 'call-1', name: 'bash' },
      } as DshSessionEvent),
      sessionEventFrame(SID, approvalAsked('appr-1', 'call-1', 'bash', 'needs sandbox', 2)),
    ]);
    await server.start();

    const runner = new DshRunner({
      kind: 'dsh',
      sessionReader: stubReader,
      host: server.baseUrl,
    });
    const events: AgentEvent[] = [];
    const runPromise = (async () => {
      for await (const ev of runner.run('hi', { cwd: CWD, sessionId: SID })) {
        events.push(ev);
        if (ev.type === 'approval_requested') approval = ev;
      }
    })();

    await waitFor(() => approval !== undefined);
    if (!approval) throw new Error('approval was not surfaced');
    await runner.respondApproval(approval.requestId, { action: 'accept' });
    await runPromise;

    expect(approval).toMatchObject({
      type: 'approval_requested',
      requestId: 'appr-1',
      kind: 'tool',
      turnId: '',
      view: {
        requestId: 'appr-1',
        toolName: 'bash',
        reason: 'needs sandbox',
        availableDecisions: ['accept', 'decline'],
      },
    });
    expect(approval.view).not.toHaveProperty('command');
    expect(approval.view).not.toHaveProperty('toolInput');
  });

  it('a live goal projection emits goal_state for this session only', async () => {
    server = new FakeDshServer();
    server.register('session/create', () => ({ ok: true, value: { sessionId: SID } }));
    server.register('session/prompt', () => ({ ok: true, value: { accepted: true } }));
    server.setControlFrames([
      {
        type: 'baseline',
        value: {
          projections: {
            [SID]: {
              asOfSeq: 0,
              values: { goal: { current: { goal: GOAL_SNAPSHOT, roundsStarted: 1 } } },
            },
            // 别的会话的 goal 帧必须被过滤，不能串到本 run。
            'session-other': {
              asOfSeq: 0,
              values: {
                goal: {
                  current: {
                    goal: { ...GOAL_SNAPSHOT, id: 'goal-other' },
                    roundsStarted: 9,
                  },
                },
              },
            },
          },
        },
      },
    ]);
    server.setMuxFrames([
      sessionEventFrame(SID, textChunk('working', 1)),
      sessionEventFrame(SID, turnEnd('completed', 2)),
    ]);
    await server.start();

    const runner = new DshRunner({ kind: 'dsh', sessionReader: stubReader, host: server.baseUrl });
    const events = await collect(runner.run('hi', { cwd: CWD }));

    const created = events.filter(
      (e) => e.type === 'goal_state' && (e as { goal?: { id?: string } }).goal?.id === 'goal-1',
    );
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({
      type: 'goal_state',
      known: true,
      goal: { id: 'goal-1', objective: '把发布流程补齐', phase: 'active', roundsStarted: 1 },
    });
    expect(
      events.some(
        (e) =>
          e.type === 'goal_state' && (e as { goal?: { id?: string } }).goal?.id === 'goal-other',
      ),
    ).toBe(false);
  });

  it('post-cancel withdraw removes an inbox prompt left behind by keepInbox cancel', async () => {
    server = new FakeDshServer();
    const updates: unknown[] = [];
    let running = true;
    let requestId = '';
    server.register('session/prompt', (payload) => {
      requestId = (payload as { requestId?: string } | undefined)?.requestId ?? '';
      return { ok: true, value: { accepted: true } };
    });
    server.register('session/list', () => ({
      ok: true,
      value: { items: [{ sessionId: SID, running }] },
    }));
    server.register('session/cancel', () => {
      running = false;
      // cancel 是 keepInbox：模拟 cancel 之后 inbox 里仍留着这条 prompt。
      // 它必须在 cancel 时才出现，否则会先走「未开始 → 直接撤回」分支。
      server.setProjectionValue({
        asOfSeq: 1,
        values: {
          inbox: {
            'next-turn': [{ id: 'leftover-item', source: { kind: 'user', rpcId: requestId } }],
            'next-step': [],
          },
        },
      });
      return { ok: true, value: { accepted: true } };
    });
    server.register('session/updateQueue', (payload) => {
      updates.push(payload);
      return { ok: true, value: { accepted: true } };
    });
    server.setMuxFrames([]);
    await server.start();

    const inflightPath = path.join(makeTempDir('lark-remote-dsh-inflight-'), 'inflight.json');
    const runner = new DshRunner({
      kind: 'dsh',
      sessionReader: stubReader,
      host: server.baseUrl,
      inflightPath,
    });
    const iterator = runner.run('running', { cwd: CWD, sessionId: SID })[Symbol.asyncIterator]();
    expect((await iterator.next()).value).toMatchObject({ type: 'system', subtype: 'init' });
    const pending = iterator.next();
    await waitFor(() => server.requests.some((r) => r.method === 'session/prompt'), 2000);

    const outcome = await runner.stop({ immediate: true });
    expect(outcome).toMatchObject({ status: 'cancelled', sessionId: SID });
    // cancel 之后补撤回：inbox 里的迟到 prompt 被撤掉，inflight 标记才清除。
    expect(updates).toMatchObject([
      { sessionId: SID, itemId: 'leftover-item', action: { kind: 'remove' } },
    ]);
    expect(new DshInflightStore(inflightPath).list()).toEqual([]);
    await pending.catch(() => undefined);
    await iterator.return?.(undefined);
  });
});

describe('DshRunner session-service readiness', () => {
  let server: FakeDshServer;

  afterEach(async () => {
    await server?.stop();
  });

  function managedDaemon(baseUrl: string): DshDaemon {
    return { ensure: async () => baseUrl } as unknown as DshDaemon;
  }

  const serviceUnavailable = {
    ok: false as const,
    error: {
      code: 'gateway/service-unavailable',
      message: 'active Service "sessionController" is unavailable',
    },
  };

  it('retries selectModel while the session service is still starting', async () => {
    server = new FakeDshServer();
    let selectCalls = 0;
    let prompted = false;
    server.register('session/selectModel', () => {
      selectCalls += 1;
      if (selectCalls === 1) return serviceUnavailable;
      return {
        ok: true,
        value: { selected: { provider: 'anthropic', model: 'claude-sonnet-4-5' } },
      };
    });
    server.register('session/prompt', () => {
      prompted = true;
      return { ok: true, value: { accepted: true } };
    });
    server.setMuxFrames([sessionEventFrame(SID, turnEnd('completed', 1))]);
    await server.start();

    const runner = new DshRunner({
      kind: 'dsh',
      sessionReader: stubReader,
      host: server.baseUrl,
      provider: 'anthropic',
      model: 'claude-sonnet-4-5',
      alignmentRetryTimeoutMs: 1_000,
    });
    const events = await collect(runner.run('hi', { cwd: CWD, sessionId: SID }));

    expect(selectCalls).toBe(2);
    expect(prompted).toBe(true);
    expect(events.find((e) => e.type === 'result')).toMatchObject({ subtype: 'success' });
  });

  it('reports a starting DSH service instead of blaming the provider', async () => {
    server = new FakeDshServer();
    let prompted = false;
    server.register('session/selectModel', () => serviceUnavailable);
    server.register('session/prompt', () => {
      prompted = true;
      return { ok: true, value: { accepted: true } };
    });
    await server.start();

    const runner = new DshRunner({
      kind: 'dsh',
      sessionReader: stubReader,
      host: server.baseUrl,
      provider: 'opencode-go',
      model: 'deepseek-v4.1-flash',
      alignmentRetryTimeoutMs: 120,
    });
    const events = await collect(runner.run('hi', { cwd: CWD, sessionId: SID }));
    const result = events.find((e) => e.type === 'result');
    const message = result?.type === 'result' ? (result.errorMessage ?? '') : '';

    expect(result).toMatchObject({ subtype: 'error' });
    expect(message).toContain('仍未就绪');
    expect(message).not.toContain('DSH Web UI');
    expect(prompted).toBe(false);
  });

  it('retries permission alignment while the session service is still starting', async () => {
    server = new FakeDshServer();
    let permissionCalls = 0;
    let prompted = false;
    server.register('commands/execute', () => {
      permissionCalls += 1;
      if (permissionCalls === 1) return serviceUnavailable;
      return { ok: true, value: { result: { kind: 'success' } } };
    });
    server.register('session/prompt', () => {
      prompted = true;
      return { ok: true, value: { accepted: true } };
    });
    server.setMuxFrames([sessionEventFrame(SID, turnEnd('completed', 1))]);
    await server.start();

    const runner = new DshRunner({
      kind: 'dsh',
      sessionReader: stubReader,
      host: server.baseUrl,
      permissionPreset: 'workspace-write',
      alignmentRetryTimeoutMs: 1_000,
    });
    const events = await collect(runner.run('hi', { cwd: CWD, sessionId: SID }));

    expect(permissionCalls).toBe(2);
    expect(prompted).toBe(true);
    expect(events.find((e) => e.type === 'result')).toMatchObject({ subtype: 'success' });
  });

  it('waits for the session service before the first RPC when the daemon manages the host', async () => {
    server = new FakeDshServer();
    let listCalls = 0;
    server.register('session/list', () => {
      listCalls += 1;
      if (listCalls === 1) return serviceUnavailable;
      return { ok: true, value: { items: [] } };
    });
    server.register('session/selectModel', () => ({
      ok: true,
      value: { selected: { provider: 'anthropic', model: 'claude-sonnet-4-5' } },
    }));
    server.register('session/prompt', () => ({ ok: true, value: { accepted: true } }));
    server.setMuxFrames([sessionEventFrame(SID, turnEnd('completed', 1))]);
    await server.start();

    const runner = new DshRunner({
      kind: 'dsh',
      sessionReader: stubReader,
      host: server.baseUrl,
      daemon: managedDaemon(server.baseUrl),
      provider: 'anthropic',
      model: 'claude-sonnet-4-5',
      serviceReadyTimeoutMs: 2_000,
    });
    const events = await collect(runner.run('hi', { cwd: CWD, sessionId: SID }));

    expect(listCalls).toBeGreaterThanOrEqual(2);
    expect(events.find((e) => e.type === 'result')).toMatchObject({ subtype: 'success' });
  });

  it('does not block a host whose readiness probe endpoint is unsupported', async () => {
    server = new FakeDshServer();
    server.register('session/list', () => ({
      ok: false,
      error: {
        code: 'gateway/invocation-unavailable',
        message: 'no active Remote method exports this endpoint',
      },
    }));
    server.register('session/selectModel', () => ({
      ok: true,
      value: { selected: { provider: 'anthropic', model: 'claude-sonnet-4-5' } },
    }));
    server.register('session/prompt', () => ({ ok: true, value: { accepted: true } }));
    server.setMuxFrames([sessionEventFrame(SID, turnEnd('completed', 1))]);
    await server.start();

    const runner = new DshRunner({
      kind: 'dsh',
      sessionReader: stubReader,
      host: server.baseUrl,
      daemon: managedDaemon(server.baseUrl),
      provider: 'anthropic',
      model: 'claude-sonnet-4-5',
      serviceReadyTimeoutMs: 2_000,
    });
    const events = await collect(runner.run('hi', { cwd: CWD, sessionId: SID }));

    expect(events.find((e) => e.type === 'result')).toMatchObject({ subtype: 'success' });
  });

  it('fails with a clear message when the session service never activates', async () => {
    server = new FakeDshServer();
    let prompted = false;
    server.register('session/list', () => serviceUnavailable);
    server.register('session/prompt', () => {
      prompted = true;
      return { ok: true, value: { accepted: true } };
    });
    await server.start();

    const runner = new DshRunner({
      kind: 'dsh',
      sessionReader: stubReader,
      host: server.baseUrl,
      daemon: managedDaemon(server.baseUrl),
      serviceReadyTimeoutMs: 80,
    });
    const events = await collect(runner.run('hi', { cwd: CWD, sessionId: SID }));
    const result = events.find((e) => e.type === 'result');
    const message = result?.type === 'result' ? (result.errorMessage ?? '') : '';

    expect(result).toMatchObject({ subtype: 'error' });
    expect(message).toContain('未完成 session 服务启动');
    expect(prompted).toBe(false);
  });
});

describe('DshRunner stop state', () => {
  it('isRunning reflects an in-flight run', async () => {
    const server = new FakeDshServer();
    server.register('session/prompt', () => ({ ok: true, value: { accepted: true } }));
    server.setMuxFrames([sessionEventFrame(SID, turnEnd('completed', 1))]);
    await server.start();
    const runner = new DshRunner({ kind: 'dsh', sessionReader: stubReader, host: server.baseUrl });
    expect(runner.isRunning).toBe(false);
    await collect(runner.run('hi', { cwd: CWD, sessionId: SID }));
    expect(runner.isRunning).toBe(false);
    await server.stop();
  });

  it('createSession failure cleans up running state', async () => {
    const server = new FakeDshServer();
    server.register('session/create', () => ({
      ok: false,
      error: { code: 'internal', message: 'session create boom' },
    }));
    await server.start();
    const runner = new DshRunner({ kind: 'dsh', sessionReader: stubReader, host: server.baseUrl });
    const events = await collect(runner.run('hi', { cwd: CWD }));
    // 失败也要产出 error result，且不再泄漏 running 状态
    expect(events.find((e) => e.type === 'result')).toMatchObject({
      subtype: 'error',
      errorMessage: expect.stringContaining('session create boom'),
    });
    expect(runner.isRunning).toBe(false);
    // 状态未污染：清理后再次 run（这次成功）可正常执行
    server.register('session/create', () => ({ ok: true, value: { sessionId: SID } }));
    server.register('session/prompt', () => ({ ok: true, value: { accepted: true } }));
    server.setMuxFrames([sessionEventFrame(SID, turnEnd('completed', 1))]);
    const events2 = await collect(runner.run('hi', { cwd: CWD }));
    expect(events2.find((e) => e.type === 'result')).toMatchObject({ subtype: 'success' });
    expect(runner.isRunning).toBe(false);
    await server.stop();
  });

  it('authenticates against a protected host with the launch token', async () => {
    const server = new FakeDshServer();
    server.setRequireAuth(true, 'secret-token');
    server.register('session/create', () => ({ ok: true, value: { sessionId: SID } }));
    server.register('session/prompt', () => ({ ok: true, value: { accepted: true } }));
    server.setMuxFrames([sessionEventFrame(SID, turnEnd('completed', 1))]);
    await server.start();

    const runner = new DshRunner({
      kind: 'dsh',
      sessionReader: stubReader,
      host: server.baseUrl,
      token: 'secret-token',
      credentialsFile: NO_CREDENTIALS_FILE,
    });
    const events = await collect(runner.run('hi', { cwd: CWD }));
    expect(events.find((e) => e.type === 'result')).toMatchObject({ subtype: 'success' });
    await server.stop();
  });

  it('surfaces a 401 when the launch token is missing', async () => {
    const server = new FakeDshServer();
    server.setRequireAuth(true, 'secret-token');
    await server.start();

    const runner = new DshRunner({
      kind: 'dsh',
      sessionReader: stubReader,
      host: server.baseUrl,
      credentialsFile: NO_CREDENTIALS_FILE,
    });
    const events = await collect(runner.run('hi', { cwd: CWD }));
    expect(events.find((e) => e.type === 'result')).toMatchObject({
      subtype: 'error',
      errorMessage: expect.stringContaining('DSH HTTP 401'),
    });
    await server.stop();
  });

  it('getStatusInfo reports kind/model/host', async () => {
    const runner = new DshRunner({
      kind: 'dsh',
      sessionReader: stubReader,
      host: 'http://127.0.0.1:3080',
    });
    const info = runner.getStatusInfo();
    expect(info.kind).toBe('dsh');
    expect(info.model).toBe('DSH');
    expect(info.provider).toBe('deepseek-official');
    expect(info.extras?.host).toBe('http://127.0.0.1:3080');
  });

  it('getStatusInfo includes preset/model/reasoning when configured', () => {
    const runner = new DshRunner({
      kind: 'dsh',
      sessionReader: stubReader,
      host: 'http://127.0.0.1:3080',
      agentPreset: 'code',
      permissionPreset: 'workspace-write',
      provider: 'anthropic',
      model: 'deepseek-v4-pro',
      reasoningEffort: 'max',
    });
    const info = runner.getStatusInfo();
    expect(info.model).toBe('deepseek-v4-pro');
    expect(info.provider).toBe('anthropic');
    expect(info.extras).toEqual({
      host: 'http://127.0.0.1:3080',
      preset: 'code',
      permissionPreset: 'workspace-write',
      reasoning: 'max',
    });
  });
});

describe('DshRunner host turn stop', () => {
  let server: FakeDshServer;

  afterEach(async () => {
    await server?.stop();
  });

  const HOST_GOAL = {
    id: 'goal-host',
    objective: '把宿主轮次停掉',
    phase: 'paused',
    maxGoalRounds: 3,
  };

  function makeRunner(): DshRunner {
    return new DshRunner({ kind: 'dsh', sessionReader: stubReader, host: server.baseUrl });
  }

  it('cancels a host-side turn by session id and reports the paused goal', async () => {
    // 验证什么：没有本地 activeRun 时，也能按 sessionId 取消宿主 turn；
    // goal-round-driver 在 goal turn aborted 后会把目标置 paused，卡片据此
    // 告诉用户「目标已暂停」。缺失时 stop 对恢复会话完全无效。
    server = new FakeDshServer();
    let running = true;
    let cancelCalls = 0;
    server.register('session/list', () => ({
      ok: true,
      value: { items: [{ sessionId: SID, running, cwd: CWD }] },
    }));
    server.register('session/cancel', () => {
      cancelCalls++;
      running = false;
      return { ok: true, value: {} };
    });
    server.register('session/projections', () => ({
      ok: true,
      value: {
        asOfSeq: 0,
        values: {
          goal: { current: { goal: HOST_GOAL, roundsStarted: 1 } },
        },
      },
    }));
    await server.start();

    const result = await makeRunner().cancelHostTurn(SID);

    expect(cancelCalls).toBe(1);
    expect(result).toMatchObject({
      status: 'cancelled',
      sessionId: SID,
      goalPhase: 'paused',
    });
  });

  it('does not send a cancel when the host already reports the session idle', async () => {
    // 验证什么：空闲会话不能被报成「已停止」。openTurnState=closed → noop，
    // 且不调用 session/cancel。
    server = new FakeDshServer();
    let cancelCalls = 0;
    server.register('session/list', () => ({
      ok: true,
      value: { items: [{ sessionId: SID, running: false, cwd: CWD }] },
    }));
    server.register('session/cancel', () => {
      cancelCalls++;
      return { ok: true, value: {} };
    });
    await server.start();

    const result = await makeRunner().cancelHostTurn(SID);

    expect(result).toMatchObject({ status: 'noop', sessionId: SID });
    expect(cancelCalls).toBe(0);
  });

  it('reports unconfirmed when the host keeps the turn open after cancel', async () => {
    // 验证什么：cancel 被接受但宿主仍报 running 时，不能承诺已停止；
    // 重试后仍 open → unconfirmed，让调用方去 DSH Web UI 确认。
    server = new FakeDshServer();
    let cancelCalls = 0;
    server.register('session/list', () => ({
      ok: true,
      value: { items: [{ sessionId: SID, running: true, cwd: CWD }] },
    }));
    server.register('session/cancel', () => {
      cancelCalls++;
      return { ok: true, value: {} };
    });
    await server.start();

    const result = await makeRunner().cancelHostTurn(SID);

    expect(result).toMatchObject({ status: 'unconfirmed', sessionId: SID });
    expect(cancelCalls).toBeGreaterThanOrEqual(2);
  });
});
