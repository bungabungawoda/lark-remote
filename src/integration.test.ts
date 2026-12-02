import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import yaml from 'yaml';
import { CommandRouter } from './router/index.js';
import { Bridge } from './bridge/index.js';
import { SessionStore } from './session/index.js';
import { InboundTurnAssembler } from './inbound/turn-assembler.js';
import { AppConfigSchema, loadConfig, setConfigValue } from './config/index.js';
import type { AppConfig } from './config/index.js';
import type { AgentEvent, Runner } from './runner/index.js';

import {
  createStubAgentRegistry,
  createStubConnector,
  createStubSessionReaderRegistry,
} from '../tests/lib/bridge-stubs.js';
import { ClaudeSessionReader } from './session/claude/index.js';
// Stub session reader for tests

// --- Stub helpers ---

interface CapturedSpawn {
  message: string;
  cwd: string;
  sessionId?: string;
}

function createCapturingRunner(events: AgentEvent[], capture: CapturedSpawn[]): Runner {
  return {
    isRunning: false,
    stop: async () => {},
    killOrphan: () => {},
    registerExitHandlers: () => {},
    run: async function* (message: string, opts: { cwd: string; sessionId?: string }) {
      capture.push({ message, cwd: opts.cwd, sessionId: opts.sessionId });
      for (const e of events) yield e;
    },
  };
}

function createCrashingRunner(error: Error): Runner {
  return {
    isRunning: false,
    stop: async () => {},
    killOrphan: () => {},
    registerExitHandlers: () => {},
    run: async function* () {
      throw error;
    },
  };
}

let tmpDir: string;
let workspaceFile: string;
let configFile: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lark-integration-'));
  workspaceFile = path.join(tmpDir, 'workspace.json');
  configFile = path.join(tmpDir, 'config.yaml');
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function buildConfig(overrides?: Partial<AppConfig>): AppConfig {
  return AppConfigSchema.parse({
    feishu: { appId: 'test', appSecret: 'test' },
    claude: {
      model: 'claude-opus-4-8',
      stopGraceMs: 5000,
    },
    ...overrides,
  });
}

function createRouter(opts: {
  runner: Runner;
  config?: Partial<AppConfig>;
  workspacePath?: string;
}) {
  const sessionStore = new SessionStore();
  const connector = createStubConnector();
  const config = buildConfig(opts.config);
  const bridge = new Bridge({
    agentRegistry: createStubAgentRegistry(opts.runner),
    sessionReaderRegistry: createStubSessionReaderRegistry(),
    connector,
    sessionStore,
    config,
  });
  const router = new CommandRouter({
    sessionStore,
    bridge,
    config,
    configPath: configFile,
    workspacePath: opts.workspacePath ?? workspaceFile,
    sessionReaderRegistry: createStubSessionReaderRegistry(),
  });
  return { router, bridge, sessionStore, connector, config };
}

const ctx = { userId: 'user1', chatId: 'chat1', messageId: 'msg1' };

// --- 端到端流程 ---

describe('端到端流程', () => {
  it('飞书发送 "hello" → 收到 claude 回复', async () => {
    const events: AgentEvent[] = [
      { type: 'system', subtype: 'init', session_id: 's1', cwd: tmpDir, model: 'opus' },
      { type: 'assistant', message: { content: [{ type: 'text', text: 'Hello from claude!' }] } },
      { type: 'result', subtype: 'success', session_id: 's1' },
    ];
    const capture: CapturedSpawn[] = [];
    const { router, sessionStore, connector } = createRouter({
      runner: createCapturingRunner(events, capture),
    });
    sessionStore.setCwd('user1', tmpDir);

    await router.handle('hello', ctx);

    // claude was invoked with the user's message
    expect(capture[0].message).toBe('hello');
    // The run card was sent via streaming (initial push + update pushes in _sent)
    expect(connector._sent.length).toBeGreaterThan(0);
    const finalCard = JSON.stringify(connector._cards.at(-1));
    expect(finalCard).toContain('Hello from claude!');
    expect(finalCard).toContain('success');
  });

  it('多轮 tool use 始终展示工具调用与正文（无输出配置）', async () => {
    const events: AgentEvent[] = [
      { type: 'system', subtype: 'init', session_id: 's1', cwd: tmpDir, model: 'opus' },
      {
        type: 'assistant',
        message: {
          content: [{ type: 'tool_use', id: 't1', name: 'Read', input: { file: 'a.txt' } }],
        },
      },
      {
        type: 'user',
        message: {
          content: [
            { type: 'tool_result', tool_use_id: 't1', content: 'file content', is_error: false },
          ],
        },
      },
      { type: 'assistant', message: { content: [{ type: 'text', text: 'done reading' }] } },
      { type: 'result', subtype: 'success', session_id: 's1' },
    ];

    const capture: CapturedSpawn[] = [];
    const { router, sessionStore, connector } = createRouter({
      runner: createCapturingRunner(events, capture),
    });
    sessionStore.setCwd('user1', tmpDir);
    await router.handle('read the file', ctx);
    const cardText = JSON.stringify(connector._cards.at(-1));
    expect(cardText).toContain('Read');
    expect(cardText).toContain('done reading');
  });

  it('/new 后新对话不包含旧上下文（下次不带 --resume）', async () => {
    const events: AgentEvent[] = [
      { type: 'system', subtype: 'init', session_id: 's1', cwd: tmpDir, model: 'opus' },
      { type: 'result', subtype: 'success', session_id: 's1' },
    ];
    const capture: CapturedSpawn[] = [];
    const { router, sessionStore } = createRouter({
      runner: createCapturingRunner(events, capture),
    });
    sessionStore.setCwd('user1', tmpDir);

    // first message → establishes session
    await router.handle('first', ctx);
    expect(capture[0].sessionId).toBeUndefined();
    expect(sessionStore.getSessionId('user1')).toBe('s1');

    // /new clears session (deletes entry entirely per §4.1)
    await router.handle('/new', ctx);
    expect(sessionStore.getSessionId('user1')).toBeUndefined();

    // User stays in the same cwd; restore it, then send a new message.
    // The key assertion: no --resume is passed (no old context).
    sessionStore.setCwd('user1', tmpDir);
    await router.handle('second', ctx);
    expect(capture[1].sessionId).toBeUndefined();
  });

  it('/cd 后 claude 在新目录工作', async () => {
    const events: AgentEvent[] = [
      { type: 'system', subtype: 'init', session_id: 's1', cwd: tmpDir, model: 'opus' },
      { type: 'result', subtype: 'success', session_id: 's1' },
    ];
    const capture: CapturedSpawn[] = [];
    const { router, sessionStore } = createRouter({
      runner: createCapturingRunner(events, capture),
    });
    const newDir = path.join(tmpDir, 'newdir');
    fs.mkdirSync(newDir);
    sessionStore.setCwd('user1', tmpDir);

    await router.handle(`/cd ${newDir}`, ctx);
    // sessionId cleared after /cd (§9.1): getSessionId returns undefined for empty
    expect(sessionStore.getSessionId('user1')).toBeUndefined();

    await router.handle('work here', ctx);
    // cmdCd canonicalizes via realpathSync so cwd matches Claude JSONL cwd.
    expect(capture[0].cwd).toBe(fs.realpathSync(newDir));
  });

  /**
   * 回归：先发消息、后点「新会话」。
   *
   * 真实链路是「消息进装配器（700ms 静默窗）→ commit 时快照 binding →
   * 新会话卡片动作立即 clearSessionId」。此处直接模拟 commit 之后的状态：
   * binding 已在入队时刻快照（携带旧 sessionId + sessionEpoch），随后 new-session
   * 清空并 bump epoch，消息才执行。断言：
   *   1) runner 收到发送时的旧 session（binding 钉死，不漂移到新会话）；
   *   2) run 结束后 store 仍为空（代际守卫拦截旧 sessionId 写回，reset 不被复活）。
   */
  it('先发消息后点新会话：消息跑旧 session，且写回不复活旧 session', async () => {
    const events: AgentEvent[] = [
      { type: 'system', subtype: 'init', session_id: 's-old', cwd: tmpDir, model: 'opus' },
      { type: 'result', subtype: 'success', session_id: 's-old' },
    ];
    const capture: CapturedSpawn[] = [];
    const { router, bridge, sessionStore } = createRouter({
      runner: createCapturingRunner(events, capture),
    });
    sessionStore.setCwd('user1', tmpDir);
    sessionStore.setSessionIdAndCwd('user1', 'claude', 's-old', tmpDir);

    // 消息 commit 时刻快照 binding（message-handlers.ts onCommit 的行为）
    const binding = bridge.currentBinding('user1');

    // 用户点「新会话」——清空 + bump epoch（在消息开跑之前）
    sessionStore.clearSessionId('user1', 'claude');

    // 消息随后执行
    await router.handle('重新构建', ctx, {
      cwdOverride: tmpDir,
      binding,
      allowCommandPrefix: false,
    });

    expect(capture[0].sessionId).toBe('s-old');
    expect(sessionStore.getSessionId('user1', 'claude')).toBeUndefined();
  });

  /**
   * 完整链路回归（Part 1 定序 + Part 2 防复活）：消息先到（进装配窗口），
   * 用户立即点「新会话」——控制层先 flush 装配窗口（message-handlers.ts 的修复），再
   * clearSessionId。断言消息跑旧 session 且 reset 不被写回复活。
   */
  it('装配窗口内消息 + 立即点新会话：flush 定序后跑旧 session 且不复活', async () => {
    const events: AgentEvent[] = [
      { type: 'system', subtype: 'init', session_id: 's-old', cwd: tmpDir, model: 'opus' },
      { type: 'result', subtype: 'success', session_id: 's-old' },
    ];
    const capture: CapturedSpawn[] = [];
    const { router, bridge, sessionStore } = createRouter({
      runner: createCapturingRunner(events, capture),
    });
    sessionStore.setCwd('user1', tmpDir);
    sessionStore.setSessionIdAndCwd('user1', 'claude', 's-old', tmpDir);

    // 复刻 message-handlers.ts 的装配器 wiring：commit 时快照 binding + 入队 router.handle
    // runGate 确保 run 在 clearSessionId 之后才开跑（复现「commit 后、开跑前被
    // reset」的真实竞态顺序，避免微任务调度让 run 抢跑而误判通过）。
    let releaseRun: () => void = () => {};
    const runGate = new Promise<void>((resolve) => {
      releaseRun = resolve;
    });
    let runDone: Promise<void> = Promise.resolve();
    const assembler = new InboundTurnAssembler({
      windowMs: 5,
      onCommit: (turn, prompt) => {
        const cwd = sessionStore.getCwd(turn.userId) ?? '';
        const binding = bridge.currentBinding(turn.userId);
        runDone = new Promise<void>((resolve) => {
          bridge.enqueue(
            cwd,
            async () => {
              await runGate;
              try {
                await router.handle(
                  prompt,
                  {
                    userId: turn.userId,
                    chatId: turn.chatId,
                    messageId: turn.messageIds[turn.messageIds.length - 1] ?? '',
                  },
                  { cwdOverride: cwd, binding, allowCommandPrefix: false },
                );
              } finally {
                resolve();
              }
            },
            {
              taskMeta: {
                userId: turn.userId,
                chatId: turn.chatId,
                messageId: 'm-rebuild',
                messagePreview: prompt.slice(0, 3000),
              },
            },
          );
        });
      },
    });

    // 消息到达，进静默窗（此处 5ms）
    assembler.ingest({
      kind: 'text',
      userId: 'user1',
      chatId: 'chat1',
      messageId: 'm-rebuild',
      rawContentType: 'text',
      text: '重新构建',
      placeholders: [],
      unknownTags: [],
    });

    // 用户立即点「新会话」：修复 = 先 flush 装配窗口，再清空
    await assembler.flush('user1', 'chat1', 'flush');
    sessionStore.clearSessionId('user1', 'claude');
    // 放行 run（此时 clear 已完成 → 只有 Part 2 的 epoch 守卫能阻止写回复活）
    releaseRun();

    await runDone;

    expect(capture[0].sessionId).toBe('s-old');
    expect(sessionStore.getSessionId('user1', 'claude')).toBeUndefined();
    assembler.dispose();
  });

  // ls.switch 的兄弟目录切换由 router.test.ts 的
  // test_anchor_ls_switch_allows_sibling_outside_cwd_subtree 专测（同断言，不重复）。
});

// --- 异常场景 ---

describe('异常场景', () => {
  it('claude 进程异常退出后 lark-remote 不崩溃，下一条消息可正常处理', async () => {
    const capture: CapturedSpawn[] = [];
    const goodEvents: AgentEvent[] = [
      { type: 'system', subtype: 'init', session_id: 's2', cwd: tmpDir, model: 'opus' },
      { type: 'assistant', message: { content: [{ type: 'text', text: 'recovered' }] } },
      { type: 'result', subtype: 'success', session_id: 's2' },
    ];

    // First router with a crashing runner
    const { router, sessionStore, connector } = createRouter({
      runner: createCrashingRunner(new Error('claude died (exit 137)')),
    });
    sessionStore.setCwd('user1', tmpDir);

    // first message → claude crashes, error sent but lark-remote survives
    await router.handle('hello', ctx);
    expect(JSON.stringify(connector._cards.at(-1))).toContain('claude died (exit 137)');

    // Swap in a working runner to simulate next message succeeding.
    // We rebuild the router with the same sessionStore/connector to verify
    // the lark-remote recovers after a crash.
    const workingRouter = new CommandRouter({
      sessionStore,
      bridge: new Bridge({
        agentRegistry: createStubAgentRegistry(createCapturingRunner(goodEvents, capture)),
        sessionReaderRegistry: createStubSessionReaderRegistry(),
        connector,
        sessionStore,
        config: buildConfig(),
      }),
      config: buildConfig(),
      configPath: configFile,
      workspacePath: workspaceFile,
      sessionReaderRegistry: createStubSessionReaderRegistry(),
    });

    await workingRouter.handle('hello again', ctx);
    expect(capture[0].message).toBe('hello again');
    const texts = JSON.stringify(connector._cards.at(-1));
    expect(texts).toContain('recovered');
  });

  it('lark-remote 异常退出后重启，残留 claude 进程被 kill', async () => {
    // Directly test WorkspaceStore + ClaudeRunner.killOrphan is covered in
    // claude-runner.test.ts. Here we verify the pid-file cleanup path
    // lark-remote relies on: a stale pid file is removed after killOrphan().
    const { ClaudeRunner } = await import('./runner/index.js');
    const pidDir = path.join(tmpDir, 'pids');
    fs.mkdirSync(pidDir, { recursive: true });
    const { pidFileSuffix } = await import('./runner/common/spawning-runner.js');
    const pidFile = path.join(pidDir, `claude${pidFileSuffix('test')}.pid`);

    // Simulate a stale pid pointing to a dead process
    fs.writeFileSync(pidFile, '999999999', 'utf-8');

    const runner = new ClaudeRunner({
      sessionReader: new ClaudeSessionReader(),
      cwd: 'test',
      pidDir,
    });
    runner.killOrphan();

    expect(fs.existsSync(pidFile)).toBe(false);
    // A fresh runner can start (no orphan blocking)
    expect(runner.isRunning).toBe(false);
  });
});

// --- 配置持久化验证 ---

describe('配置持久化验证', () => {
  it('/config set 修改的值重启后保留', () => {
    // Write an initial config file
    const initial = buildConfig();
    fs.writeFileSync(configFile, yaml.stringify(initial), 'utf-8');

    // Mutate via setConfigValue (what /config set calls)
    const loaded1 = loadConfig(configFile);
    const updated = setConfigValue(configFile, loaded1, 'claude.model', 'claude-sonnet-4-20250514');

    expect(updated.claude.model).toBe('claude-sonnet-4-20250514');

    // Simulate restart: reload from disk
    const reloaded = loadConfig(configFile);
    expect(reloaded.claude.model).toBe('claude-sonnet-4-20250514');
  });

  it('/ws save 的别名重启后保留', async () => {
    const events: AgentEvent[] = [
      { type: 'system', subtype: 'init', session_id: 's1', cwd: tmpDir, model: 'opus' },
      { type: 'result', subtype: 'success', session_id: 's1' },
    ];
    const capture: CapturedSpawn[] = [];

    // First "run": save a cwd alias
    const r1 = createRouter({
      runner: createCapturingRunner(events, capture),
      workspacePath: workspaceFile,
    });
    r1.sessionStore.setCwd('user1', tmpDir);
    await r1.router.handle('/ws save proj', ctx);

    // File exists on disk
    expect(fs.existsSync(workspaceFile)).toBe(true);
    const raw = JSON.parse(fs.readFileSync(workspaceFile, 'utf-8'));
    expect(raw.proj.path).toBe(tmpDir);
    // save 即视为使用：lastUsedAt 应为当前时刻（>0），而非 0
    expect(raw.proj.lastUsedAt).toBeGreaterThan(0);

    // Simulate restart: new router reading the same cwd file
    const r2 = createRouter({
      runner: createCapturingRunner(events, capture),
      workspacePath: workspaceFile,
    });
    await r2.router.handle('/ws list', ctx);

    const listInput = r2.connector._sent[0].input as {
      card: {
        body?: {
          elements: Array<{
            tag: string;
            columns?: Array<{
              elements?: Array<{ behaviors?: Array<{ value: { cmd: string; name: string } }> }>;
            }>;
          }>;
        };
      };
    };
    expect(listInput.card).toBeDefined();
    const elements = listInput.card.body?.elements ?? [];
    // CardKit 2.0: column_set+column with behaviors
    const buttons = elements.flatMap((e) =>
      (e.columns ?? []).flatMap((c) => (c.elements ?? []).flatMap((b) => b.behaviors ?? [])),
    );
    const names = buttons.map((b) => b.value?.name);
    expect(names).toContain('proj');
  });
});
