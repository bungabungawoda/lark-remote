/**
 * End-to-end integration tests for CodexAppServerRunner against the fake
 * app server (tests/fake-app-server/server.mjs).
 *
 * These assert the full contract that config settings (sandbox, approval
 * policy, model) land in the real protocol request params, and that a turn
 * flows thread/start → turn/start → notifications → turn/completed.
 */

import { it, describe, expect, beforeEach, afterEach } from 'vitest';
import { describePosix } from '../../../../tests/lib/platform.js';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentEvent, TurnDiffEvent } from '../../types.js';
import { createInitialRunState, reduceRunState } from '../../../card/run-state.js';
import { CodexAppServerRunner } from './runner.js';
import { createStubSessionReader } from '../../../../tests/lib/bridge-stubs.js';
import { rmRf } from '../../../../tests/lib/tmp-cleanup.js';
import { waitFor } from '../../../../tests/lib/wait-for.js';

const FAKE_SERVER = join(process.cwd(), 'tests', 'fake-app-server', 'server.mjs');
const FIXTURES = join(process.cwd(), 'tests', 'fake-app-server', 'fixtures');

/**
 * Wrapper that records the argv codex was spawned with, then execs the fake
 * app server (the fixture-driven server ignores the codex args).
 */
function writeArgvRecorderWrapper(dir: string, argvLog: string): string {
  const wrapper = join(dir, 'argv-recorder.sh');
  writeFileSync(
    wrapper,
    [
      '#!/bin/sh',
      `: > "${argvLog}"`,
      `for a in "$@"; do echo "$a" >> "${argvLog}"; done`,
      `exec "${process.execPath}" "${FAKE_SERVER}" "${join(FIXTURES, 'normal-turn.json')}"`,
      '',
    ].join('\n'),
  );
  chmodSync(wrapper, 0o755);
  return wrapper;
}

describePosix('CodexAppServerRunner integration', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'lark-codex-appserver-'));
  });

  afterEach(() => {
    rmRf(tmpDir);
  });

  it('runs a full turn with sandbox/approval/model config forwarded in protocol params', async () => {
    const requestLog = join(tmpDir, 'requests.jsonl');
    const cwd = join(tmpDir, 'workspace');
    mkdirSync(cwd, { recursive: true });
    // Wrapper script injects FAKE_SERVER_LOG itself (transport env is passed
    // through as-is, same as the exec-mode spawn path).
    const wrapper = join(tmpDir, 'fake-server.sh');
    writeFileSync(
      wrapper,
      `#!/bin/sh\nexport FAKE_SERVER_LOG="${requestLog}"\nexec "${process.execPath}" "${FAKE_SERVER}" "${join(FIXTURES, 'normal-turn.json')}"\n`,
    );
    chmodSync(wrapper, 0o755);
    const runner = new CodexAppServerRunner({
      kind: 'codex',
      sessionReader: createStubSessionReader(),
      binary: wrapper,
      model: 'deepseek-v4-flash',
      modelProvider: 'deepseek',
      reasoningEffort: 'high',
      sandbox: 'workspace-write',
      approvalPolicy: 'untrusted',
    });

    const events: AgentEvent[] = [];
    for await (const event of runner.run('hello', { cwd })) {
      events.push(event);
    }

    const textEvents = events.filter(
      (e) => (e.type === 'turn_diff' && 'text' in e) || e.type === 'final_answer',
    ) as Array<{ text: string }>;
    expect(textEvents.at(-1)?.text).toBe('Hello, world!');

    const result = events.find((e) => e.type === 'result') as
      (AgentEvent & { subtype: string; usage?: unknown }) | undefined;
    expect(result).toBeDefined();
    expect(result?.subtype).toBe('success');
    // 真实 wire 的 tokenUsage.modelContextWindow 必须透传到 result usage.context_limit，
    // Run 卡片才能渲染 "Context - X (Y%)"（与 exec 模式 jsonl 链路等价）。
    expect((result?.usage as { context_limit?: number } | undefined)?.context_limit).toBe(200000);

    // §9.22 守卫前提：runner 必须补发 synthetic system.init（桥的 pre-init result
    // guard 与 run-state reducer 都以 init 为「本轮开始」标记；缺失会把成功 result
    // 误判为「未收到 result」，卡片终态停在 running，兜底成通用错误文案）。
    // init 的 session_id 用协议 threadId，且必须先于 result。
    const init = events.find((e) => e.type === 'system' && e.subtype === 'init') as
      (AgentEvent & { session_id?: string }) | undefined;
    expect(init).toBeDefined();
    expect(init?.session_id).toBe('th-aaa-111');
    const initIdx = events.findIndex((e) => e.type === 'system' && e.subtype === 'init');
    const resultIdx = events.findIndex((e) => e.type === 'result');
    expect(initIdx).toBeGreaterThanOrEqual(0);
    expect(resultIdx).toBeGreaterThan(initIdx);

    const requests = readFileSync(requestLog, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l));

    const initialize = requests.find((r) => r.method === 'initialize');
    expect(initialize).toBeDefined();
    // Shipped experimental capability: live thread/settings/update depends on it.
    expect(initialize.params).toMatchObject({
      capabilities: { experimentalApi: true },
    });

    const threadStart = requests.find((r) => r.method === 'thread/start');
    expect(threadStart).toBeDefined();
    // 配置字段必须落到协议参数（端到端契约）
    expect(threadStart.params.cwd).toBe(cwd);
    expect(threadStart.params.model).toBe('deepseek-v4-flash');
    expect(threadStart.params.modelProvider).toBe('deepseek');
    // 配置值即协议标准值，直接透传
    expect(threadStart.params.sandbox).toBe('workspace-write');
    expect(threadStart.params.approvalPolicy).toBe('untrusted');
    // Default 协作模式启用 request_user_input：thread/start 必须带官方 feature
    // override（协议级，不依赖 codex config.toml）
    expect(threadStart.params.config).toEqual({
      'features.default_mode_request_user_input': true,
    });

    const turnStart = requests.find((r) => r.method === 'turn/start');
    expect(turnStart).toBeDefined();
    expect(turnStart.params.input).toEqual([{ type: 'text', text: 'hello' }]);
    expect(turnStart.params.effort).toBe('high');

    await runner.dispose();
  });

  it('updateApprovalMode updates the local status snapshot immediately', async () => {
    const runner = new CodexAppServerRunner({
      kind: 'codex',
      sessionReader: createStubSessionReader(),
      sandbox: 'workspace-write',
      approvalPolicy: 'untrusted',
    });

    // No live thread/connection yet: the method must still update the local
    // snapshot so /status reflects the saved config right away, and the next
    // thread/start/resume will use these values.
    await runner.updateApprovalMode({
      approvalPolicy: 'never',
      sandbox: 'danger-full-access',
    });

    const info = runner.getStatusInfo();
    expect(info.extras?.sandbox).toBe('danger-full-access');
    expect(info.extras?.approvalPolicy).toBe('never');

    await runner.dispose();
  });

  it('partial updateApprovalMode settings compose into the local status snapshot', async () => {
    const runner = new CodexAppServerRunner({
      kind: 'codex',
      sessionReader: createStubSessionReader(),
      sandbox: 'workspace-write',
      approvalPolicy: 'untrusted',
    });

    // 每次只传一个字段时，另一个字段不能被重置；两次部分更新最终应同时生效。
    await runner.updateApprovalMode({ sandbox: 'read-only' });
    await runner.updateApprovalMode({ approvalPolicy: 'on-request' });

    expect(runner.getStatusInfo().extras).toMatchObject({
      sandbox: 'read-only',
      approvalPolicy: 'on-request',
    });

    await runner.dispose();
  });

  it('streams interleaved items in real chronology (translator → reducer contract)', async () => {
    const cwd = join(tmpDir, 'workspace');
    mkdirSync(cwd, { recursive: true });
    const runner = new CodexAppServerRunner({
      kind: 'codex',
      sessionReader: createStubSessionReader(),
      binary: process.execPath,
      appServerArgs: [FAKE_SERVER, join(FIXTURES, 'interleaved-turn.json')],
      model: 'deepseek-v4-flash',
      modelProvider: 'deepseek',
    });

    const events: AgentEvent[] = [];
    for await (const event of runner.run('hello', { cwd })) {
      events.push(event);
    }

    const diffs = events.filter((e) => e.type === 'turn_diff') as TurnDiffEvent[];
    // 问题一契约：每个 turn_diff 快照必须带 itemId + 接收时间戳
    for (const d of diffs) {
      expect(d.itemId).toBeTruthy();
      expect(d.timestamp).toBeTruthy();
    }

    // 真实时序：reasoning1 → text1 → reasoning2 → command → text2
    const firstSeen: string[] = [];
    for (const d of events.filter(
      (e): e is TurnDiffEvent | Extract<AgentEvent, { type: 'final_answer' }> =>
        e.type === 'turn_diff' || e.type === 'final_answer',
    )) {
      if (d.itemId !== undefined && !firstSeen.includes(d.itemId)) firstSeen.push(d.itemId);
    }
    expect(firstSeen).toEqual(['item-r1', 'item-1', 'item-r2', 'item-c1', 'item-2']);

    // 归约到 RunState：进度块保持真实时序，最终回答单独保存且不受进度裁剪。
    let state = createInitialRunState('run-interleave-e2e');
    for (const event of events) {
      if (event.type === 'turn_diff' || event.type === 'final_answer') {
        state = reduceRunState(state, event);
      }
    }
    expect(state.blocks.map((b) => b.kind)).toEqual(['thinking', 'thinking', 'tool']);
    expect(state.finalAnswer?.content).toBe('Done.');
    const thinking = state.blocks.filter((b) => b.kind === 'thinking');
    expect(thinking[0].itemId).toBe('item-r1');
    expect(thinking[0].active).toBe(false);
    expect(thinking[1].itemId).toBe('item-r2');
    expect(thinking[1].active).toBe(false); // item/completed 权威完成
    expect(thinking[1].completedAt).toBeTruthy();
    const tool = state.blocks.find((b) => b.kind === 'tool');
    expect(tool?.kind === 'tool' ? tool.tool.id : undefined).toBe('item-c1');
    expect(tool?.kind === 'tool' ? tool.tool.status : undefined).toBe('ok');
    expect(tool?.kind === 'tool' ? tool.tool.completedAt : undefined).toBeTruthy();

    await runner.dispose();
  });

  it('respawns the app-server process after the child is killed externally', async () => {
    // 验证行为：app-server 子进程被外部误杀（如 SIGKILL）后，下一次 run 必须
    // 自动拉起新进程并正常完成，而不是复用死连接或永久失败。
    const cwd = join(tmpDir, 'workspace');
    mkdirSync(cwd, { recursive: true });
    const pidFile = join(tmpDir, 'server.pid');
    const wrapper = join(tmpDir, 'fake-server.sh');
    writeFileSync(
      wrapper,
      `#!/bin/sh\necho $$ > "${pidFile}"\nexec "${process.execPath}" "${FAKE_SERVER}" "${join(FIXTURES, 'normal-turn.json')}"\n`,
    );
    chmodSync(wrapper, 0o755);
    const runner = new CodexAppServerRunner({
      kind: 'codex',
      sessionReader: createStubSessionReader(),
      binary: wrapper,
      model: 'deepseek-v4-flash',
      modelProvider: 'deepseek',
    });

    const runOnce = async (): Promise<void> => {
      const events: AgentEvent[] = [];
      for await (const event of runner.run('hello', { cwd })) {
        events.push(event);
      }
      const result = events.find((e) => e.type === 'result') as
        (AgentEvent & { subtype: string }) | undefined;
      expect(result).toBeDefined();
      expect(result?.subtype).toBe('success');
    };

    await runOnce();
    const firstPid = Number(readFileSync(pidFile, 'utf8').trim());
    expect(firstPid).toBeGreaterThan(0);

    // 模拟外部误杀：SIGKILL app-server 子进程。win32 上 pid 可能恰在退出
    // 中（TerminateProcess 竞态 EPERM/ESRCH），杀死失败不影响「已死」语义。
    try {
      process.kill(firstPid, 'SIGKILL');
    } catch {
      /* already gone */
    }

    // 等旧进程真正退出（transport exit 事件触发、连接槽清理完成）
    const deadline = Date.now() + 5000;
    let oldProcessGone = false;
    while (Date.now() < deadline) {
      try {
        process.kill(firstPid, 0);
      } catch {
        oldProcessGone = true;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(oldProcessGone).toBe(true);

    // 下一次 run 必须自动拉起新进程并成功
    await runOnce();
    const secondPid = Number(readFileSync(pidFile, 'utf8').trim());
    expect(secondPid).toBeGreaterThan(0);
    expect(secondPid).not.toBe(firstPid);

    await runner.dispose();
  });

  it('respawns and resumes by sessionId when the app-server crashes during turn setup', async () => {
    // 验证行为：app-server 进程在 setup（thread/resume→turn/start）期间自身
    // 异常退出时，runner 必须自动重拉进程并重试一次，且按 sessionId resume
    // 继续处理——而不是把该用户消息直接判失败。
    const cwd = join(tmpDir, 'workspace');
    mkdirSync(cwd, { recursive: true });
    const pidFile = join(tmpDir, 'server.pid');
    const spawnCountFile = join(tmpDir, 'spawn-count');
    // 第一个进程在收到 initialize 之后的任何请求时直接崩溃（模拟自身异常退出）
    const crashServer = join(tmpDir, 'crash-server.mjs');
    writeFileSync(
      crashServer,
      `import { createInterface } from 'node:readline';\nconst rl = createInterface({ input: process.stdin });\nrl.on('line', (line) => {\n  const msg = JSON.parse(line);\n  if (msg.method === 'initialize') {\n    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { userAgent: 'codex-cli/0.147.0', codexHome: '/home/user/.codex', platformFamily: 'unix', platformOs: 'macos' } }) + '\\n');\n  } else {\n    process.exit(1);\n  }\n});\n`,
    );
    const wrapper = join(tmpDir, 'crash-once.sh');
    writeFileSync(
      wrapper,
      `#!/bin/sh\necho $$ > "${pidFile}"\nif [ ! -f "${spawnCountFile}" ]; then printf '0\\n' > "${spawnCountFile}"; fi\nn=$(cat "${spawnCountFile}")\nn=$((n+1))\nprintf '%s\\n' "$n" > "${spawnCountFile}"\nif [ "$n" -eq 1 ]; then exec "${process.execPath}" "${crashServer}"; else exec "${process.execPath}" "${FAKE_SERVER}" "${join(FIXTURES, 'resume-turn.json')}"; fi\n`,
    );
    chmodSync(wrapper, 0o755);

    const runner = new CodexAppServerRunner({
      kind: 'codex',
      sessionReader: createStubSessionReader(),
      binary: wrapper,
      model: 'deepseek-v4-flash',
      modelProvider: 'deepseek',
    });

    const events: AgentEvent[] = [];
    for await (const event of runner.run('hello', { cwd, sessionId: 'th-aaa-111' })) {
      events.push(event);
    }

    const textEvents = events.filter(
      (e) => (e.type === 'turn_diff' && 'text' in e) || e.type === 'final_answer',
    ) as Array<{ text: string }>;
    expect(textEvents.at(-1)?.text).toBe('Hello, world!');
    const result = events.find((e) => e.type === 'result') as
      (AgentEvent & { subtype: string }) | undefined;
    expect(result).toBeDefined();
    expect(result?.subtype).toBe('success');

    // 第一次 spawn 在 setup 期间崩溃，第二次自动重拉成功 → 共 spawn 两次
    expect(Number(readFileSync(spawnCountFile, 'utf8').trim())).toBe(2);

    await runner.dispose();
  });

  it('excludes full-history hydration on thread/resume for an existing session', async () => {
    // 长会话的 thread/resume 默认回吐全量 thread.turns：响应是一行可达 10MB+
    // 的 JSON，超过 transport 的 10MB 单行上限后连接被判 parse_error，run 以
    // "transport closed" 失败且重拉进程重试仍会复现。桥不消费 thread.turns，
    // 必须显式 excludeTurns，历史改由 thread/turns/list 等分页接口按需读取。
    const cwd = join(tmpDir, 'workspace');
    mkdirSync(cwd, { recursive: true });
    const requestLog = join(tmpDir, 'resume-requests.jsonl');
    const wrapper = join(tmpDir, 'resume-fake-server.sh');
    writeFileSync(
      wrapper,
      `#!/bin/sh\nexport FAKE_SERVER_LOG="${requestLog}"\nexec "${process.execPath}" "${FAKE_SERVER}" "${join(FIXTURES, 'resume-turn.json')}"\n`,
    );
    chmodSync(wrapper, 0o755);
    const runner = new CodexAppServerRunner({
      kind: 'codex',
      sessionReader: createStubSessionReader(),
      binary: wrapper,
      model: 'deepseek-v4-flash',
      modelProvider: 'deepseek',
    });

    const events: AgentEvent[] = [];
    for await (const event of runner.run('hello', { cwd, sessionId: 'th-aaa-111' })) {
      events.push(event);
    }

    const result = events.find((e) => e.type === 'result') as
      (AgentEvent & { subtype: string }) | undefined;
    expect(result?.subtype).toBe('success');

    const requests = readFileSync(requestLog, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l))
      .filter((l) => l.method);
    const resume = requests.find((r) => r.method === 'thread/resume') as
      { params: { threadId: string; excludeTurns?: boolean; config?: unknown } } | undefined;
    expect(resume?.params.threadId).toBe('th-aaa-111');
    expect(resume?.params.excludeTurns).toBe(true);
    expect(resume?.params.config).toEqual({
      'features.default_mode_request_user_input': true,
    });

    await runner.dispose();
  });

  it('anchors the session-key assumption: thread.id is the session key (main thread: session_meta.session_id === thread.id)', async () => {
    // 验证行为：写回 store / result 事件的 session 键取自
    // thread/start 响应的 thread.id（turn/started 通知同值）。该链路依赖主线程
    // 假设 thread.id === session_meta.session_id（session reader 按
    // session_meta.session_id 定位文件）；forked/subagent 场景二者会分叉
    // （openai/codex#29327、openclaw#80136），但桥只把主线程会话作为顶层会话。
    // 本 fixture 特意让 id === sessionId，模拟真实主线程形状并锚定该假设。
    const cwd = join(tmpDir, 'workspace');
    mkdirSync(cwd, { recursive: true });
    const runner = new CodexAppServerRunner({
      kind: 'codex',
      sessionReader: createStubSessionReader(),
      binary: process.execPath,
      appServerArgs: [FAKE_SERVER, join(FIXTURES, 'session-key-anchor.json')],
      model: 'deepseek-v4-flash',
      modelProvider: 'deepseek',
    });

    const events: AgentEvent[] = [];
    for await (const event of runner.run('hello', { cwd })) {
      events.push(event);
    }

    const result = events.find((e) => e.type === 'result') as
      (AgentEvent & { session_id?: string }) | undefined;
    expect(result).toBeDefined();
    expect(result?.session_id).toBe('th-main-001');

    await runner.dispose();
  });

  it('keeps sub-agent thread notifications out of the top-level turn (session key, body, usage)', async () => {
    // 验证行为：codex app-server 把 multi-agent v2 子 agent 线程的通知复用同一条
    // stdio 连接（实测：一次 run 内收到 4 个不同 threadId 的
    // turn/started）。子线程通知必须被线程归属闸门挡在本轮之外，否则：
    //   1. 子线程 turn/started 覆盖本轮 threadId → turn_started 写回把子线程 id
    //      存成顶层会话指针，冷连接 thread/resume 报 "cannot resume an unloaded
    //      multi-agent v2 sub-agent"（后果：会话无法恢复，/restart 也无效）；
    //   2. 子线程 turn/completed 提前结束本轮 run，本轮正文丢失；
    //   3. 子线程 tokenUsage 串进本轮 usage。
    // fixture 特意把子 agent 的 turn/completed 排在主线程收尾之前，复现当时的
    // 引爆顺序。
    const cwd = join(tmpDir, 'workspace');
    mkdirSync(cwd, { recursive: true });
    const runner = new CodexAppServerRunner({
      kind: 'codex',
      sessionReader: createStubSessionReader(),
      binary: process.execPath,
      appServerArgs: [FAKE_SERVER, join(FIXTURES, 'subagent-thread-turn.json')],
      model: 'deepseek-v4-flash',
      modelProvider: 'deepseek',
    });

    const events: AgentEvent[] = [];
    for await (const event of runner.run('hello', { cwd })) {
      events.push(event);
    }

    // 会话键：turn_started 与 result 都必须落在主线程上
    const turnStarted = events.find((e) => e.type === 'turn_started') as
      (AgentEvent & { threadId?: string }) | undefined;
    expect(turnStarted?.threadId).toBe('th-main-1');

    const results = events.filter((e) => e.type === 'result') as Array<
      AgentEvent & { subtype?: string; session_id?: string; usage?: { context_limit?: number } }
    >;
    expect(results).toHaveLength(1);
    expect(results[0].subtype).toBe('success');
    expect(results[0].session_id).toBe('th-main-1');

    // 本轮正文完整：run 没有被子线程的 turn/completed 提前收场
    const textEvents = events.filter(
      (e) => (e.type === 'turn_diff' && 'text' in e) || e.type === 'final_answer',
    ) as Array<{ text: string }>;
    expect(textEvents.at(-1)?.text).toBe('main done');

    // 子 agent 的内容、线程 id、token 用量都不许出现在本轮事件里
    const serialized = JSON.stringify(events);
    expect(serialized).not.toContain('SUBAGENT-CHATTER');
    expect(serialized).not.toContain('th-subagent-1');
    expect(results[0].usage?.context_limit).toBe(200000);

    await runner.dispose();
  });

  it('reports the newly created thread id when turn/start fails after thread/start', async () => {
    // 验证行为：thread/start 成功、turn/start 失败时，error result 的 session_id
    // 必须带上新线程 id（而非 opts.sessionId ?? ''），否则下一条消息会再开一个
    // 孤儿线程。回归锚点：catch 曾用 opts.sessionId ?? ''，新线程 id 丢失。
    const cwd = join(tmpDir, 'workspace');
    mkdirSync(cwd, { recursive: true });
    const runner = new CodexAppServerRunner({
      kind: 'codex',
      sessionReader: createStubSessionReader(),
      binary: process.execPath,
      appServerArgs: [FAKE_SERVER, join(FIXTURES, 'turn-start-error.json')],
      model: 'deepseek-v4-flash',
      modelProvider: 'deepseek',
    });

    const events: AgentEvent[] = [];
    for await (const event of runner.run('hello', { cwd })) {
      events.push(event);
    }

    const result = events.find((e) => e.type === 'result') as
      (AgentEvent & { subtype?: string; session_id?: string; errorMessage?: string }) | undefined;
    expect(result).toBeDefined();
    expect(result?.subtype).toBe('error');
    expect(result?.session_id).toBe('th-new-1');
    expect(result?.errorMessage).toContain('thread not found');
    // setup 失败路径同样必须补 init（与 spawn 失败路径 spawning-runner 一致），
    // 否则 error result 被守卫丢弃，卡片只显示通用「输出流已结束」而非真实错误。
    const init = events.find((e) => e.type === 'system' && e.subtype === 'init') as
      (AgentEvent & { session_id?: string }) | undefined;
    expect(init).toBeDefined();
    expect(init?.session_id).toBe('th-new-1');

    await runner.dispose();
  });

  it('surfaces approval requests and responds via respondApproval', async () => {
    const cwd = join(tmpDir, 'workspace');
    mkdirSync(cwd, { recursive: true });
    const runner = new CodexAppServerRunner({
      kind: 'codex',
      sessionReader: createStubSessionReader(),
      binary: process.execPath,
      appServerArgs: [FAKE_SERVER, join(FIXTURES, 'command-approval.json')],
      model: 'deepseek-v4-flash',
      modelProvider: 'deepseek',
      sandbox: 'workspace-write',
      approvalPolicy: 'untrusted',
    });

    const events: AgentEvent[] = [];
    let approvalResponded = false;
    for await (const event of runner.run('do something', { cwd })) {
      events.push(event);
      if (event.type === 'approval_requested') {
        expect(event.kind).toBe('command');
        expect(event.view.command).toBe('rm -rf /tmp/test');
        await runner.respondApproval(event.requestId, { action: 'accept' });
        approvalResponded = true;
      }
    }

    expect(approvalResponded).toBe(true);
    const result = events.find((e) => e.type === 'result') as
      (AgentEvent & { subtype: string }) | undefined;
    expect(result).toBeDefined();
    expect(result?.subtype).toBe('success');

    await runner.dispose();
  });

  it('test_anchor_request_user_input_answers_map_back_to_question_ids', async () => {
    // AskUserQuestion：用户答案以 {问题文本: 值} 回传，runner 必须按问题 id
    // 回编为 {answers:{id:{answers:[值]}}}，否则 codex 服务端无法关联答案
    // （cc-connect 同款 question text → id 映射）。
    const cwd = join(tmpDir, 'workspace');
    mkdirSync(cwd, { recursive: true });
    const requestLog = join(tmpDir, 'requests.jsonl');
    const wrapper = join(tmpDir, 'fake-server.sh');
    writeFileSync(
      wrapper,
      `#!/bin/sh\nexport FAKE_SERVER_LOG="${requestLog}"\nexec "${process.execPath}" "${FAKE_SERVER}" "${join(FIXTURES, 'question-request.jsonl')}"\n`,
    );
    chmodSync(wrapper, 0o755);
    const runner = new CodexAppServerRunner({
      kind: 'codex',
      sessionReader: createStubSessionReader(),
      binary: wrapper,
      model: 'deepseek-v4-flash',
      modelProvider: 'deepseek',
      sandbox: 'workspace-write',
      approvalPolicy: 'untrusted',
    });

    const events: AgentEvent[] = [];
    let questionSeen = false;
    for await (const event of runner.run('ask me', { cwd })) {
      events.push(event);
      if (event.type === 'approval_requested' && event.kind === 'question') {
        questionSeen = true;
        expect(event.view.questions).toHaveLength(2);
        // 自由文本题：options null → 空数组（卡片渲染为输入题）
        expect(event.view.questions?.[1]?.options).toEqual([]);
        await runner.respondApproval(event.requestId, {
          action: 'answer',
          answers: {
            'Which database?': 'PostgreSQL',
            'Commit message': 'feat: ask-user-question',
          },
          // Codex user_note：选项之外补充说明，回编为 "user_note: <text>" 条目
          // （live 验证：deepseek-v4-flash 明确理解并遵守该格式）。
          notes: { 'Which database?': '先验证 PostgreSQL 17 兼容性' },
        });
      }
    }

    expect(questionSeen).toBe(true);
    expect(events.some((e) => e.type === 'result')).toBe(true);

    const responses = readFileSync(requestLog, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l))
      .filter((l) => l.response);
    const questionResponse = responses.find((l) => l.response.id === 1);
    expect(questionResponse).toBeDefined();
    expect(questionResponse.response.result).toEqual({
      answers: {
        db: { answers: ['PostgreSQL', 'user_note: 先验证 PostgreSQL 17 兼容性'] },
        msg: { answers: ['feat: ask-user-question'] },
      },
    });

    await runner.dispose();
  });

  it('test_anchor_request_user_input_decline_returns_empty_answers', async () => {
    // 跳过/拒绝：返回空 answers（Codex 视为 unanswered，turn 继续），
    // 不能回空行为以外的值（cc-connect deny 同款语义）。
    const cwd = join(tmpDir, 'workspace');
    mkdirSync(cwd, { recursive: true });
    const requestLog = join(tmpDir, 'requests.jsonl');
    const wrapper = join(tmpDir, 'fake-server.sh');
    writeFileSync(
      wrapper,
      `#!/bin/sh\nexport FAKE_SERVER_LOG="${requestLog}"\nexec "${process.execPath}" "${FAKE_SERVER}" "${join(FIXTURES, 'question-request.jsonl')}"\n`,
    );
    chmodSync(wrapper, 0o755);
    const runner = new CodexAppServerRunner({
      kind: 'codex',
      sessionReader: createStubSessionReader(),
      binary: wrapper,
      model: 'deepseek-v4-flash',
      modelProvider: 'deepseek',
      sandbox: 'workspace-write',
      approvalPolicy: 'untrusted',
    });

    for await (const event of runner.run('ask me', { cwd })) {
      if (event.type === 'approval_requested' && event.kind === 'question') {
        await runner.respondApproval(event.requestId, { action: 'decline' });
      }
    }

    const responses = readFileSync(requestLog, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l))
      .filter((l) => l.response);
    const questionResponse = responses.find((l) => l.response.id === 1);
    expect(questionResponse).toBeDefined();
    expect(questionResponse.response.result).toEqual({ answers: {} });

    await runner.dispose();
  });

  it('test_anchor_approval_respond_sends_amendment_decision_with_payload', async () => {
    // 验证行为：对 acceptWithExecpolicyAmendment 决策，runner 必须把协议对象
    // 决策（含 execpolicy_amendment payload）原样发回服务端——这是真实命令审批
    // 的「允许并记住命令」能力，硬编码决策空间时无法表达。
    // 缺失后果：服务端列出的 acceptWithExecpolicyAmendment 无法被响应，
    // 只能退化为普通 accept，会话内重复审批无法被记忆规则消除。
    // 依据：codex app-server 抓包（availableDecisions 含
    // {"acceptWithExecpolicyAmendment":{"execpolicy_amendment":[...]}}）。
    const cwd = join(tmpDir, 'workspace');
    mkdirSync(cwd, { recursive: true });
    const requestLog = join(tmpDir, 'requests.jsonl');
    const wrapper = join(tmpDir, 'fake-server.sh');
    writeFileSync(
      wrapper,
      `#!/bin/sh\nexport FAKE_SERVER_LOG="${requestLog}"\nexec "${process.execPath}" "${FAKE_SERVER}" "${join(FIXTURES, 'command-approval.json')}"\n`,
    );
    chmodSync(wrapper, 0o755);
    const runner = new CodexAppServerRunner({
      kind: 'codex',
      sessionReader: createStubSessionReader(),
      binary: wrapper,
      model: 'deepseek-v4-flash',
      modelProvider: 'deepseek',
      sandbox: 'workspace-write',
      approvalPolicy: 'untrusted',
    });

    const events: AgentEvent[] = [];
    let amendmentResponded = false;
    for await (const event of runner.run('do something', { cwd })) {
      events.push(event);
      if (event.type === 'approval_requested') {
        await runner.respondApproval(event.requestId, {
          action: 'accept_with_execpolicy_amendment',
        });
        amendmentResponded = true;
      }
    }

    expect(amendmentResponded).toBe(true);
    const result = events.find((e) => e.type === 'result') as
      (AgentEvent & { subtype: string }) | undefined;
    expect(result).toBeDefined();
    expect(result?.subtype).toBe('success');

    const responses = readFileSync(requestLog, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l))
      .filter((l) => l.response);
    const approvalResponse = responses.find((l) => l.response.id === 1);
    expect(approvalResponse).toBeDefined();
    expect(approvalResponse.response.result).toEqual({
      decision: {
        acceptWithExecpolicyAmendment: { execpolicy_amendment: ['rm', '/tmp/test'] },
      },
    });

    await runner.dispose();
  });

  it('test_anchor_file_approval_fixture_surfaces_real_changes_end_to_end', async () => {
    // 验证行为：真实协议形状的 fixture（item/started 的 fileChange item 携带
    // changes[]，审批请求 grantRoot/reason 均为 null）经 fake server 全链路后，
    // approval_requested 事件的 view.fileChanges 必须包含真实 path/kind/diff。
    // 缺失后果：集成层退回旧 fixture（grantRoot 非空）会掩盖真实协议下卡片无
    // 文件信息的缺陷（用户只看到「📄 文件变更审批」标题）。
    // 依据：真实 codex app-server 抓包（item/started 先于审批，itemId 关联）。
    const cwd = join(tmpDir, 'workspace');
    mkdirSync(cwd, { recursive: true });
    const runner = new CodexAppServerRunner({
      kind: 'codex',
      sessionReader: createStubSessionReader(),
      binary: process.execPath,
      appServerArgs: [FAKE_SERVER, join(FIXTURES, 'file-approval.json')],
      model: 'deepseek-v4-flash',
      modelProvider: 'deepseek',
      sandbox: 'workspace-write',
      approvalPolicy: 'untrusted',
    });

    const events: AgentEvent[] = [];
    let approvalSeen = false;
    for await (const event of runner.run('do something', { cwd })) {
      events.push(event);
      if (event.type === 'approval_requested') {
        approvalSeen = true;
        expect(event.kind).toBe('file');
        expect(event.view.fileChanges).toEqual([
          {
            path: '/home/user/project/src/main.ts',
            kind: 'update',
            diff: '@@ -1 +1,2 @@\n hello\n+hello\n',
          },
        ]);
        await runner.respondApproval(event.requestId, { action: 'accept' });
      }
    }

    expect(approvalSeen).toBe(true);
    const result = events.find((e) => e.type === 'result') as
      (AgentEvent & { subtype: string }) | undefined;
    expect(result).toBeDefined();
    expect(result?.subtype).toBe('success');

    await runner.dispose();
  });

  it('turns an error notification into an error result', async () => {
    const cwd = join(tmpDir, 'workspace');
    mkdirSync(cwd, { recursive: true });
    const runner = new CodexAppServerRunner({
      kind: 'codex',
      sessionReader: createStubSessionReader(),
      binary: process.execPath,
      appServerArgs: [FAKE_SERVER, join(FIXTURES, 'error-sequence.json')],
      model: 'deepseek-v4-flash',
      modelProvider: 'deepseek',
    });

    const events: AgentEvent[] = [];
    for await (const event of runner.run('trigger error', { cwd })) {
      events.push(event);
    }

    const result = events.find((e) => e.type === 'result') as
      (AgentEvent & { subtype: string; errorMessage?: string; session_id?: string }) | undefined;
    expect(result).toBeDefined();
    expect(result?.subtype).toBe('error');
    expect(result?.errorMessage).toBe('Something went wrong');
    // 协议 error 通知路径：init 仍必须先于 result，且携带同一 threadId。
    const init = events.find((e) => e.type === 'system' && e.subtype === 'init') as
      (AgentEvent & { session_id?: string }) | undefined;
    expect(init).toBeDefined();
    expect(init?.session_id).toBe(result?.session_id);
    const initIdx = events.findIndex((e) => e.type === 'system' && e.subtype === 'init');
    const resultIdx = events.findIndex((e) => e.type === 'result');
    expect(resultIdx).toBeGreaterThan(initIdx);

    await runner.dispose();
  });

  it('reports status extras reflecting the configured sandbox and approval policy', () => {
    const runner = new CodexAppServerRunner({
      kind: 'codex',
      sessionReader: createStubSessionReader(),
      binary: process.execPath,
      appServerArgs: [FAKE_SERVER, join(FIXTURES, 'normal-turn.json')],
      sandbox: 'workspace-write',
      approvalPolicy: 'untrusted',
    });

    const info = runner.getStatusInfo();
    expect(info.extras).toEqual({
      mode: 'app-server',
      sandbox: 'workspace-write',
      approvalPolicy: 'untrusted',
    });
  });

  it('runs a compact operation to completion via thread/compact/start', async () => {
    const cwd = join(tmpDir, 'workspace');
    mkdirSync(cwd, { recursive: true });
    const requestLog = join(tmpDir, 'compact-requests.jsonl');
    const wrapper = join(tmpDir, 'compact-fake-server.sh');
    writeFileSync(
      wrapper,
      `#!/bin/sh\nexport FAKE_SERVER_LOG="${requestLog}"\nexec "${process.execPath}" "${FAKE_SERVER}" "${join(FIXTURES, 'compact-turn.json')}"\n`,
    );
    chmodSync(wrapper, 0o755);
    const runner = new CodexAppServerRunner({
      kind: 'codex',
      sessionReader: createStubSessionReader(),
      binary: wrapper,
      model: 'deepseek-v4-flash',
      modelProvider: 'deepseek',
    });

    const events: AgentEvent[] = [];
    for await (const event of runner.runCompact('', {
      cwd,
      sessionId: 'th-aaa-999',
    })) {
      events.push(event);
    }

    const result = events.find((e) => e.type === 'result') as
      (AgentEvent & { subtype: string }) | undefined;
    expect(result).toBeDefined();
    expect(result?.subtype).toBe('success');

    // 冷连接回归：真实 codex app-server 对未加载的线程
    // 直接 thread/compact/start 返回 -32600 "thread not found"。runner 必须先
    // thread/resume 把线程载入内存再压缩——断言请求顺序。
    const requests = readFileSync(requestLog, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l))
      .filter((l) => l.method);
    const resumeIndex = requests.findIndex((r) => r.method === 'thread/resume');
    const compactIndex = requests.findIndex((r) => r.method === 'thread/compact/start');
    expect(resumeIndex).toBeGreaterThanOrEqual(0);
    expect(compactIndex).toBeGreaterThan(resumeIndex);
    const resumeParams = (
      requests[resumeIndex] as {
        params: { threadId: string; excludeTurns?: boolean; config?: unknown };
      }
    ).params;
    expect(resumeParams.threadId).toBe('th-aaa-999');
    // 长会话的 thread/resume 默认做 full-history hydration，响应是一行可达
    // 10MB+ 的 JSON，撞 transport 的 10MB 单行上限后连接被判 parse_error。
    // 桥不消费 thread.turns，必须显式排除全量历史；历史改走分页接口。
    expect(resumeParams.excludeTurns).toBe(true);
    // resume 路径同样下发 feature override，冷连接恢复后 request_user_input 仍可用
    expect(resumeParams.config).toEqual({
      'features.default_mode_request_user_input': true,
    });

    await runner.dispose();
  });

  it('test_anchor_permissions_approval_decline_returns_empty_grants', async () => {
    // 验证行为：权限审批点「拒绝」时，runner 必须返回空授权
    // （fileSystem.entries=[] + network.enabled=false），而不是把用户已勾选的
    // 条目作为授予发回服务端。
    // 缺失后果：用户勾选若干权限后点「❌ 拒绝」，服务端实际收到的是「授予所选
    // 权限」，拒绝形同虚设。
    const cwd = join(tmpDir, 'workspace');
    mkdirSync(cwd, { recursive: true });
    const requestLog = join(tmpDir, 'perm-requests.jsonl');
    const wrapper = join(tmpDir, 'perm-fake-server.sh');
    writeFileSync(
      wrapper,
      `#!/bin/sh\nexport FAKE_SERVER_LOG="${requestLog}"\nexec "${process.execPath}" "${FAKE_SERVER}" "${join(FIXTURES, 'permissions-approval.json')}"\n`,
    );
    chmodSync(wrapper, 0o755);
    const runner = new CodexAppServerRunner({
      kind: 'codex',
      sessionReader: createStubSessionReader(),
      binary: wrapper,
      model: 'deepseek-v4-flash',
      modelProvider: 'deepseek',
      sandbox: 'workspace-write',
      approvalPolicy: 'on-request',
    });

    const events: AgentEvent[] = [];
    let declined = false;
    for await (const event of runner.run('do something', { cwd })) {
      events.push(event);
      if (event.type === 'approval_requested') {
        // 先模拟用户勾选了权限（view 内 selected=true），再点「拒绝」——
        // 修复前 decline 会把勾选项原样授权返回。
        const view = event.view;
        for (const item of view.permissions?.items ?? []) {
          item.selected = true;
        }
        await runner.respondApproval(event.requestId, { action: 'decline' });
        declined = true;
      }
    }

    expect(declined).toBe(true);
    const result = events.find((e) => e.type === 'result') as
      (AgentEvent & { subtype: string }) | undefined;
    expect(result).toBeDefined();
    expect(result?.subtype).toBe('success');

    const responses = readFileSync(requestLog, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l))
      .filter((l) => l.response);
    const approvalResponse = responses.find(
      (l) => l.response && l.response.id === 1 && l.response.result,
    );
    expect(approvalResponse).toBeDefined();
    const granted = approvalResponse.response.result as {
      permissions: {
        fileSystem: { entries: unknown[] };
        network: { enabled: boolean };
      };
      scope?: 'turn' | 'session';
    };
    expect(granted.permissions.fileSystem.entries).toEqual([]);
    expect(granted.permissions.network.enabled).toBe(false);
    expect(granted.scope ?? 'turn').toBe('turn');

    await runner.dispose();
  });

  it('test_anchor_permissions_approval_accept_grants_selected_items', async () => {
    // 对照组：accept 仍然授予用户勾选的条目（decline 才清空）。
    const cwd = join(tmpDir, 'workspace');
    mkdirSync(cwd, { recursive: true });
    const requestLog = join(tmpDir, 'perm-accept-requests.jsonl');
    const wrapper = join(tmpDir, 'perm-accept-fake-server.sh');
    writeFileSync(
      wrapper,
      `#!/bin/sh\nexport FAKE_SERVER_LOG="${requestLog}"\nexec "${process.execPath}" "${FAKE_SERVER}" "${join(FIXTURES, 'permissions-approval.json')}"\n`,
    );
    chmodSync(wrapper, 0o755);
    const runner = new CodexAppServerRunner({
      kind: 'codex',
      sessionReader: createStubSessionReader(),
      binary: wrapper,
      model: 'deepseek-v4-flash',
      modelProvider: 'deepseek',
      sandbox: 'workspace-write',
      approvalPolicy: 'on-request',
    });

    for await (const event of runner.run('do something', { cwd })) {
      if (event.type === 'approval_requested') {
        const view = event.view;
        // 勾选写路径权限后 accept：修复必须保留"勾选即授予"语义，只有
        // decline/cancel 才清空。
        const writeItem = view.permissions?.items?.find((i) => i.id.startsWith('fs-write:'));
        if (writeItem) writeItem.selected = true;
        await runner.respondApproval(event.requestId, { action: 'accept' });
      }
    }

    const responses = readFileSync(requestLog, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l))
      .filter((l) => l.response);
    const approvalResponse = responses.find(
      (l) => l.response && l.response.id === 1 && l.response.result,
    );
    expect(approvalResponse).toBeDefined();
    const granted = approvalResponse.response.result as {
      permissions: {
        fileSystem: { entries: unknown[] };
        network: { enabled: boolean };
      };
    };
    expect(granted.permissions.fileSystem.entries).toEqual([
      { path: '/home/user/project/src', access: 'write' },
    ]);
    expect(granted.permissions.network.enabled).toBe(false);

    await runner.dispose();
  });

  it('stop during an in-flight turn emits interrupted subtype, not error', async () => {
    // /stop（或审批超时的 interruptTurn 兜底）走 runner.stop() → forceFinish。
    // 兜底 result 必须是 interrupted 语义，不得归因于 Agent 报错。
    const cwd = join(tmpDir, 'workspace');
    mkdirSync(cwd, { recursive: true });
    const runner = new CodexAppServerRunner({
      kind: 'codex',
      sessionReader: createStubSessionReader(),
      binary: process.execPath,
      appServerArgs: [FAKE_SERVER, join(FIXTURES, 'hang-turn.json')],
      model: 'deepseek-v4-flash',
      modelProvider: 'deepseek',
    });

    const events: AgentEvent[] = [];
    const runPromise = (async () => {
      for await (const event of runner.run('hello', { cwd })) {
        events.push(event);
      }
    })();

    // 等 turn setup 完成（synthetic init 已产出）再 stop，避免与 setup 竞态。
    // 走共享 waitFor：固定 1s 轮询预算在 vitest 多 worker 并行下会被 spawn
    // 抖动吃穿，失败点在 stop() 之前（与 opencode/kimi 同类 flake）。
    const initEmitted = await waitFor(() => events.some((e) => e.type === 'system'), 5000);
    expect(initEmitted).toBe(true);

    await runner.stop();
    await runPromise;

    const result = events.find((e) => e.type === 'result') as
      (AgentEvent & { subtype: string; errorMessage?: string }) | undefined;
    expect(result).toBeDefined();
    expect(result?.subtype).toBe('interrupted');
    expect(result?.errorMessage).toBe('Codex app-server turn interrupted');

    await runner.dispose();
  });

  /**
   * 覆盖缺口：live thread 上的 config 热更新 / 不支持的 server request。
   * 全部经公开入口 run() + updateApprovalMode() / respondApproval() 触发，
   * 断言 fake app server 实际收到的协议帧（用户可见的 wire 结果）与 /status 快照。
   */
  describe('live thread 上的策略热更新与未知 server request（行为）', () => {
    const INIT_RESULT = {
      userAgent: 'codex-cli/0.147.0',
      codexHome: '/home/user/.codex',
      platformFamily: 'unix',
      platformOs: 'macos',
    };
    const THREAD_ID = 'th-aaa-333';

    function writeFixture(name: string, steps: unknown[]): string {
      const fixturePath = join(tmpDir, name);
      writeFileSync(fixturePath, steps.map((s) => JSON.stringify(s)).join('\n') + '\n');
      return fixturePath;
    }

    function wrapperFor(name: string, fixturePath: string, requestLog: string): string {
      const wrapper = join(tmpDir, name);
      writeFileSync(
        wrapper,
        `#!/bin/sh\nexport FAKE_SERVER_LOG="${requestLog}"\nexec "${process.execPath}" "${FAKE_SERVER}" "${fixturePath}"\n`,
      );
      chmodSync(wrapper, 0o755);
      return wrapper;
    }

    /** thread/start → turn/start → 审批暂停 → thread/settings/update → 收尾。 */
    function settingsUpdateFixture(): unknown[] {
      return [
        { request: { method: 'initialize' }, response: { result: INIT_RESULT } },
        { notification: { method: 'initialized', params: {} } },
        {
          request: { method: 'thread/start' },
          response: {
            result: {
              thread: {
                id: THREAD_ID,
                sessionId: 'sess-333',
                status: { type: 'idle' },
                cwd: '/home/user/project',
                preview: '',
                turns: [],
                createdAt: 1,
                updatedAt: 1,
                modelProvider: 'deepseek',
                cliVersion: '0.147.0',
                ephemeral: false,
              },
              cwd: '/home/user/project',
              model: 'deepseek-v4-flash',
              modelProvider: 'deepseek',
              approvalPolicy: 'untrusted',
            },
          },
        },
        {
          request: { method: 'turn/start' },
          response: {
            result: {
              turn: { id: 'tn-333', items: [], itemsView: 'notLoaded', status: 'inProgress' },
            },
          },
        },
        {
          notification: {
            method: 'turn/started',
            params: {
              threadId: THREAD_ID,
              turn: { id: 'tn-333', items: [], status: 'inProgress' },
            },
          },
        },
        {
          notification: {
            id: 1,
            method: 'item/commandExecution/requestApproval',
            params: {
              threadId: THREAD_ID,
              turnId: 'tn-333',
              itemId: 'item-2',
              startedAtMs: 1,
              command: 'rm -rf /tmp/test',
              cwd: '/home/user/project',
              reason: 'Delete temporary test directory',
              availableDecisions: ['accept', 'cancel'],
            },
          },
        },
        { request: { method: 'thread/settings/update' }, response: { result: {} } },
        {
          notification: {
            method: 'serverRequest/resolved',
            params: { threadId: THREAD_ID, requestId: 1 },
          },
        },
        {
          notification: {
            method: 'turn/completed',
            params: {
              threadId: THREAD_ID,
              turn: {
                id: 'tn-333',
                items: [
                  { type: 'agentMessage', id: 'item-3', text: 'done', phase: 'final_answer' },
                ],
                itemsView: 'summary',
                status: 'completed',
              },
            },
          },
        },
      ];
    }

    // SandboxMode → thread/settings/update.sandboxPolicy 的完整映射。
    it.each([
      ['read-only', { type: 'readOnly', networkAccess: false }],
      [
        'workspace-write',
        {
          type: 'workspaceWrite',
          writableRoots: [],
          networkAccess: false,
          excludeTmpdirEnvVar: false,
          excludeSlashTmp: false,
        },
      ],
      ['danger-full-access', { type: 'dangerFullAccess' }],
    ] as const)(
      'updateApprovalMode(%s) 在 live thread 上下发对应的 sandboxPolicy',
      async (mode, sandboxPolicy) => {
        const cwd = join(tmpDir, 'workspace');
        mkdirSync(cwd, { recursive: true });
        const requestLog = join(tmpDir, 'settings-requests.jsonl');
        const fixturePath = writeFixture('settings-update.json', settingsUpdateFixture());
        const wrapper = wrapperFor('settings-fake-server.sh', fixturePath, requestLog);

        const runner = new CodexAppServerRunner({
          kind: 'codex',
          sessionReader: createStubSessionReader(),
          binary: wrapper,
          sandbox: 'workspace-write',
          approvalPolicy: 'untrusted',
        });

        const events: AgentEvent[] = [];
        let updated = false;
        for await (const event of runner.run('hello', { cwd })) {
          events.push(event);
          if (event.type === 'approval_requested' && !updated) {
            updated = true;
            await runner.updateApprovalMode({ sandbox: mode, approvalPolicy: 'never' });
            await runner.respondApproval(event.requestId, { action: 'accept' });
          }
        }

        expect(updated).toBe(true);
        expect(events.some((e) => e.type === 'result')).toBe(true);
        // /status 立刻反映本地快照。
        expect(runner.getStatusInfo().extras).toMatchObject({
          sandbox: mode,
          approvalPolicy: 'never',
        });
        // 协议帧：thread/settings/update 必须带正确的 sandboxPolicy。
        const requests = readFileSync(requestLog, 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((l) => JSON.parse(l));
        const settings = requests.find((r) => r.method === 'thread/settings/update');
        expect(settings).toBeDefined();
        expect(settings.params).toEqual({
          threadId: THREAD_ID,
          approvalPolicy: 'never',
          sandboxPolicy,
        });

        await runner.dispose();
      },
    );

    it('accept 权限审批时按勾选条目授予 fsRead / fsWrite / network 三类权限', async () => {
      const cwd = join(tmpDir, 'workspace');
      mkdirSync(cwd, { recursive: true });
      const requestLog = join(tmpDir, 'perm-all-requests.jsonl');
      const wrapper = wrapperFor(
        'perm-all-fake-server.sh',
        join(FIXTURES, 'permissions-approval.json'),
        requestLog,
      );
      const runner = new CodexAppServerRunner({
        kind: 'codex',
        sessionReader: createStubSessionReader(),
        binary: wrapper,
        approvalPolicy: 'on-request',
      });

      let responded = false;
      for await (const event of runner.run('do something', { cwd })) {
        if (event.type === 'approval_requested' && event.kind === 'permissions') {
          // 全选：驱动 fsRead / fsWrite / network 三条分支（真实用户勾选行为）。
          for (const item of event.view.permissions?.items ?? []) item.selected = true;
          await runner.respondApproval(event.requestId, { action: 'accept' });
          responded = true;
        }
      }
      expect(responded).toBe(true);

      const responses = readFileSync(requestLog, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l))
        .filter((l) => l.response);
      const approvalResponse = responses.find((l) => l.response?.id === 1 && l.response.result);
      expect(approvalResponse).toBeDefined();
      expect(approvalResponse.response.result).toEqual({
        permissions: {
          fileSystem: {
            entries: [
              { path: '/home/user/project', access: 'read' },
              { path: '/home/user/project/src', access: 'write' },
            ],
          },
          network: { enabled: true },
        },
        scope: 'turn',
      });

      await runner.dispose();
    });

    it('未知 server request 被显式 METHOD_NOT_FOUND 拒绝，turn 不悬挂', async () => {
      const cwd = join(tmpDir, 'workspace');
      mkdirSync(cwd, { recursive: true });
      const requestLog = join(tmpDir, 'unknown-request.jsonl');
      const fixturePath = writeFixture('unknown-server-request.json', [
        { request: { method: 'initialize' }, response: { result: INIT_RESULT } },
        { notification: { method: 'initialized', params: {} } },
        {
          request: { method: 'thread/start' },
          response: {
            result: {
              thread: {
                id: 'th-aaa-555',
                sessionId: 'sess-555',
                status: { type: 'idle' },
                cwd: '/home/user/project',
                preview: '',
                turns: [],
                createdAt: 1,
                updatedAt: 1,
                modelProvider: 'deepseek',
                cliVersion: '0.147.0',
                ephemeral: false,
              },
              cwd: '/home/user/project',
              approvalPolicy: 'on-request',
            },
          },
        },
        {
          request: { method: 'turn/start' },
          response: {
            result: {
              turn: { id: 'tn-555', items: [], itemsView: 'notLoaded', status: 'inProgress' },
            },
          },
        },
        {
          notification: {
            method: 'turn/started',
            params: {
              threadId: 'th-aaa-555',
              turn: { id: 'tn-555', items: [], status: 'inProgress' },
            },
          },
        },
        {
          notification: {
            id: 7,
            method: 'applyPatchApproval',
            params: { threadId: 'th-aaa-555', turnId: 'tn-555', itemId: 'item-9', reason: 'patch' },
          },
        },
        {
          notification: {
            method: 'turn/completed',
            params: {
              threadId: 'th-aaa-555',
              turn: {
                id: 'tn-555',
                items: [
                  { type: 'agentMessage', id: 'item-9', text: 'done', phase: 'final_answer' },
                ],
                itemsView: 'summary',
                status: 'completed',
              },
            },
          },
        },
      ]);
      const wrapper = wrapperFor('unknown-request-server.sh', fixturePath, requestLog);
      const runner = new CodexAppServerRunner({
        kind: 'codex',
        sessionReader: createStubSessionReader(),
        binary: wrapper,
      });

      const events: AgentEvent[] = [];
      for await (const event of runner.run('hello', { cwd })) events.push(event);

      const result = events.find((e) => e.type === 'result') as
        (AgentEvent & { subtype: string }) | undefined;
      expect(result?.subtype).toBe('success');
      const responses = readFileSync(requestLog, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l))
        .filter((l) => l.response);
      const rejection = responses.find((l) => l.response?.id === 7);
      expect(rejection).toBeDefined();
      expect(rejection.response.error).toMatchObject({ code: -32601 });
      expect(rejection.response.error.message).toContain(
        'Unsupported server request: applyPatchApproval',
      );

      await runner.dispose();
    });
  });

  // `-c model_provider=…` 是进程级默认值；codex 0.166–0.167 在每次输入前拿它和
  // 线程保存的 provider 比对，不一致就整轮拒绝（modelProviderMismatch）。线程参数
  // 与进程默认值必须同源，否则消息在发起推理前就被拒。
  it('spawns codex with the selected provider pinned via -c', async () => {
    const cwd = join(tmpDir, 'workspace');
    mkdirSync(cwd, { recursive: true });
    const argvLog = join(tmpDir, 'spawn-argv.txt');
    const wrapper = writeArgvRecorderWrapper(tmpDir, argvLog);

    const runner = new CodexAppServerRunner({
      kind: 'codex',
      sessionReader: createStubSessionReader(),
      binary: wrapper,
      model: 'deepseek-v4.1-flash',
      modelProvider: 'opencode',
    });

    const events: AgentEvent[] = [];
    for await (const event of runner.run('hello', { cwd })) events.push(event);

    expect(readFileSync(argvLog, 'utf8').trim().split('\n')).toEqual([
      '-c',
      'model_provider="opencode"',
      'app-server',
      '--stdio',
    ]);
    const result = events.find((e) => e.type === 'result') as
      (AgentEvent & { subtype: string }) | undefined;
    expect(result?.subtype).toBe('success');

    await runner.dispose();
  });

  it('spawns codex without -c when no provider is selected', async () => {
    const cwd = join(tmpDir, 'workspace');
    mkdirSync(cwd, { recursive: true });
    const argvLog = join(tmpDir, 'spawn-argv.txt');
    const wrapper = writeArgvRecorderWrapper(tmpDir, argvLog);

    const runner = new CodexAppServerRunner({
      kind: 'codex',
      sessionReader: createStubSessionReader(),
      binary: wrapper,
      model: 'deepseek-v4.1-flash',
    });
    for await (const event of runner.run('hello', { cwd })) void event;

    expect(readFileSync(argvLog, 'utf8').trim().split('\n')).toEqual(['app-server', '--stdio']);

    await runner.dispose();
  });
});
