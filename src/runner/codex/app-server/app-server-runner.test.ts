/**
 * Tests for the Codex App Server translator: real protocol method names and
 * parameter shapes → AgentEvents.
 */

import { describe, it, expect } from 'vitest';
import { CodexAppServerTranslator } from './translator.js';
import type { AgentEvent, ApprovalRequestedEvent, ApprovalView } from '../../types.js';

describe('Codex App Server Runner', () => {
  describe('translator', () => {
    describe('turn/started notification', () => {
      it('returns a TurnStartedEvent', () => {
        const translator = new CodexAppServerTranslator();
        const events = translator.handleNotification('turn/started', {
          threadId: 'th-aaa-111',
          turn: { id: 'tn-111', items: [], status: 'inProgress' },
        });
        expect(events).toHaveLength(1);
        const event = events[0] as { type: string; threadId: string; turnId: string };
        expect(event.type).toBe('turn_started');
        expect(event.threadId).toBe('th-aaa-111');
        expect(event.turnId).toBe('tn-111');
      });
    });

    describe('item/agentMessage/delta notification', () => {
      it('marks protocol final_answer items as final-answer events', () => {
        const translator = new CodexAppServerTranslator();

        translator.handleNotification('turn/started', {
          threadId: 'th-final',
          turn: { id: 'tn-final', items: [], status: 'inProgress' },
        });
        translator.handleNotification('item/started', {
          threadId: 'th-final',
          turnId: 'tn-final',
          item: { type: 'agentMessage', id: 'msg-final', text: '', phase: 'final_answer' },
        });

        const delta = translator.handleNotification('item/agentMessage/delta', {
          threadId: 'th-final',
          turnId: 'tn-final',
          itemId: 'msg-final',
          delta: 'final answer',
        });
        expect(delta[0]).toMatchObject({
          type: 'final_answer',
          itemId: 'msg-final',
          text: 'final answer',
        });

        const completed = translator.handleNotification('item/completed', {
          threadId: 'th-final',
          turnId: 'tn-final',
          item: {
            type: 'agentMessage',
            id: 'msg-final',
            text: 'final answer',
            phase: 'final_answer',
          },
          completedAtMs: 1,
        });
        expect(completed[0]).toMatchObject({
          type: 'final_answer',
          itemId: 'msg-final',
          text: 'final answer',
          complete: true,
        });
      });

      it('accumulates text and returns TurnDiffEvent', () => {
        const translator = new CodexAppServerTranslator();

        translator.handleNotification('turn/started', {
          threadId: 'th-aaa-111',
          turn: { id: 'tn-111', items: [], status: 'inProgress' },
        });

        const events1 = translator.handleNotification('item/agentMessage/delta', {
          threadId: 'th-aaa-111',
          turnId: 'tn-111',
          itemId: 'item-1',
          delta: 'Hello, ',
        });
        expect(events1).toHaveLength(1);
        expect((events1[0] as { text: string }).text).toBe('Hello, ');

        const events2 = translator.handleNotification('item/agentMessage/delta', {
          threadId: 'th-aaa-111',
          turnId: 'tn-111',
          itemId: 'item-1',
          delta: 'world!',
        });
        expect((events2[0] as { text: string }).text).toBe('Hello, world!');
      });
    });

    describe('thread/tokenUsage/updated notification', () => {
      it('tracks usage and synthesizes it in turn/completed', () => {
        const translator = new CodexAppServerTranslator();
        translator.handleNotification('turn/started', {
          threadId: 'th-aaa-111',
          turn: { id: 'tn-111', items: [], status: 'inProgress' },
        });

        translator.handleNotification('thread/tokenUsage/updated', {
          threadId: 'th-aaa-111',
          turnId: 'tn-111',
          tokenUsage: {
            last: {
              inputTokens: 100,
              outputTokens: 50,
              cachedInputTokens: 10,
              totalTokens: 150,
            },
            total: {
              inputTokens: 100,
              outputTokens: 50,
              cachedInputTokens: 10,
              totalTokens: 150,
            },
            modelContextWindow: 200000,
          },
        });

        const events = translator.handleTurnCompleted({
          threadId: 'th-aaa-111',
          turn: { id: 'tn-111', items: [], status: 'completed' },
        });

        const resultEvent = events.find((e) => (e as AgentEvent).type === 'result') as
          AgentEvent | undefined;
        expect(resultEvent).toBeDefined();
        if (resultEvent && resultEvent.type === 'result') {
          // 协议原生 inputTokens=100 含 cached=10（total=input+output=150）；
          // lark-remote 契约要求 input_tokens 是未命中缓存的输入（design §9.21）。
          expect(resultEvent.usage?.input_tokens).toBe(90);
          expect(resultEvent.usage?.cache_read_tokens).toBe(10);
          expect(resultEvent.usage?.output_tokens).toBe(50);
        }
      });

      it('test_anchor_appserver_token_usage_carries_model_context_window', () => {
        // 验证：thread/tokenUsage/updated 的 tokenUsage.modelContextWindow（v2 schema
        // 与 last/total 平级）透传到 result 事件的 usage.context_limit，Run 卡片据此
        // 渲染 "Context - X (Y%)"。缺失/错误会导致 app-server 模式没有百分比分母。
        // 依据：openai/codex app-server v2 协议实测 wire 形如
        // {"tokenUsage":{"last":{...},"modelContextWindow":258400,"total":{...}}}。
        const translator = new CodexAppServerTranslator();
        translator.handleNotification('turn/started', {
          threadId: 'th-aaa-112',
          turn: { id: 'tn-112', items: [], status: 'inProgress' },
        });

        translator.handleNotification('thread/tokenUsage/updated', {
          threadId: 'th-aaa-112',
          turnId: 'tn-112',
          tokenUsage: {
            last: { inputTokens: 100, outputTokens: 50, totalTokens: 150 },
            total: { inputTokens: 100, outputTokens: 50, totalTokens: 150 },
            modelContextWindow: 200000,
          },
        });

        const events = translator.handleTurnCompleted({
          threadId: 'th-aaa-112',
          turn: { id: 'tn-112', items: [], status: 'completed' },
        });
        const resultEvent = events.find((e) => (e as AgentEvent).type === 'result') as
          AgentEvent | undefined;
        expect(resultEvent).toBeDefined();
        if (resultEvent && resultEvent.type === 'result') {
          expect(resultEvent.usage?.context_limit).toBe(200000);
        }
      });

      it('test_anchor_appserver_usage_sums_every_sampling_of_the_turn', () => {
        // 验证行为：一个 turn 内每次采样各发一条 thread/tokenUsage/updated
        // （实测「7 次工具往返 = 7 条」），result usage 必须是该 turn 所有采样的
        // 累加，不是最后一条 —— 只取最后一条会把多步 run 低报（实测 output
        // 3,648 显示成 679、未缓存 input 3,022 显示成 212）。
        const translator = new CodexAppServerTranslator();
        translator.handleNotification('turn/started', {
          threadId: 'th-aaa-113',
          turn: { id: 'tn-113', items: [], status: 'inProgress' },
        });

        for (const last of [
          { inputTokens: 1000, outputTokens: 50, cachedInputTokens: 900, totalTokens: 1050 },
          { inputTokens: 2000, outputTokens: 80, cachedInputTokens: 1900, totalTokens: 2080 },
        ]) {
          translator.handleNotification('thread/tokenUsage/updated', {
            threadId: 'th-aaa-113',
            turnId: 'tn-113',
            tokenUsage: {
              last,
              total: {
                inputTokens: 3000,
                outputTokens: 130,
                cachedInputTokens: 2800,
                totalTokens: 3130,
              },
              modelContextWindow: 200000,
            },
          });
        }

        const events = translator.handleTurnCompleted({
          threadId: 'th-aaa-113',
          turn: { id: 'tn-113', items: [], status: 'completed' },
        });
        const resultEvent = events.find((e) => (e as AgentEvent).type === 'result') as
          AgentEvent | undefined;
        expect(resultEvent).toBeDefined();
        if (resultEvent && resultEvent.type === 'result') {
          // 未缓存 input = (1000-900) + (2000-1900) = 200
          expect(resultEvent.usage?.input_tokens).toBe(200);
          expect(resultEvent.usage?.cache_read_tokens).toBe(2800);
          expect(resultEvent.usage?.output_tokens).toBe(130);
          expect(resultEvent.usage?.total_tokens).toBe(3130);
        }
      });

      it('test_anchor_appserver_skips_repeated_sampling_and_compact_watermark', () => {
        // 回归：同一份用量会被重发（last 与 total 逐字段相同、total 未前进），
        // 压缩后还会发一条分量全 0、只有 total 的窗口水位。两者都不是新的模型
        // 调用，计入会让本 run 大于会话累计。
        const translator = new CodexAppServerTranslator();
        translator.handleNotification('turn/started', {
          threadId: 'th-aaa-115',
          turn: { id: 'tn-115', items: [], status: 'inProgress' },
        });

        const last = {
          inputTokens: 1000,
          outputTokens: 50,
          cachedInputTokens: 900,
          totalTokens: 1050,
        };
        const total = {
          inputTokens: 1000,
          outputTokens: 50,
          cachedInputTokens: 900,
          totalTokens: 1050,
        };
        for (const sample of [
          { last, total },
          { last, total }, // 同一份用量重发
          {
            last: { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, totalTokens: 20588 },
            total,
          }, // 压缩后窗口水位
        ]) {
          translator.handleNotification('thread/tokenUsage/updated', {
            threadId: 'th-aaa-115',
            turnId: 'tn-115',
            tokenUsage: { ...sample, modelContextWindow: 950000 },
          });
        }

        const events = translator.handleTurnCompleted({
          threadId: 'th-aaa-115',
          turn: { id: 'tn-115', items: [], status: 'completed' },
        });
        const resultEvent = events.find((e) => (e as AgentEvent).type === 'result') as
          AgentEvent | undefined;
        expect(resultEvent).toBeDefined();
        if (resultEvent && resultEvent.type === 'result') {
          expect(resultEvent.usage?.input_tokens).toBe(100);
          expect(resultEvent.usage?.cache_read_tokens).toBe(900);
          expect(resultEvent.usage?.output_tokens).toBe(50);
          expect(resultEvent.usage?.total_tokens).toBe(1050);
          expect(resultEvent.usage?.context_limit).toBe(950000);
        }
      });

      it('test_anchor_appserver_ignores_context_window_sentinel_total', () => {
        // total = {分量全 0, total=950000} 是窗口打满哨兵，不是累计值；它既不能
        // 破坏后续累加，也不能被当成下一次重复判定的基准。
        const translator = new CodexAppServerTranslator();
        translator.handleNotification('turn/started', {
          threadId: 'th-aaa-116',
          turn: { id: 'tn-116', items: [], status: 'inProgress' },
        });

        translator.handleNotification('thread/tokenUsage/updated', {
          threadId: 'th-aaa-116',
          turnId: 'tn-116',
          tokenUsage: {
            last: {
              inputTokens: 1000,
              outputTokens: 50,
              cachedInputTokens: 900,
              totalTokens: 1050,
            },
            total: {
              inputTokens: 1000,
              outputTokens: 50,
              cachedInputTokens: 900,
              totalTokens: 1050,
            },
            modelContextWindow: 950000,
          },
        });
        translator.handleNotification('thread/tokenUsage/updated', {
          threadId: 'th-aaa-116',
          turnId: 'tn-116',
          tokenUsage: {
            last: { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, totalTokens: 0 },
            total: { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, totalTokens: 950000 },
            modelContextWindow: 950000,
          },
        });
        translator.handleNotification('thread/tokenUsage/updated', {
          threadId: 'th-aaa-116',
          turnId: 'tn-116',
          tokenUsage: {
            last: {
              inputTokens: 2000,
              outputTokens: 80,
              cachedInputTokens: 1900,
              totalTokens: 2080,
            },
            total: {
              inputTokens: 3000,
              outputTokens: 130,
              cachedInputTokens: 2800,
              totalTokens: 3130,
            },
            modelContextWindow: 950000,
          },
        });

        const events = translator.handleTurnCompleted({
          threadId: 'th-aaa-116',
          turn: { id: 'tn-116', items: [], status: 'completed' },
        });
        const resultEvent = events.find((e) => (e as AgentEvent).type === 'result') as
          AgentEvent | undefined;
        expect(resultEvent).toBeDefined();
        if (resultEvent && resultEvent.type === 'result') {
          expect(resultEvent.usage?.input_tokens).toBe(200);
          expect(resultEvent.usage?.cache_read_tokens).toBe(2800);
          expect(resultEvent.usage?.output_tokens).toBe(130);
          expect(resultEvent.usage?.total_tokens).toBe(3130);
        }
      });

      it('test_anchor_appserver_ignores_token_usage_from_another_turn', () => {
        // 验证行为：resume 后服务端可能重放上一 turn 的用量（turnId 不同），
        // 计入会把上一 turn 的消耗算进本 run。本轮 turnId 之外的用量必须丢弃。
        const translator = new CodexAppServerTranslator();
        translator.handleNotification('turn/started', {
          threadId: 'th-aaa-114',
          turn: { id: 'tn-114', items: [], status: 'inProgress' },
        });
        translator.handleNotification('thread/tokenUsage/updated', {
          threadId: 'th-aaa-114',
          turnId: 'tn-113', // 上一 turn 的重放
          tokenUsage: {
            last: {
              inputTokens: 900000,
              outputTokens: 900,
              cachedInputTokens: 899000,
              totalTokens: 900900,
            },
            total: {
              inputTokens: 900000,
              outputTokens: 900,
              cachedInputTokens: 899000,
              totalTokens: 900900,
            },
          },
        });
        translator.handleNotification('thread/tokenUsage/updated', {
          threadId: 'th-aaa-114',
          turnId: 'tn-114',
          tokenUsage: {
            last: { inputTokens: 100, outputTokens: 5, cachedInputTokens: 40, totalTokens: 105 },
            total: { inputTokens: 100, outputTokens: 5, cachedInputTokens: 40, totalTokens: 105 },
            modelContextWindow: 200000,
          },
        });

        const events = translator.handleTurnCompleted({
          threadId: 'th-aaa-114',
          turn: { id: 'tn-114', items: [], status: 'completed' },
        });
        const resultEvent = events.find((e) => (e as AgentEvent).type === 'result') as
          AgentEvent | undefined;
        expect(resultEvent).toBeDefined();
        if (resultEvent && resultEvent.type === 'result') {
          expect(resultEvent.usage?.input_tokens).toBe(60);
          expect(resultEvent.usage?.output_tokens).toBe(5);
        }
      });
    });

    describe('error notification', () => {
      it('returns an error result event', () => {
        const translator = new CodexAppServerTranslator();
        const events = translator.handleNotification('error', {
          threadId: 'th-aaa-555',
          turnId: 'tn-555',
          error: { message: 'Something went wrong' },
          willRetry: false,
        });
        expect(events).toHaveLength(1);
        const event = events[0] as AgentEvent;
        expect(event.type).toBe('result');
        if (event.type === 'result') {
          expect(event.subtype).toBe('error');
          expect(event.errorMessage).toBe('Something went wrong');
        }
      });

      it('does not emit a terminal result when willRetry is true', () => {
        const translator = new CodexAppServerTranslator();
        const events = translator.handleNotification('error', {
          threadId: 'th-aaa-555',
          turnId: 'tn-555',
          error: { message: 'transient' },
          willRetry: true,
        });
        // 服务端会重试该 turn：不能提前结束 run（否则桥与 server 状态脱节）。
        expect(events).toHaveLength(0);
      });

      it('test_anchor_appserver_maps_context_window_error_to_actionable_message', () => {
        // 回归：窗口打满时 codex 返回 context_window_exceeded，此后每次重试都
        // 立即失败。错误文案必须告诉用户先压缩会话或新建会话，不能只透传英文原文。
        const translator = new CodexAppServerTranslator();
        const events = translator.handleNotification('error', {
          threadId: 'th-aaa-555',
          turnId: 'tn-555',
          error: {
            message: "Codex ran out of room in the model's context window.",
            codexErrorInfo: { type: 'contextWindowExceeded' },
          },
          willRetry: false,
        });
        const event = events[0] as AgentEvent;
        expect(event.type).toBe('result');
        if (event.type === 'result') {
          expect(event.subtype).toBe('error');
          expect(event.errorMessage).toContain('上下文窗口已满');
          expect(event.errorMessage).toContain('请先压缩该会话或新建会话后重试');
          expect(event.errorMessage).not.toContain('Compact 按钮');
        }
      });
    });

    describe('reasoning text delta', () => {
      it('accumulates contentIndex paragraphs into a reasoning snapshot', () => {
        const translator = new CodexAppServerTranslator();
        const first = translator.handleNotification('item/reasoning/textDelta', {
          threadId: 'th-aaa-111',
          turnId: 'tn-111',
          itemId: 'item-r1',
          contentIndex: 0,
          delta: 'think one',
        });
        expect(first).toHaveLength(1);
        expect((first[0] as { reasoning?: string }).reasoning).toBe('think one');

        const second = translator.handleNotification('item/reasoning/textDelta', {
          threadId: 'th-aaa-111',
          turnId: 'tn-111',
          itemId: 'item-r1',
          contentIndex: 1,
          delta: 'think two',
        });
        expect((second[0] as { reasoning?: string }).reasoning).toBe('think one\nthink two');

        // item/completed 的 reasoning item 是权威内容（含 summary）。
        const completed = translator.handleNotification('item/completed', {
          threadId: 'th-aaa-111',
          turnId: 'tn-111',
          item: { type: 'reasoning', id: 'item-r1', content: ['final content'], summary: ['sum'] },
          completedAtMs: 2,
        });
        expect((completed[0] as { reasoning?: string }).reasoning).toBe('final content\nsum');
      });
    });

    describe('plan text delta', () => {
      it('accumulates plain-text plan deltas (real protocol delta is a string)', () => {
        const translator = new CodexAppServerTranslator();
        const first = translator.handleNotification('item/plan/delta', {
          threadId: 'th-aaa-111',
          turnId: 'tn-111',
          itemId: 'item-p1',
          delta: 'Step 1',
        });
        expect((first[0] as { plan?: string }).plan).toBe('Step 1');

        const second = translator.handleNotification('item/plan/delta', {
          threadId: 'th-aaa-111',
          turnId: 'tn-111',
          itemId: 'item-p1',
          delta: '\nStep 2',
        });
        expect((second[0] as { plan?: string }).plan).toBe('Step 1\nStep 2');
      });
    });

    describe('item-scoped streams', () => {
      it('isolates interleaved reasoning items per itemId', () => {
        const translator = new CodexAppServerTranslator();
        const r1 = translator.handleNotification('item/reasoning/textDelta', {
          threadId: 'th-aaa-111',
          turnId: 'tn-111',
          itemId: 'item-r1',
          contentIndex: 0,
          delta: 'first thought',
        });
        const r2 = translator.handleNotification('item/reasoning/textDelta', {
          threadId: 'th-aaa-111',
          turnId: 'tn-111',
          itemId: 'item-r2',
          contentIndex: 0,
          delta: 'second thought',
        });
        expect((r1[0] as { reasoning?: string }).reasoning).toBe('first thought');
        expect((r2[0] as { reasoning?: string }).reasoning).toBe('second thought');
        expect((r1[0] as { itemId?: string }).itemId).toBe('item-r1');
        expect((r2[0] as { itemId?: string }).itemId).toBe('item-r2');

        // item-r1 继续累积不影响 item-r2
        const r1b = translator.handleNotification('item/reasoning/textDelta', {
          threadId: 'th-aaa-111',
          turnId: 'tn-111',
          itemId: 'item-r1',
          contentIndex: 1,
          delta: ' more',
        });
        expect((r1b[0] as { reasoning?: string }).reasoning).toBe('first thought\n more');
        const r2b = translator.handleNotification('item/reasoning/textDelta', {
          threadId: 'th-aaa-111',
          turnId: 'tn-111',
          itemId: 'item-r2',
          contentIndex: 1,
          delta: '!',
        });
        expect((r2b[0] as { reasoning?: string }).reasoning).toBe('second thought\n!');
      });

      it('separates agentMessage items and emits receive timestamps on every turn_diff', () => {
        const translator = new CodexAppServerTranslator();
        const e1 = translator.handleNotification('item/agentMessage/delta', {
          threadId: 'th-aaa-111',
          turnId: 'tn-111',
          itemId: 'item-1',
          delta: 'Hello, ',
        });
        const e2 = translator.handleNotification('item/agentMessage/delta', {
          threadId: 'th-aaa-111',
          turnId: 'tn-111',
          itemId: 'item-2',
          delta: 'Done',
        });
        expect((e1[0] as { text?: string }).text).toBe('Hello, ');
        expect((e2[0] as { text?: string }).text).toBe('Done');
        expect((e1[0] as { itemId?: string }).itemId).toBe('item-1');
        expect((e2[0] as { itemId?: string }).itemId).toBe('item-2');
        expect((e1[0] as { timestamp?: string }).timestamp).toBeTruthy();
        expect((e2[0] as { timestamp?: string }).timestamp).toBeTruthy();
      });

      it('anchors command tool at item/started and completes with authoritative output', () => {
        const translator = new CodexAppServerTranslator();
        const started = translator.handleNotification('item/started', {
          threadId: 'th-aaa-111',
          turnId: 'tn-111',
          item: {
            type: 'commandExecution',
            id: 'item-c1',
            command: 'ls',
            cwd: '/home/user/project',
          },
          startedAtMs: 1,
        });
        expect((started[0] as { toolOutput?: string }).toolOutput).toBe('');
        expect((started[0] as { itemId?: string }).itemId).toBe('item-c1');

        const out = translator.handleNotification('item/commandExecution/outputDelta', {
          threadId: 'th-aaa-111',
          turnId: 'tn-111',
          itemId: 'item-c1',
          delta: 'a.ts',
        });
        expect((out[0] as { toolOutput?: string }).toolOutput).toBe('a.ts');

        const done = translator.handleNotification('item/completed', {
          threadId: 'th-aaa-111',
          turnId: 'tn-111',
          item: {
            type: 'commandExecution',
            id: 'item-c1',
            command: 'ls',
            aggregatedOutput: 'a.ts b.ts',
            status: 'success',
          },
          completedAtMs: 2,
        });
        expect((done[0] as { toolOutput?: string }).toolOutput).toBe('a.ts b.ts');
        expect((done[0] as { complete?: boolean }).complete).toBe(true);
        expect((done[0] as { itemId?: string }).itemId).toBe('item-c1');
      });

      it('maps failed command status to tool error on completion', () => {
        const translator = new CodexAppServerTranslator();
        translator.handleNotification('item/started', {
          threadId: 'th-aaa-111',
          turnId: 'tn-111',
          item: {
            type: 'commandExecution',
            id: 'item-c1',
            command: 'false',
            cwd: '/home/user/project',
          },
          startedAtMs: 1,
        });
        const done = translator.handleNotification('item/completed', {
          threadId: 'th-aaa-111',
          turnId: 'tn-111',
          item: {
            type: 'commandExecution',
            id: 'item-c1',
            command: 'false',
            aggregatedOutput: 'exit 1',
            status: 'failed',
          },
          completedAtMs: 2,
        });
        expect((done[0] as { toolStatus?: string }).toolStatus).toBe('error');
      });

      it('skips empty completion for a command that never started (approval-declined edge)', () => {
        const translator = new CodexAppServerTranslator();
        const done = translator.handleNotification('item/completed', {
          threadId: 'th-aaa-111',
          turnId: 'tn-111',
          item: {
            type: 'commandExecution',
            id: 'item-c1',
            command: 'rm -rf /tmp/test',
            aggregatedOutput: null,
            status: 'cancelled',
          },
          completedAtMs: 2,
        });
        // 从未 item/started 且无任何输出 → 不凭空产生工具块
        expect(done).toHaveLength(0);
      });

      it('completes a streamed agentMessage even when the final text is empty', () => {
        const translator = new CodexAppServerTranslator();
        translator.handleNotification('item/agentMessage/delta', {
          threadId: 'th-aaa-111',
          turnId: 'tn-111',
          itemId: 'item-1',
          delta: 'streamed but final empty',
        });
        const done = translator.handleNotification('item/completed', {
          threadId: 'th-aaa-111',
          turnId: 'tn-111',
          item: { type: 'agentMessage', id: 'item-1', text: '', phase: 'final_answer' },
          completedAtMs: 2,
        });
        expect(done).toHaveLength(1);
        expect((done[0] as { text?: string }).text).toBe('streamed but final empty');
        expect((done[0] as { complete?: boolean }).complete).toBe(true);
      });

      it('emits authoritative agentMessage snapshot at item/completed', () => {
        const translator = new CodexAppServerTranslator();
        const events = translator.handleNotification('item/completed', {
          threadId: 'th-aaa-111',
          turnId: 'tn-111',
          item: { type: 'agentMessage', id: 'item-1', text: 'final answer', phase: 'final_answer' },
          completedAtMs: 4,
        });
        expect(events).toHaveLength(1);
        expect((events[0] as { text?: string }).text).toBe('final answer');
        expect((events[0] as { itemId?: string }).itemId).toBe('item-1');
        expect((events[0] as { complete?: boolean }).complete).toBe(true);
        expect((events[0] as { timestamp?: string }).timestamp).toBeTruthy();
      });
    });

    // =========================================================================
    // 信息保真 工具身份（toolName/toolInput/toolHint）+ warning/rerouted
    // + turn/plan/updated
    // =========================================================================
    describe('tool identity and runtime notices (信息保真)', () => {
      it('commandExecution item/started carries tool identity on the emitted turn_diff', () => {
        const translator = new CodexAppServerTranslator();
        const started = translator.handleNotification('item/started', {
          threadId: 'th-aaa-111',
          turnId: 'tn-111',
          item: {
            type: 'commandExecution',
            id: 'item-c1',
            command: 'bun run typecheck',
            cwd: '/home/user/project',
          },
          startedAtMs: 1,
        });
        const diff = started[0] as {
          toolName?: string;
          toolInput?: Record<string, unknown>;
          toolHint?: string;
        };
        expect(diff.toolName).toBe('Bash');
        expect(diff.toolInput).toEqual({
          command: 'bun run typecheck',
          cwd: '/home/user/project',
        });
        expect(diff.toolHint).toBe('shell');
      });

      it('commandExecution outputDelta and completed turn_diffs keep the same identity', () => {
        const translator = new CodexAppServerTranslator();
        translator.handleNotification('item/started', {
          threadId: 'th-aaa-111',
          turnId: 'tn-111',
          item: { type: 'commandExecution', id: 'item-c1', command: 'ls' },
          startedAtMs: 1,
        });
        const out = translator.handleNotification('item/commandExecution/outputDelta', {
          threadId: 'th-aaa-111',
          turnId: 'tn-111',
          itemId: 'item-c1',
          delta: 'a.ts',
        });
        const outDiff = out[0] as { toolName?: string; toolHint?: string };
        expect(outDiff.toolName).toBe('Bash');
        expect(outDiff.toolHint).toBe('shell');

        const done = translator.handleNotification('item/completed', {
          threadId: 'th-aaa-111',
          turnId: 'tn-111',
          item: {
            type: 'commandExecution',
            id: 'item-c1',
            command: 'ls',
            aggregatedOutput: 'a.ts',
            status: 'success',
          },
          completedAtMs: 2,
        });
        const doneDiff = done[0] as { toolName?: string; toolHint?: string };
        expect(doneDiff.toolName).toBe('Bash');
        expect(doneDiff.toolHint).toBe('shell');
      });

      it('webSearch item/started emits a turn_diff with WebSearch identity', () => {
        const translator = new CodexAppServerTranslator();
        const started = translator.handleNotification('item/started', {
          threadId: 'th-aaa-111',
          turnId: 'tn-111',
          item: { type: 'webSearch', id: 'item-w1', query: 'placeholder' },
          startedAtMs: 1,
        });
        expect(started).toHaveLength(1);
        const diff = started[0] as {
          toolName?: string;
          toolInput?: Record<string, unknown>;
          toolHint?: string;
          toolOutput?: string;
          itemId?: string;
        };
        expect(diff.itemId).toBe('item-w1');
        expect(diff.toolName).toBe('WebSearch');
        expect(diff.toolInput).toEqual({ query: 'placeholder' });
        expect(diff.toolHint).toBe('web');
      });

      it('mcpToolCall item/started emits mcp__server__tool identity', () => {
        const translator = new CodexAppServerTranslator();
        const started = translator.handleNotification('item/started', {
          threadId: 'th-aaa-111',
          turnId: 'tn-111',
          item: {
            type: 'mcpToolCall',
            id: 'item-m1',
            server: 'test-server',
            tool: 'query',
            arguments: { sql: 'placeholder' },
          },
          startedAtMs: 1,
        });
        const diff = started[0] as {
          toolName?: string;
          toolInput?: Record<string, unknown>;
          toolHint?: string;
        };
        expect(diff.toolName).toBe('mcp__test-server__query');
        expect(diff.toolInput).toEqual({ sql: 'placeholder' });
        expect(diff.toolHint).toBe('search');
      });

      it('dynamicToolCall item/started emits the tool name as identity', () => {
        const translator = new CodexAppServerTranslator();
        const started = translator.handleNotification('item/started', {
          threadId: 'th-aaa-111',
          turnId: 'tn-111',
          item: {
            type: 'dynamicToolCall',
            id: 'item-d1',
            tool: 'run_query',
            arguments: { q: 'placeholder' },
          },
          startedAtMs: 1,
        });
        const diff = started[0] as {
          toolName?: string;
          toolInput?: Record<string, unknown>;
        };
        expect(diff.toolName).toBe('run_query');
        expect(diff.toolInput).toEqual({ q: 'placeholder' });
      });

      it('webSearch/mcp/dynamic item/completed finalizes the tool block with identity', () => {
        // 信息保真 验收修复：无专属 completed 分支的工具 item 也必须收尾，
        // 否则 run-state 侧工具块永挂 running、toolItemMeta 泄漏。
        const translator = new CodexAppServerTranslator();
        translator.handleNotification('item/started', {
          threadId: 'th-aaa-111',
          turnId: 'tn-111',
          item: { type: 'webSearch', id: 'item-w2', query: 'placeholder' },
          startedAtMs: 1,
        });
        const completed = translator.handleNotification('item/completed', {
          threadId: 'th-aaa-111',
          turnId: 'tn-111',
          item: { type: 'webSearch', id: 'item-w2', query: 'placeholder' },
        });
        expect(completed).toHaveLength(1);
        const diff = completed[0] as {
          complete?: boolean;
          toolName?: string;
          toolInput?: Record<string, unknown>;
          itemId?: string;
        };
        expect(diff.itemId).toBe('item-w2');
        expect(diff.complete).toBe(true);
        expect(diff.toolName).toBe('WebSearch');
        expect(diff.toolInput).toEqual({ query: 'placeholder' });
        // meta 已释放：重复 completed 不再产事件
        const again = translator.handleNotification('item/completed', {
          threadId: 'th-aaa-111',
          turnId: 'tn-111',
          item: { type: 'webSearch', id: 'item-w2', query: 'placeholder' },
        });
        expect(again).toHaveLength(0);
      });

      it('warning notification produces a notice event', () => {
        const translator = new CodexAppServerTranslator();
        const events = translator.handleNotification('warning', {
          message: 'placeholder',
          threadId: null,
        });
        expect(events).toHaveLength(1);
        const notice = events[0] as {
          type: string;
          level: string;
          code?: string;
          text: string;
        };
        expect(notice.type).toBe('notice');
        expect(notice.level).toBe('warn');
        expect(notice.code).toBeUndefined();
        expect(notice.text).toBe('placeholder');
      });

      it('model/rerouted notification produces a notice with model and reason', () => {
        const translator = new CodexAppServerTranslator();
        const events = translator.handleNotification('model/rerouted', {
          threadId: 'th-aaa-111',
          turnId: 'tn-111',
          fromModel: 'test-model-1',
          toModel: 'test-model-2',
          reason: 'highRiskCyberActivity',
        });
        expect(events).toHaveLength(1);
        const notice = events[0] as { type: string; level: string; code?: string; text: string };
        expect(notice.type).toBe('notice');
        expect(notice.level).toBe('warn');
        expect(notice.code).toBe('model/rerouted');
        expect(notice.text).toContain('test-model-1');
        expect(notice.text).toContain('test-model-2');
        expect(notice.text).toContain('highRiskCyberActivity');
      });

      it('turn/plan/updated notification produces a plan event with status icons', () => {
        const translator = new CodexAppServerTranslator();
        const events = translator.handleNotification('turn/plan/updated', {
          threadId: 'th-aaa-111',
          turnId: 'tn-111',
          explanation: null,
          plan: [
            { step: 'step one', status: 'completed' },
            { step: 'step two', status: 'inProgress' },
          ],
        });
        expect(events).toHaveLength(1);
        const plan = events[0] as { type: string; plan: string };
        expect(plan.type).toBe('plan');
        expect(plan.plan).toContain('✅ step one');
        expect(plan.plan).toContain('🔄 step two');
      });
    });

    describe('turn/completed notification', () => {
      it('synthesizes result event with proper status', () => {
        const translator = new CodexAppServerTranslator();
        translator.handleNotification('turn/started', {
          threadId: 'th-aaa-111',
          turn: { id: 'tn-111', items: [], status: 'inProgress' },
        });

        const events = translator.handleTurnCompleted({
          threadId: 'th-aaa-111',
          turn: { id: 'tn-111', items: [], status: 'completed' },
        });

        const resultEvent = events.find((e) => (e as AgentEvent).type === 'result') as
          AgentEvent | undefined;
        expect(resultEvent).toBeDefined();
        if (resultEvent && resultEvent.type === 'result') {
          expect(resultEvent.subtype).toBe('success');
        }
      });

      it('falls back to agentMessage items when no deltas were seen', () => {
        const translator = new CodexAppServerTranslator();
        const events = translator.handleTurnCompleted({
          threadId: 'th-aaa-111',
          turn: {
            id: 'tn-111',
            status: 'completed',
            items: [
              { type: 'agentMessage', id: 'item-1', text: 'final answer', phase: 'final_answer' },
            ],
          },
        });
        const answer = events.find((e) => e.type === 'final_answer') as
          { text?: string } | undefined;
        expect(answer).toBeDefined();
        expect(answer?.text).toBe('final answer');
      });

      it('returns error subtype for failed status', () => {
        const translator = new CodexAppServerTranslator();
        translator.handleNotification('turn/started', {
          threadId: 'th-aaa-111',
          turn: { id: 'tn-111', items: [], status: 'inProgress' },
        });

        const events = translator.handleTurnCompleted({
          threadId: 'th-aaa-111',
          turn: {
            id: 'tn-111',
            items: [],
            status: 'failed',
            error: { message: 'Failed' },
          },
        });

        const resultEvent = events.find((e) => (e as AgentEvent).type === 'result') as
          AgentEvent | undefined;
        expect(resultEvent).toBeDefined();
        if (resultEvent && resultEvent.type === 'result') {
          expect(resultEvent.subtype).toBe('error');
          expect(resultEvent.errorMessage).toBe('Failed');
        }
      });

      it('test_anchor_appserver_turn_completed_context_window_exceeded_is_actionable', () => {
        // 回归：app-server 的 TurnError.codexErrorInfo 在 v2 是 internally
        // tagged enum（{type:'contextWindowExceeded'}），旧数据可能是裸字符串。
        // 两种形态都必须映射成可操作提示，subtype 仍是 error（卡片保留
        // Compact 按钮，压缩后会话可继续）。
        for (const codexErrorInfo of ['contextWindowExceeded', { type: 'contextWindowExceeded' }]) {
          const translator = new CodexAppServerTranslator();
          translator.handleNotification('turn/started', {
            threadId: 'th-aaa-117',
            turn: { id: 'tn-117', items: [], status: 'inProgress' },
          });
          const events = translator.handleTurnCompleted({
            threadId: 'th-aaa-117',
            turn: {
              id: 'tn-117',
              items: [],
              status: 'failed',
              error: {
                message: "Codex ran out of room in the model's context window.",
                codexErrorInfo,
              },
            },
          });
          const resultEvent = events.find((e) => (e as AgentEvent).type === 'result') as
            AgentEvent | undefined;
          expect(resultEvent).toBeDefined();
          if (resultEvent && resultEvent.type === 'result') {
            expect(resultEvent.subtype).toBe('error');
            expect(resultEvent.errorMessage).toContain('上下文窗口已满');
            expect(resultEvent.errorMessage).toContain('请先压缩该会话或新建会话后重试');
            expect(resultEvent.errorMessage).not.toContain('Compact 按钮');
          }
        }
      });

      it('returns interrupted subtype (not error) for interrupted status', () => {
        const translator = new CodexAppServerTranslator();
        translator.handleNotification('turn/started', {
          threadId: 'th-aaa-111',
          turn: { id: 'tn-111', items: [], status: 'inProgress' },
        });

        const events = translator.handleTurnCompleted({
          threadId: 'th-aaa-111',
          turn: { id: 'tn-111', items: [], status: 'interrupted' },
        });

        const resultEvent = events.find((e) => (e as AgentEvent).type === 'result') as
          AgentEvent | undefined;
        expect(resultEvent).toBeDefined();
        if (resultEvent && resultEvent.type === 'result') {
          expect(resultEvent.subtype).toBe('interrupted');
          // interrupted 不是 Agent 失败：不应带归因于 Agent 的错误文案。
          expect(resultEvent.errorMessage).toBeUndefined();
        }
      });
    });

    describe('command approval server request', () => {
      it('returns an ApprovalRequestedEvent with the JSON-RPC id', () => {
        const translator = new CodexAppServerTranslator();
        const events = translator.handleServerRequest(42, 'item/commandExecution/requestApproval', {
          threadId: 'th-aaa-222',
          turnId: 'tn-222',
          itemId: 'item-2',
          startedAtMs: 1,
          command: 'rm -rf /tmp/test',
          cwd: '/home/user/project',
          reason: 'Delete temporary test directory',
        });
        expect(events).toHaveLength(1);
        const event = events[0] as {
          type: string;
          kind: string;
          requestId: number;
          view: ApprovalView;
        };
        expect(event.type).toBe('approval_requested');
        expect(event.kind).toBe('command');
        expect(event.requestId).toBe(42);
        expect(event.view.command).toBe('rm -rf /tmp/test');
        expect(event.view.commandCwd).toBe('/home/user/project');
      });
    });

    describe('permissions approval server request', () => {
      it('builds permission items from the requested profile', () => {
        const translator = new CodexAppServerTranslator();
        const events = translator.handleServerRequest(7, 'item/permissions/requestApproval', {
          threadId: 'th-aaa-333',
          turnId: 'tn-333',
          itemId: 'item-3',
          startedAtMs: 1,
          cwd: '/home/user/project',
          permissions: {
            fileSystem: {
              // 真实协议：read/write 是 legacy 字符串数组；entries 是结构化形式。
              read: ['/etc/hosts'],
              write: ['/home/user/project/a.txt'],
            },
            network: { enabled: true },
          },
        });
        expect(events).toHaveLength(1);
        const event = events[0] as { type: string; kind: string; view: ApprovalView };
        expect(event.type).toBe('approval_requested');
        expect(event.kind).toBe('permissions');
        expect(event.view.permissions?.items.map((i) => i.id)).toEqual([
          'fs-read:/etc/hosts',
          'fs-write:/home/user/project/a.txt',
          'net:all',
        ]);
      });
    });

    describe('file approval carries real file changes from item/started', () => {
      it('test_anchor_file_approval_carries_item_changes', () => {
        // 验证行为：translator 消费 item/started 的 fileChange item（真实协议中
        // 变更信息唯一来源），并按 itemId 关联到 fileChange 审批视图。
        // 缺失后果：真实协议下 grantRoot/reason 均为 null，卡片只剩「📄 文件变更审批」
        // 标题，用户看不到文件路径与 diff。
        // 依据：真实 codex app-server 抓包（item/started 先于
        // item/fileChange/requestApproval 到达，item.id === 审批 itemId）。
        const translator = new CodexAppServerTranslator();

        translator.handleNotification('item/started', {
          threadId: 'th-aaa-333',
          turnId: 'tn-333',
          item: {
            type: 'fileChange',
            id: 'call_00_item333',
            changes: [
              {
                path: '/home/user/project/a.txt',
                kind: { type: 'update', move_path: null },
                diff: '@@ -1 +1,2 @@\n hello\n+hello\n',
              },
            ],
            status: 'inProgress',
          },
          startedAtMs: 1,
        });

        const events = translator.handleServerRequest(42, 'item/fileChange/requestApproval', {
          threadId: 'th-aaa-333',
          turnId: 'tn-333',
          itemId: 'call_00_item333',
          startedAtMs: 1,
          reason: null,
          grantRoot: null,
        });

        expect(events).toHaveLength(1);
        const event = events[0] as {
          type: string;
          kind: string;
          requestId: number;
          view: ApprovalView;
        };
        expect(event.type).toBe('approval_requested');
        expect(event.kind).toBe('file');
        expect(event.requestId).toBe(42);
        expect(event.view.fileChanges).toEqual([
          {
            path: '/home/user/project/a.txt',
            kind: 'update',
            diff: '@@ -1 +1,2 @@\n hello\n+hello\n',
          },
        ]);
      });
    });

    describe('command approval decision space comes from the protocol', () => {
      it('test_anchor_command_approval_uses_real_available_decisions', () => {
        // 验证行为：命令审批的 availableDecisions 必须来自真实协议（字符串 +
        // 对象决策，如 acceptWithExecpolicyAmendment），对象决策的 payload
        // 存进 decisionPayloads 供响应构建使用。
        // 缺失后果：硬编码 ['accept','decline','cancel'] 与真实协议不符——
        // 服务端只列 accept/acceptWithExecpolicyAmendment/cancel 时，真实
        // 决策空间被遮蔽，且校验/响应无法覆盖 acceptWithExecpolicyAmendment。
        // 依据：codex app-server 抓包（rm 审批的 availableDecisions 为
        // ["accept", {"acceptWithExecpolicyAmendment": {...}}, "cancel"]）。
        const translator = new CodexAppServerTranslator();
        const events = translator.handleServerRequest(42, 'item/commandExecution/requestApproval', {
          threadId: 'th-aaa-222',
          turnId: 'tn-222',
          itemId: 'item-2',
          startedAtMs: 1,
          command: 'rm -rf /tmp/test',
          cwd: '/home/user/project',
          availableDecisions: [
            'accept',
            { acceptWithExecpolicyAmendment: { execpolicy_amendment: ['rm', '/tmp/test'] } },
            'cancel',
          ],
        });

        expect(events).toHaveLength(1);
        const view = (events[0] as { view: ApprovalView }).view;
        expect(view.availableDecisions).toEqual([
          'accept',
          'acceptWithExecpolicyAmendment',
          'cancel',
        ]);
        expect(view.decisionPayloads?.['acceptWithExecpolicyAmendment']).toEqual({
          execpolicy_amendment: ['rm', '/tmp/test'],
        });
      });
    });

    describe('file approval out-of-order flow (approval before item/started)', () => {
      it('test_anchor_file_approval_updates_view_when_item_arrives_late', () => {
        // 验证行为：审批先于 item/started 到达时，立即出审批事件（回退空），
        // item 后到时必须补发 approval_view_updated（同 requestId）让卡片补全
        // 真实文件变更。
        // 缺失后果：grantRoot 为 null 时卡片永远空白，用户看不到文件和变更
        // （前述场景的乱序变体）。
        // 依据：真实协议 item/started 与审批都带 itemId，顺序不保证。
        const translator = new CodexAppServerTranslator();

        const first = translator.handleServerRequest(42, 'item/fileChange/requestApproval', {
          threadId: 'th-aaa-333',
          turnId: 'tn-333',
          itemId: 'call_00_late',
          startedAtMs: 1,
          reason: null,
          grantRoot: null,
        });
        expect(first).toHaveLength(1);
        expect((first[0] as { view: ApprovalView }).view.fileChanges).toBeUndefined();

        const updates = translator.handleNotification('item/started', {
          threadId: 'th-aaa-333',
          turnId: 'tn-333',
          item: {
            type: 'fileChange',
            id: 'call_00_late',
            changes: [
              {
                path: '/home/user/project/a.txt',
                kind: { type: 'update', move_path: null },
                diff: '@@ -1 +1,2 @@\n hello\n+hello\n',
              },
            ],
            status: 'inProgress',
          },
          startedAtMs: 2,
        });
        const upd = updates.find((e) => e.type === 'approval_view_updated') as
          { requestId: number; view: ApprovalView } | undefined;
        expect(upd).toBeDefined();
        expect(upd?.requestId).toBe(42);
        expect(upd?.view.fileChanges).toEqual([
          {
            path: '/home/user/project/a.txt',
            kind: 'update',
            diff: '@@ -1 +1,2 @@\n hello\n+hello\n',
          },
        ]);
      });
    });

    describe('request_user_input server request', () => {
      it('test_anchor_request_user_input_surfaces_question_approval', () => {
        const translator = new CodexAppServerTranslator();
        const events = translator.handleServerRequest(9, 'item/tool/requestUserInput', {
          threadId: 'th-aaa-222',
          turnId: 'tn-222',
          itemId: 'item-9',
          questions: [
            {
              id: 'db',
              header: 'Setup',
              question: 'Which database?',
              isOther: false,
              isSecret: false,
              options: [
                { label: 'PostgreSQL', description: 'Robust' },
                { label: 'SQLite', description: 'Lightweight' },
              ],
            },
            {
              id: 'stack',
              header: 'Stack',
              question: 'Pick frameworks',
              isOther: true,
              isSecret: false,
              options: [{ label: 'React' }, { label: 'Vue' }],
            },
          ],
          isBlocking: true,
          autoResolutionMs: 120000,
        });

        expect(events).toHaveLength(1);
        const event = events[0] as unknown as ApprovalRequestedEvent;
        expect(event.type).toBe('approval_requested');
        expect(event.kind).toBe('question');
        expect(event.requestId).toBe(9);
        expect(event.threadId).toBe('th-aaa-222');
        // autoResolutionMs 必须透传为 per-request 超时（coordinator 优先使用）
        expect(event.timeoutMs).toBe(120000);
        expect(event.view.availableDecisions).toEqual([]);
        expect(event.view.questions).toEqual([
          {
            id: 'db',
            header: 'Setup',
            question: 'Which database?',
            isOther: false,
            // Codex user_note：选项题渲染「补充说明（可选）」输入
            allowNote: true,
            options: [
              { label: 'PostgreSQL', description: 'Robust' },
              { label: 'SQLite', description: 'Lightweight' },
            ],
          },
          {
            id: 'stack',
            header: 'Stack',
            question: 'Pick frameworks',
            isOther: true,
            allowNote: true,
            options: [{ label: 'React' }, { label: 'Vue' }],
          },
        ]);
      });

      it('test_anchor_request_user_input_null_options_is_free_text_question', () => {
        const translator = new CodexAppServerTranslator();
        const events = translator.handleServerRequest(10, 'item/tool/requestUserInput', {
          threadId: 'th-aaa-222',
          turnId: 'tn-222',
          itemId: 'item-10',
          questions: [
            {
              id: 'msg',
              header: '',
              question: 'Commit message',
              isOther: false,
              isSecret: false,
              options: null,
            },
          ],
          isBlocking: false,
          autoResolutionMs: null,
        });

        expect(events).toHaveLength(1);
        const event = events[0] as unknown as ApprovalRequestedEvent;
        expect(event.view.questions?.[0]?.options).toEqual([]);
        expect(event.timeoutMs).toBeUndefined();
      });
    });
  });

  // =========================================================================
  // characterization：拆分目标函数的边界口径
  // =========================================================================
  describe('buildPermissionItems 边界', () => {
    it('结构化 entries 优先，legacy read/write 按 id 去重，未知 access 忽略', () => {
      const translator = new CodexAppServerTranslator();
      const events = translator.handleServerRequest(1, 'item/permissions/requestApproval', {
        threadId: 'th',
        turnId: 'tn',
        itemId: 'it',
        cwd: '/w',
        permissions: {
          fileSystem: {
            entries: [
              { path: '/a', access: 'read' },
              { path: '/b', access: 'write' },
              { path: '/c', access: 'other' },
            ],
            read: ['/a', '/d'],
            write: ['/b', '/e'],
          },
          network: { enabled: false },
        },
      });
      const items = (events[0] as unknown as { view: ApprovalView }).view.permissions?.items;
      expect(items?.map((i) => i.id)).toEqual([
        'fs-read:/a',
        'fs-write:/b',
        'fs-read:/d',
        'fs-write:/e',
      ]);
      expect(items?.map((i) => i.label)).toEqual([
        'Read: /a',
        'Write: /b',
        'Read: /d',
        'Write: /e',
      ]);
      expect(items?.every((i) => i.selected === false)).toBe(true);
    });

    it('空 profile 只产出空 items', () => {
      const translator = new CodexAppServerTranslator();
      const events = translator.handleServerRequest(2, 'item/permissions/requestApproval', {
        threadId: 'th',
        turnId: 'tn',
        itemId: 'it',
        cwd: '/w',
        permissions: {},
      });
      const items = (events[0] as unknown as { view: ApprovalView }).view.permissions?.items;
      expect(items).toEqual([]);
    });
  });

  describe('handleTurnCompleted 兜底 items', () => {
    it('item/completed 的 plan item 产出权威计划快照（planCompleted）', () => {
      const translator = new CodexAppServerTranslator();
      translator.handleNotification('turn/started', {
        threadId: 'th',
        turn: { id: 'tn', items: [], status: 'inProgress' },
      });

      const events = translator.handleNotification('item/completed', {
        threadId: 'th',
        turnId: 'tn',
        item: { type: 'plan', id: 'p1', text: '1. 读实现\n2. 补行为测试' },
      });

      const plan = events.find((e) => e.type === 'turn_diff') as unknown as {
        plan: string;
        itemId: string;
        complete: boolean;
      };
      expect(plan).toMatchObject({
        plan: '1. 读实现\n2. 补行为测试',
        itemId: 'p1',
        complete: true,
      });
    });

    it('空文本的 plan item 不补发计划快照', () => {
      const translator = new CodexAppServerTranslator();
      translator.handleNotification('turn/started', {
        threadId: 'th',
        turn: { id: 'tn', items: [], status: 'inProgress' },
      });

      const events = translator.handleNotification('item/completed', {
        threadId: 'th',
        turnId: 'tn',
        item: { type: 'plan', id: 'p-empty', text: '' },
      });

      expect(events.some((e) => (e as { plan?: string }).plan !== undefined)).toBe(false);
    });

    it('权威 agentMessage(final_answer)/plan item 补发快照后再追加 result', () => {
      const translator = new CodexAppServerTranslator();
      translator.handleNotification('turn/started', {
        threadId: 'th',
        turn: { id: 'tn', items: [], status: 'inProgress' },
      });
      const events = translator.handleTurnCompleted({
        threadId: 'th',
        turn: {
          id: 'tn',
          status: 'completed',
          items: [
            { type: 'agentMessage', id: 'm1', text: 'answer', phase: 'final_answer' },
            { type: 'plan', id: 'p1', text: 'step list' },
          ],
        },
      } as never);
      expect(events.map((e) => e.type)).toEqual(['final_answer', 'turn_diff', 'result']);
      const finalAnswer = events[0] as unknown as {
        text: string;
        itemId: string;
        complete: boolean;
      };
      expect(finalAnswer).toMatchObject({ text: 'answer', itemId: 'm1', complete: true });
      const plan = events[1] as unknown as { plan: string; itemId: string; complete: boolean };
      expect(plan).toMatchObject({ plan: 'step list', itemId: 'p1', complete: true });
      expect(events[2]).toMatchObject({ subtype: 'success' });
    });

    it('与已流式内容一致的 item 不重复补发', () => {
      const translator = new CodexAppServerTranslator();
      translator.handleNotification('turn/started', {
        threadId: 'th',
        turn: { id: 'tn', items: [], status: 'inProgress' },
      });
      translator.handleNotification('item/agentMessage/delta', {
        threadId: 'th',
        turnId: 'tn',
        itemId: 'm1',
        delta: 'answer',
      });
      const events = translator.handleTurnCompleted({
        threadId: 'th',
        turn: {
          id: 'tn',
          status: 'completed',
          items: [{ type: 'agentMessage', id: 'm1', text: 'answer' }],
        },
      } as never);
      expect(events.map((e) => e.type)).toEqual(['result']);
    });
  });
});
