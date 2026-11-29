/**
 * Integration tests for OpencodeAcpRunner against a mock ACP server process.
 *
 * Same mock-server pattern as kimi/acp/runner.test.ts: a shared mock server
 * script (acp-server.mjs) reads scenario config from a JSON file passed as
 * argv[2], then responds to JSON-RPC messages over stdio, simulating the
 * opencode acp protocol (shapes from opencode dev@1c965451b5:
 * packages/opencode/src/acp/service.ts + permission.ts + event.ts).
 *
 * Test fixture data uses AABB UUIDs and /home/user/project paths
 * (red line: no real user data in test fixtures).
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { AgentEvent } from '../../types.js';
import { OpencodeAcpRunner, type OpencodeAcpRunnerOptions } from './runner.js';
import {
  writeMockAcpServer,
  writeScenario,
  collectEvents,
  readCapture,
} from '../../../../tests/lib/mock-acp-server.js';
import { createStubSessionReader } from '../../../../tests/lib/bridge-stubs.js';
import { waitFor } from '../../../../tests/lib/wait-for.js';
import { rmRf } from '../../../../tests/lib/tmp-cleanup.js';

const SESSION_ID = 'aaaaaaaa-1111-2222-3333-444444444444';

/** Mode configOptions returned by session/new and session/resume. */
const MODE_CONFIG_OPTIONS = [
  { id: 'mode', name: 'Session Mode', category: 'mode', type: 'select', currentValue: 'build' },
];

describe('OpencodeAcpRunner', () => {
  let tmpDir: string;
  let serverScript: string;

  function makeRunner(
    wrapper: string,
    extra?: Partial<OpencodeAcpRunnerOptions>,
  ): OpencodeAcpRunner {
    return new OpencodeAcpRunner({
      kind: 'opencode',
      sessionReader: createStubSessionReader(),
      binary: wrapper,
      acpArgs: [],
      turnIdleTimeoutMs: 30_000,
      // Hermetic: never tail the real opencode.log in tests.
      errorMonitorLogPath: join(tmpDir, 'opencode.log'),
      errorMonitorPollIntervalMs: 20,
      ...extra,
    });
  }

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'lark-opencode-acp-'));
    serverScript = writeMockAcpServer(tmpDir);
    writeFileSync(join(tmpDir, 'opencode.log'), '');
  });

  afterEach(() => {
    rmRf(tmpDir);
  });

  it('pins split usage/result semantics: ACP flow is jsonl, result events are live', () => {
    // ACP usage_update 只有 context，没有 input/output：flow 权威必须是 jsonl；
    // 但 result 仍是 runner 自产的 live 语义（pre-init/写回不能跟着变）。
    const runner = makeRunner(serverScript);
    expect(runner.getUsageAuthority()).toBe('jsonl');
    expect(runner.usesLiveResultEvents()).toBe(true);
  });

  it('runs a full turn: streaming text deltas on the assistant channel + success result + usage folded', async () => {
    const { wrapper, cwd } = writeScenario(tmpDir, serverScript, 'opencode', {
      configOptions: MODE_CONFIG_OPTIONS,
      notifications: [
        {
          method: 'session/update',
          params: {
            sessionId: SESSION_ID,
            update: {
              sessionUpdate: 'agent_message_chunk',
              messageId: 'msg-aaaa',
              content: { type: 'text', text: '你' },
            },
          },
        },
        {
          method: 'session/update',
          params: {
            sessionId: SESSION_ID,
            update: {
              sessionUpdate: 'agent_message_chunk',
              messageId: 'msg-aaaa',
              content: { type: 'text', text: '好' },
            },
          },
        },
        {
          method: 'session/update',
          params: {
            sessionId: SESSION_ID,
            update: {
              sessionUpdate: 'usage_update',
              used: 12345,
              size: 200000,
              cost: { amount: 0.42, currency: 'USD' },
            },
          },
        },
      ],
    });

    const runner = makeRunner(wrapper);
    const events = await collectEvents(runner, 'hello', { cwd: cwd });

    // Synthetic init first (app-server/ACP has no wire init)
    const initIdx = events.findIndex((e) => e.type === 'system' && e.subtype === 'init');
    expect(initIdx).toBeGreaterThanOrEqual(0);
    expect((events[initIdx] as AgentEvent & { session_id?: string }).session_id).toBe(SESSION_ID);

    // turn_started present
    expect(events.some((e) => e.type === 'turn_started')).toBe(true);

    // Text arrives as assistant delta events (NOT turn_diff snapshots)
    const assistantTexts = events
      .filter((e) => e.type === 'assistant')
      .flatMap(
        (e) =>
          (e as { message: { content: Array<{ type: string; text?: string }> } }).message.content,
      )
      .filter((c) => c.type === 'text');
    expect(assistantTexts.map((c) => c.text)).toEqual(['你', '好']);
    expect(events.some((e) => e.type === 'turn_diff')).toBe(false);

    // Result success with usage folded from usage_update
    const resultIdx = events.findIndex((e) => e.type === 'result');
    expect(resultIdx).toBeGreaterThan(initIdx);
    const result = events[resultIdx] as AgentEvent & {
      subtype?: string;
      usage?: { total_tokens?: number; context_limit?: number };
    };
    expect(result.subtype).toBe('success');
    expect(result.usage?.total_tokens).toBe(12345);
    expect(result.usage?.context_limit).toBe(200000);

    await runner.dispose();
  });

  it('retries session/new once when the v2 daemon reports ServiceUnavailableError', async () => {
    const capturePath = join(tmpDir, 'capture.jsonl');
    const { wrapper, cwd } = writeScenario(tmpDir, serverScript, 'opencode', {
      capturePath,
      failNewTimes: 1,
    });
    const runner = makeRunner(wrapper);

    const events = await collectEvents(runner, 'hello', { cwd });

    const result = events.find((e) => e.type === 'result') as
      (AgentEvent & { subtype?: string; errorMessage?: string }) | undefined;
    expect(result?.subtype).toBe('success');
    const newCalls = readCapture(capturePath).filter((m) => m.method === 'session/new');
    expect(newCalls).toHaveLength(2);
    await runner.dispose();
  });

  it('keeps retrying long enough to cover an opencode cold start (policy)', async () => {
    const probe = new (class extends OpencodeAcpRunner {
      delays(): number[] {
        return this.sessionSetupRetryDelaysMs();
      }
      retryable(err: unknown): boolean {
        return this.isRetryableSessionSetupError(err);
      }
      enrich(err: unknown): Error {
        return this.enrichSessionSetupError(err);
      }
    })({
      kind: 'opencode',
      sessionReader: createStubSessionReader(),
      binary: 'unused-in-policy-test',
      acpArgs: [],
      errorMonitorLogPath: join(tmpDir, 'opencode.log'),
    });

    // 模型目录 503 故障窗口可达约 7 分钟，旧退避只覆盖 ~45s。
    const delays = probe.delays();
    expect(delays.length).toBeGreaterThanOrEqual(4);
    expect(delays.reduce((sum, d) => sum + d, 0)).toBeGreaterThanOrEqual(70_000);
    // 退避必须递增：前紧后松，短故障快速恢复，长故障不刷屏。
    expect(delays.every((d, i) => i === 0 || d > delays[i - 1]!)).toBe(true);

    const daemonDown = new Error('Internal error: Internal service failure');
    expect(probe.retryable(daemonDown)).toBe(true);

    // 文案对用户：说清是临时状态、给等待时间；不再引导重启服务
    // （重启只会清掉已热状态，重新进入同一个冷启动窗口）。
    const message = probe.enrich(daemonDown).message;
    expect(message).toContain('尚未就绪');
    expect(message).toContain('Internal service failure');
    expect(message).toContain('等 1–2 分钟');
    expect(message).not.toContain('service restart');

    // 非「服务端未就绪」类错误保持原样，不套用误导性文案。
    const other = probe.enrich(new Error('boom'));
    expect(other.message).toBe('boom');
    await probe.dispose();
  });

  it('drops the cached connection so the next run respawns the agent server', async () => {
    const capturePath = join(tmpDir, 'capture.jsonl');
    const { wrapper, cwd } = writeScenario(tmpDir, serverScript, 'opencode', {
      capturePath,
      // 永远失败：模拟 location 卡在未激活的 opencode 子进程。
      failNewTimes: 99,
    });
    // 退避压到 10ms：本用例验证「失败后丢连接」，不是验证时间表。
    const runner = new (class extends OpencodeAcpRunner {
      protected override sessionSetupRetryDelaysMs(): number[] {
        return [10, 10];
      }
    })({
      kind: 'opencode',
      sessionReader: createStubSessionReader(),
      binary: wrapper,
      acpArgs: [],
      turnIdleTimeoutMs: 30_000,
      errorMonitorLogPath: join(tmpDir, 'opencode.log'),
      errorMonitorPollIntervalMs: 20,
    });

    const first = await collectEvents(runner, 'hello', { cwd });
    const firstResult = first.find((e) => e.type === 'result') as
      (AgentEvent & { subtype?: string; errorMessage?: string }) | undefined;
    expect(firstResult?.subtype).toBe('error');
    expect(firstResult?.errorMessage).toContain('尚未就绪');

    const second = await collectEvents(runner, 'hello', { cwd });
    expect(second.some((e) => e.type === 'result')).toBe(true);

    // 每次失败都丢掉缓存连接 → 第二轮重新 spawn 一个 server 进程，
    // 捕获里会出现第二次 initialize。复用旧连接时这里只会是 1 次。
    const inits = readCapture(capturePath).filter((m) => m.method === 'initialize');
    expect(inits).toHaveLength(2);
    await runner.dispose();
  }, 20_000);

  it('resumes an existing session by sessionId (session/resume, no session/new)', async () => {
    const capturePath = join(tmpDir, 'capture.jsonl');
    const { wrapper, cwd } = writeScenario(tmpDir, serverScript, 'opencode', { capturePath });
    const runner = makeRunner(wrapper);
    const events = await collectEvents(runner, 'hello', { cwd: cwd, sessionId: SESSION_ID });

    const result = events.find((e) => e.type === 'result') as
      (AgentEvent & { subtype?: string }) | undefined;
    expect(result?.subtype).toBe('success');

    const methods = readCapture(capturePath).map((m) => m.method);
    expect(methods).toContain('session/resume');
    expect(methods).not.toContain('session/new');
    await runner.dispose();
  });

  it('applies the configured model via session/set_config_option when it differs from the session default', async () => {
    const capturePath = join(tmpDir, 'capture.jsonl');
    const { wrapper, cwd } = writeScenario(tmpDir, serverScript, 'opencode', {
      capturePath,
      configOptions: [
        ...MODE_CONFIG_OPTIONS,
        {
          id: 'model',
          name: 'Model',
          category: 'model',
          type: 'select',
          currentValue: 'opencode/big-pickle',
        },
      ],
    });
    const runner = makeRunner(wrapper, { model: 'myprovider/DeepSeek-V4-Pro' });
    const events = await collectEvents(runner, 'hello', { cwd: cwd });
    const result = events.find((e) => e.type === 'result') as
      (AgentEvent & { subtype?: string }) | undefined;
    expect(result?.subtype).toBe('success');

    const calls = readCapture(capturePath).filter((m) => m.method === 'session/set_config_option');
    expect(calls).toHaveLength(1);
    expect(calls[0].params).toMatchObject({
      sessionId: SESSION_ID,
      configId: 'model',
      value: 'myprovider/DeepSeek-V4-Pro',
    });
    await runner.dispose();
  });

  it('skips the model wire call when the session already runs the configured model', async () => {
    const capturePath = join(tmpDir, 'capture.jsonl');
    const { wrapper, cwd } = writeScenario(tmpDir, serverScript, 'opencode', {
      capturePath,
      configOptions: [
        ...MODE_CONFIG_OPTIONS,
        {
          id: 'model',
          name: 'Model',
          category: 'model',
          type: 'select',
          currentValue: 'myprovider/DeepSeek-V4-Pro',
        },
      ],
    });
    const runner = makeRunner(wrapper, { model: 'myprovider/DeepSeek-V4-Pro' });
    const events = await collectEvents(runner, 'hello', { cwd: cwd });
    const result = events.find((e) => e.type === 'result') as
      (AgentEvent & { subtype?: string }) | undefined;
    expect(result?.subtype).toBe('success');

    const calls = readCapture(capturePath).filter((m) => m.method === 'session/set_config_option');
    expect(calls).toHaveLength(0);
    await runner.dispose();
  });

  it('surfaces approval requests and echoes the allow optionId on accept', async () => {
    const capturePath = join(tmpDir, 'capture.jsonl');
    const { wrapper, cwd } = writeScenario(tmpDir, serverScript, 'opencode', {
      sendApproval: true,
      holdPromptUntilResponse: true,
      capturePath,
    });

    const runner = makeRunner(wrapper);
    let approvalResponded = false;
    const events = await collectEvents(runner, 'do something', { cwd: cwd }, async (ev) => {
      if (ev.type === 'approval_requested') {
        expect(ev.kind).toBe('command');
        await runner.respondApproval(ev.requestId, { action: 'accept' });
        approvalResponded = true;
      }
    });

    expect(approvalResponded).toBe(true);
    const result = events.find((e) => e.type === 'result') as
      (AgentEvent & { subtype?: string }) | undefined;
    expect(result?.subtype).toBe('success');

    // optionId echo: accept → 'once' (kind allow_once), echoed verbatim
    const approvalResponse = readCapture(capturePath).find((m) => m.id === 42 && !m.method);
    expect(approvalResponse).toBeDefined();
    expect(approvalResponse?.result).toEqual({
      outcome: { outcome: 'selected', optionId: 'once' },
    });
    await runner.dispose();
  });

  it('declines approval by echoing the reject optionId', async () => {
    const capturePath = join(tmpDir, 'capture.jsonl');
    const { wrapper, cwd } = writeScenario(tmpDir, serverScript, 'opencode', {
      sendApproval: true,
      holdPromptUntilResponse: true,
      capturePath,
    });

    const runner = makeRunner(wrapper);
    const events = await collectEvents(runner, 'do something', { cwd: cwd }, async (ev) => {
      if (ev.type === 'approval_requested') {
        await runner.respondApproval(ev.requestId, { action: 'decline' });
      }
    });

    const result = events.find((e) => e.type === 'result') as
      (AgentEvent & { subtype?: string }) | undefined;
    expect(result?.subtype).toBe('success');

    const approvalResponse = readCapture(capturePath).find((m) => m.id === 42 && !m.method);
    expect(approvalResponse?.result).toEqual({
      outcome: { outcome: 'selected', optionId: 'reject' },
    });
    await runner.dispose();
  });

  it('responds accept_for_session by echoing the always optionId', async () => {
    const capturePath = join(tmpDir, 'capture.jsonl');
    const { wrapper, cwd } = writeScenario(tmpDir, serverScript, 'opencode', {
      sendApproval: true,
      holdPromptUntilResponse: true,
      capturePath,
    });

    const runner = makeRunner(wrapper);
    let approvalResponded = false;
    const events = await collectEvents(runner, 'do something', { cwd: cwd }, async (ev) => {
      if (ev.type === 'approval_requested') {
        await runner.respondApproval(ev.requestId, { action: 'accept_for_session' });
        approvalResponded = true;
      }
    });

    expect(approvalResponded).toBe(true);
    const result = events.find((e) => e.type === 'result') as
      (AgentEvent & { subtype?: string }) | undefined;
    expect(result?.subtype).toBe('success');

    // acceptForSession 决策 → always 类 optionId（'always'），逐字 echo
    const approvalResponse = readCapture(capturePath).find((m) => m.id === 42 && !m.method);
    expect(approvalResponse).toBeDefined();
    expect(approvalResponse?.result).toEqual({
      outcome: { outcome: 'selected', optionId: 'always' },
    });
    await runner.dispose();
  });

  it('updateApprovalMode hot-applies mode via session/set_mode and updates status', async () => {
    const capturePath = join(tmpDir, 'capture.jsonl');
    const { wrapper, cwd } = writeScenario(tmpDir, serverScript, 'opencode', {
      sendApproval: true,
      holdPromptUntilResponse: true,
      capturePath,
      // 当前会话已是 build（与默认配置一致）→ setupTurn 不发 set_mode，
      // 捕获到的唯一 session/set_mode 必须来自热更
      configOptions: MODE_CONFIG_OPTIONS,
    });

    const runner = makeRunner(wrapper);
    let hotApplied = false;
    const events = await collectEvents(runner, 'do something', { cwd: cwd }, async (ev) => {
      if (ev.type === 'approval_requested') {
        await runner.updateApprovalMode({ mode: 'plan' });
        hotApplied = true;
        // 本地刷新：opencode set_mode 无通知，getStatusInfo 必须立即反映
        expect(runner.getStatusInfo().extras?.sessionMode).toBe('plan');
        await runner.respondApproval(ev.requestId, { action: 'accept' });
      }
    });

    expect(hotApplied).toBe(true);
    const result = events.find((e) => e.type === 'result') as
      (AgentEvent & { subtype?: string }) | undefined;
    expect(result?.subtype).toBe('success');

    const setMode = readCapture(capturePath).find((m) => m.method === 'session/set_mode');
    expect(setMode).toBeDefined();
    expect(setMode?.params).toEqual({ sessionId: SESSION_ID, modeId: 'plan' });
    expect(runner.getStatusInfo().extras?.sessionMode).toBe('plan');

    await runner.dispose();
  });

  it('updateApprovalMode without active session updates the status cache only', async () => {
    const runner = makeRunner('unused');

    await runner.updateApprovalMode({ mode: 'plan' });
    expect(runner.getStatusInfo().extras?.sessionMode).toBe('plan');

    await runner.dispose();
  });

  it('stop during an in-flight prompt sends session/cancel (notification) and does NOT kill the process', async () => {
    const capturePath = join(tmpDir, 'capture.jsonl');
    const pidPath = join(tmpDir, 'server.pid');
    const { wrapper, cwd } = writeScenario(tmpDir, serverScript, 'opencode', {
      holdPromptUntilCancel: true,
      capturePath,
      pidPath,
    });

    const runner = makeRunner(wrapper);
    const events: AgentEvent[] = [];
    const runPromise = (async () => {
      for await (const event of runner.run('hello', { cwd: cwd })) {
        events.push(event);
      }
    })();

    // Turn setup is spawn → initialize → session/new → set_mode → prompt; under
    // vitest's multi-worker pool that handshake can outlast a fixed poll budget.
    // The old 200×10ms loop then failed on the synthetic-init assertion below —
    // i.e. BEFORE stop() — so session/cancel was never exercised (flaky, not a
    // real regression). Gate on the actual precondition instead: session/prompt
    // observed on the wire, which is also what sets promptSent (making stop()
    // cancel immediately rather than take the deferred-stop branch).
    const promptInFlight = await waitFor(
      () =>
        existsSync(capturePath) &&
        readCapture(capturePath).some((m) => m.method === 'session/prompt'),
      5000,
    );
    expect(promptInFlight).toBe(true);

    // Synthetic init is emitted right after setupTurn resolves; wait for it too
    // so this assertion never races the generator/consumer handoff.
    const initEmitted = await waitFor(() => events.some((e) => e.type === 'system'), 2000);
    expect(initEmitted).toBe(true);

    await runner.stop();
    await runPromise;

    const result = events.find((e) => e.type === 'result') as
      (AgentEvent & { subtype?: string }) | undefined;
    expect(result?.subtype).toBe('interrupted');

    // Process NOT killed: the same mock server connection still serves a
    // second run (pid unchanged, no respawn). The second run's round trip
    // also guarantees the mock has processed every prior stdin line
    // (including session/cancel) before we read the capture file.
    const pid1 = readFileSync(pidPath, 'utf8').trim();
    const events2 = await collectEvents(runner, 'again', { cwd: cwd });
    const result2 = events2.find((e) => e.type === 'result') as
      (AgentEvent & { subtype?: string }) | undefined;
    expect(result2?.subtype).toBe('success');
    const pid2 = readFileSync(pidPath, 'utf8').trim();
    expect(pid2).toBe(pid1);

    // session/cancel must be a notification (no id)
    const cancel = readCapture(capturePath).find((m) => m.method === 'session/cancel');
    expect(cancel).toBeDefined();
    expect(cancel?.id).toBeUndefined();
    expect((cancel?.params as { sessionId?: string })?.sessionId).toBe(SESSION_ID);

    await runner.dispose();
  }, 15000);

  it('runCompact sends /compact prompt after resume with compaction operationKind', async () => {
    const capturePath = join(tmpDir, 'capture.jsonl');
    const { wrapper, cwd } = writeScenario(tmpDir, serverScript, 'opencode', { capturePath });
    const runner = makeRunner(wrapper);

    const events: AgentEvent[] = [];
    for await (const event of runner.runCompact('compact', {
      cwd: cwd,
      sessionId: SESSION_ID,
    })) {
      events.push(event);
    }

    const turnStarted = events.find((e) => e.type === 'turn_started') as
      (AgentEvent & { operationKind?: string }) | undefined;
    expect(turnStarted?.operationKind).toBe('compaction');
    const result = events.find((e) => e.type === 'result') as
      (AgentEvent & { subtype?: string }) | undefined;
    expect(result?.subtype).toBe('success');

    const captured = readCapture(capturePath);
    const methods = captured.map((m) => m.method);
    // resume before prompt (compact reuses the existing session)
    expect(methods.indexOf('session/resume')).toBeGreaterThanOrEqual(0);
    expect(methods.indexOf('session/prompt')).toBeGreaterThan(methods.indexOf('session/resume'));
    const prompt = captured.find((m) => m.method === 'session/prompt');
    expect((prompt?.params as { prompt?: Array<{ text?: string }> })?.prompt?.[0]?.text).toBe(
      '/compact',
    );
    await runner.dispose();
  });

  it('fs/write_text_file server request is fault-tolerantly rejected (method not found), turn still succeeds', async () => {
    const capturePath = join(tmpDir, 'capture.jsonl');
    const { wrapper, cwd } = writeScenario(tmpDir, serverScript, 'opencode', {
      sendFsWrite: true,
      holdPromptUntilResponse: true,
      capturePath,
    });

    const runner = makeRunner(wrapper);
    const events = await collectEvents(runner, 'edit file', { cwd: cwd });
    const result = events.find((e) => e.type === 'result') as
      (AgentEvent & { subtype?: string }) | undefined;
    expect(result?.subtype).toBe('success');

    // We never declared the fs capability — refuse with JSON-RPC -32601
    const fsResponse = readCapture(capturePath).find((m) => m.id === 43 && !m.method);
    expect(fsResponse).toBeDefined();
    expect((fsResponse?.error as { code?: number })?.code).toBe(-32601);
    await runner.dispose();
  });

  it('getStatusInfo extras report acp mode and the current session mode from configOptions', async () => {
    const { wrapper, cwd } = writeScenario(tmpDir, serverScript, 'opencode', {
      configOptions: MODE_CONFIG_OPTIONS,
    });
    const runner = makeRunner(wrapper);

    // Before any session: only the protocol mode is reported
    expect(runner.getStatusInfo().extras).toEqual({ mode: 'acp' });

    await collectEvents(runner, 'hello', { cwd: cwd });

    const info = runner.getStatusInfo();
    expect(info.kind).toBe('opencode');
    expect(info.extras?.mode).toBe('acp');
    expect(info.extras?.sessionMode).toBe('build');

    await runner.dispose();
  });

  it('sends literal outbound wire shapes: initialize / session/new / session/prompt', async () => {
    const capturePath = join(tmpDir, 'capture.jsonl');
    const { wrapper, cwd } = writeScenario(tmpDir, serverScript, 'opencode', { capturePath });
    const runner = makeRunner(wrapper);
    await collectEvents(runner, 'hello', { cwd: cwd });

    const captured = readCapture(capturePath);
    const init = captured.find((m) => m.method === 'initialize');
    expect(init?.params).toEqual({
      protocolVersion: 1,
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
        elicitation: { form: {} },
        session: { compaction: {} },
        _meta: { 'opencode/child-session-updates': true },
      },
    });

    const newReq = captured.find((m) => m.method === 'session/new');
    expect((newReq?.params as { mcpServers?: unknown[] })?.mcpServers).toEqual([]);
    expect(typeof (newReq?.params as { cwd?: string })?.cwd).toBe('string');

    const prompt = captured.find((m) => m.method === 'session/prompt');
    expect(prompt?.params).toEqual({
      sessionId: SESSION_ID,
      prompt: [{ type: 'text', text: 'hello' }],
    });
    await runner.dispose();
  });

  it('fails the turn immediately when opencode logs a limit stream error for the session', async () => {
    const logPath = join(tmpDir, 'opencode.log');
    const capturePath = join(tmpDir, 'capture.jsonl');
    const { wrapper, cwd } = writeScenario(tmpDir, serverScript, 'opencode', {
      holdPromptUntilCancel: true,
      capturePath,
    });

    const runner = makeRunner(wrapper, {
      errorMonitorLogPath: logPath,
      errorMonitorPollIntervalMs: 20,
    });

    const events: AgentEvent[] = [];
    const runPromise = (async () => {
      for await (const event of runner.run('hello', { cwd: cwd })) {
        events.push(event);
      }
    })();

    // Wait until session/prompt is in flight, then plant the stream error
    // line exactly like opencode's logger writes it (real error text from an
    // opencode-go weekly-limit incident, provider/message
    // placeholders aside).
    const promptSent = await waitFor(
      () =>
        existsSync(capturePath) &&
        readCapture(capturePath).some((m) => m.method === 'session/prompt'),
      5000,
    );
    expect(promptSent).toBe(true);
    appendFileSync(
      logPath,
      `timestamp=2026-08-24T06:32:16.666Z level=ERROR run=abc message="stream error" ` +
        `providerID=opencode-go modelID=deepseek-v4-flash session.id=${SESSION_ID} ` +
        `small=false agent=build mode=primary ` +
        `error.error="AI_APICallError: Weekly usage limit reached. Resets in 1hr 6min."\n`,
    );

    await runPromise;

    const result = events.find((e) => e.type === 'result') as
      (AgentEvent & { subtype?: string; errorMessage?: string }) | undefined;
    expect(result?.subtype).toBe('error');
    expect(result?.errorMessage).toContain('Weekly usage limit reached');

    await runner.dispose();
  }, 15000);

  it('constructs with only required options, keeping public behavior contracts', () => {
    const runner = new OpencodeAcpRunner({
      kind: 'opencode',
      sessionReader: createStubSessionReader(),
    });
    // 全部走默认值（binary / acpArgs / mode / errorMonitorLogPath）时，
    // 对外契约不变；构造本身不 spawn、不轮询日志。
    expect(runner.getUsageAuthority()).toBe('jsonl');
    expect(runner.usesLiveResultEvents()).toBe(true);
  });

  it('surfaces elicitation form questions and encodes answers as q0..qn', async () => {
    const capturePath = join(tmpDir, 'capture-elicitation.jsonl');
    const { wrapper, cwd } = writeScenario(tmpDir, serverScript, 'opencode', {
      sendElicitation: true,
      holdPromptUntilResponse: true,
      capturePath,
    });
    const runner = makeRunner(wrapper);

    const events = await collectEvents(runner, 'ask me', { cwd }, async (ev) => {
      if (ev.type === 'approval_requested' && ev.kind === 'question') {
        expect(ev.view.questions).toHaveLength(2);
        expect(ev.view.questions?.[1]?.multiSelect).toBe(true);
        await runner.respondApproval(ev.requestId, {
          action: 'answer',
          answers: { Setup: 'PostgreSQL', Frameworks: ['React'] },
        });
      }
    });

    expect(events.some((e) => e.type === 'approval_requested')).toBe(true);
    const frame = readCapture(capturePath).find((m) => m.id === 44 && m.result !== undefined);
    expect(frame?.result).toEqual({
      action: 'accept',
      content: { q0: 'PostgreSQL', q1: ['React'] },
    });

    await runner.dispose();
  });

  it('embeds inbound images as native prompt blocks when promptCapabilities.image is advertised', async () => {
    const capturePath = join(tmpDir, 'capture-image.jsonl');
    const { wrapper, cwd } = writeScenario(tmpDir, serverScript, 'opencode', {
      capturePath,
      agentCapabilities: {
        promptCapabilities: { image: true, embeddedContext: true },
      },
    });
    const imagePath = join(cwd, 'photo.png');
    writeFileSync(imagePath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    const runner = makeRunner(wrapper);

    await collectEvents(runner, '看这张图', {
      cwd,
      attachments: [{ path: imagePath, kind: 'image' }],
    });

    const prompt = readCapture(capturePath).find((m) => m.method === 'session/prompt');
    const blocks = (prompt?.params as { prompt?: Array<Record<string, unknown>> }).prompt ?? [];
    expect(blocks).toHaveLength(2);
    expect(blocks[0]).toEqual({ type: 'text', text: '看这张图' });
    expect(blocks[1]).toEqual({
      type: 'image',
      mimeType: 'image/png',
      data: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).toString('base64'),
    });

    await runner.dispose();
  });

  it('keeps attachments text-only when the agent does not advertise image prompts', async () => {
    const capturePath = join(tmpDir, 'capture-image-off.jsonl');
    const { wrapper, cwd } = writeScenario(tmpDir, serverScript, 'opencode', { capturePath });
    const imagePath = join(cwd, 'photo.png');
    writeFileSync(imagePath, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    const runner = makeRunner(wrapper);

    await collectEvents(runner, '看这张图', {
      cwd,
      attachments: [{ path: imagePath, kind: 'image' }],
    });

    const prompt = readCapture(capturePath).find((m) => m.method === 'session/prompt');
    expect((prompt?.params as { prompt?: unknown[] }).prompt).toEqual([
      { type: 'text', text: '看这张图' },
    ]);

    await runner.dispose();
  });

  it('passes non-image attachments as resource links when embeddedContext is advertised', async () => {
    const capturePath = join(tmpDir, 'capture-resource-link.jsonl');
    const { wrapper, cwd } = writeScenario(tmpDir, serverScript, 'opencode', {
      capturePath,
      agentCapabilities: { promptCapabilities: { image: true, embeddedContext: true } },
    });
    const videoPath = join(cwd, 'clip.mp4');
    writeFileSync(videoPath, Buffer.from('placeholder'));
    const runner = makeRunner(wrapper);

    await collectEvents(runner, '看这个视频', {
      cwd,
      attachments: [{ path: videoPath, kind: 'video' }],
    });

    const prompt = readCapture(capturePath).find((m) => m.method === 'session/prompt');
    const blocks = (prompt?.params as { prompt?: Array<Record<string, unknown>> }).prompt ?? [];
    expect(blocks).toEqual([
      { type: 'text', text: '看这个视频' },
      { type: 'resource_link', uri: pathToFileURL(videoPath).href, name: 'clip.mp4' },
    ]);

    await runner.dispose();
  });

  it('captures advertised session capabilities', async () => {
    const { wrapper, cwd } = writeScenario(tmpDir, serverScript, 'opencode', {
      agentCapabilities: {
        sessionCapabilities: {
          list: {},
          resume: {},
          close: {},
          delete: {},
          fork: {},
          additionalDirectories: {},
        },
        promptCapabilities: { image: true },
      },
    });
    const runner = makeRunner(wrapper);

    await runner.ensureCapabilities(cwd);
    expect(runner.getCapabilities().session.fork).toBe(true);
    expect(runner.getCapabilities().promptImage).toBe(true);
    await runner.dispose();
  });

  it('passes configured additionalDirectories only when the agent advertises the capability', async () => {
    const capturePath = join(tmpDir, 'capture-roots.jsonl');
    const { wrapper, cwd } = writeScenario(tmpDir, serverScript, 'opencode', {
      capturePath,
      agentCapabilities: { sessionCapabilities: { additionalDirectories: {} } },
    });
    const runner = makeRunner(wrapper, { additionalDirectories: ['/home/user/shared'] });
    await collectEvents(runner, 'go', { cwd });
    const newReq = readCapture(capturePath).find((m) => m.method === 'session/new');
    expect((newReq?.params as { additionalDirectories?: string[] }).additionalDirectories).toEqual([
      '/home/user/shared',
    ]);
    await runner.dispose();

    const secondDir = mkdtempSync(join(tmpdir(), 'lark-opencode-roots-'));
    try {
      const secondScript = writeMockAcpServer(secondDir);
      const secondCapture = join(secondDir, 'capture.jsonl');
      const scenario = writeScenario(secondDir, secondScript, 'opencode', {
        capturePath: secondCapture,
      });
      const noCapsRunner = makeRunner(scenario.wrapper, {
        additionalDirectories: ['/home/user/shared'],
      });
      await collectEvents(noCapsRunner, 'go', { cwd: scenario.cwd });
      const request = readCapture(secondCapture).find((m) => m.method === 'session/new');
      expect(
        (request?.params as { additionalDirectories?: string[] }).additionalDirectories,
      ).toBeUndefined();
      await noCapsRunner.dispose();
    } finally {
      rmRf(secondDir);
    }
  });

  it('keeps advertised commands/config and renders compaction + child session updates', async () => {
    const { wrapper, cwd } = writeScenario(tmpDir, serverScript, 'opencode', {
      // Real opencode emits these right after session/new, before the prompt.
      prePromptNotifications: [
        {
          method: 'session/update',
          params: {
            sessionId: SESSION_ID,
            update: {
              sessionUpdate: 'available_commands_update',
              availableCommands: [{ name: 'review', description: 'review changes' }],
            },
          },
        },
        {
          method: 'session/update',
          params: {
            sessionId: SESSION_ID,
            update: {
              sessionUpdate: 'config_option_update',
              configOptions: [{ id: 'model', currentValue: 'x/y' }],
            },
          },
        },
      ],
      notifications: [
        {
          method: 'session/update',
          params: {
            sessionId: SESSION_ID,
            update: {
              sessionUpdate: 'compaction_update',
              status: 'completed',
              summary: [{ type: 'text', text: 'saved 4 turns' }],
            },
          },
        },
        {
          method: 'opencode/session/child_update',
          params: {
            rootSessionId: SESSION_ID,
            childSessionId: 'child-1',
            title: 'Explorer',
            update: {
              type: 'update',
              update: {
                sessionUpdate: 'tool_call',
                toolCallId: 'tc-1',
                title: 'read file',
                kind: 'read',
                status: 'in_progress',
                rawInput: { filePath: '/home/user/project/a.ts' },
              },
            },
          },
        },
      ],
    });
    const runner = makeRunner(wrapper);

    const events = await collectEvents(runner, 'go', { cwd });
    expect(runner.getAdvertisedCommands().map((c) => c.name)).toEqual(['review']);
    expect(runner.getConfigOptions()).toEqual([{ id: 'model', currentValue: 'x/y' }]);
    const compactionNotice = events.find((e) => e.type === 'notice' && e.code === 'compaction');
    expect(compactionNotice?.type === 'notice' ? compactionNotice.text : '').toContain(
      '上下文压缩完成：saved 4 turns',
    );
    expect(compactionNotice?.type === 'notice' ? compactionNotice.text : '').not.toContain(
      '[object Object]',
    );
    expect(events.some((e) => e.type === 'notice' && e.text.includes('Explorer'))).toBe(true);
    const toolUse = events
      .flatMap((e) => (e.type === 'assistant' ? e.message.content : []))
      .find((c) => c.type === 'tool_use' && c.id === 'child-1:tc-1');
    expect(toolUse).toBeDefined();

    await runner.dispose();
  });
});
