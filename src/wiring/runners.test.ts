import { describe, it, expect } from 'vitest';
import os from 'node:os';
import path from 'node:path';
import {
  AppConfigSchema,
  type AppConfig,
  PI_DEFAULTS,
  KIMI_DEFAULTS,
  CODEBUDDY_DEFAULTS,
  QODER_DEFAULTS,
} from '../config/index.js';
import { AGENT_KINDS } from '../agent-kinds.js';
import { AgentRegistry } from '../runner/registry.js';
import type { DshDaemon } from '../runner/dsh/daemon.js';
import {
  RUNNER_FACTORIES,
  claudeRunnerOptions,
  codebuddyRunnerOptions,
  codexRunnerOptions,
  createConfigLatest,
  dshRunnerOptions,
  kimiRunnerOptions,
  minutesToMs,
  opencodeRunnerOptions,
  piRunnerOptions,
  qoderRunnerOptions,
  withRunnerEnv,
  type AgentSessionReaders,
  type RunnerFactoryDeps,
} from './runners.js';

/** 只作断言数据，不落盘；用 os.tmpdir() 保证 win32 上也是合法绝对路径。 */
const TEST_CONFIG_DIR = path.join(os.tmpdir(), 'lark-remote-wiring-test');

function makeConfig(agents: Record<string, unknown> = {}): AppConfig {
  return AppConfigSchema.parse({
    feishu: { appId: 'test-app', appSecret: 'test-secret' },
    agents,
  });
}

/** runner 选项映射不碰 reader / daemon 的方法，用空壳即可。 */
function makeDeps(config: AppConfig, latest: () => AppConfig = () => config): RunnerFactoryDeps {
  return {
    configDir: TEST_CONFIG_DIR,
    cliArgs: {},
    latest,
    dshDaemon: {} as DshDaemon,
    readers: {} as AgentSessionReaders,
  };
}

describe('minutesToMs', () => {
  it('converts configured minutes and keeps "not configured" as undefined', () => {
    expect(minutesToMs(30)).toBe(1_800_000);
    expect(minutesToMs(0)).toBe(0);
    expect(minutesToMs(undefined)).toBeUndefined();
  });
});

describe('runner option mapping', () => {
  it('passes the send capability environment to every spawned agent family', () => {
    const config = makeConfig();
    const deps = makeDeps(config);
    const env = { LARK_REMOTE_SEND_CONTEXT: '/context.json', PATH: '/shim:/usr/bin' };

    expect(withRunnerEnv(claudeRunnerOptions(deps, { cwd: '/tmp/ws' }), env).env).toBe(env);
    expect(withRunnerEnv(codexRunnerOptions(deps), env).env).toBe(env);
    expect(withRunnerEnv(opencodeRunnerOptions(deps), env).env).toBe(env);
    expect(withRunnerEnv(piRunnerOptions(deps, { cwd: '/tmp/ws' }), env).env).toBe(env);
    expect(withRunnerEnv(kimiRunnerOptions(deps), env).env).toBe(env);
    expect(withRunnerEnv(qoderRunnerOptions(deps), env).env).toBe(env);
    expect(withRunnerEnv(codebuddyRunnerOptions(deps), env).env).toMatchObject(env);
    expect(dshRunnerOptions(deps)).not.toHaveProperty('env');
  });

  it('claude maps idleTtlMinutes to idleTtlMs and passes stop grace', () => {
    const config = makeConfig();
    config.claude = { ...config.claude, idleTtlMinutes: 12, stopGraceMs: 4321 };

    const opts = claudeRunnerOptions(makeDeps(config), { cwd: '/tmp/ws' });

    expect(opts.idleTtlMs).toBe(720_000);
    expect(opts.stopGraceMs).toBe(4321);
    expect(opts.cwd).toBe('/tmp/ws');
  });

  it('qoder maps idleTtlMinutes to connection idle TTL, never to turn timeout', () => {
    // 误映射成 turnIdleTimeoutMs 会让 Qoder 每 30 分钟无输出就中断当前 turn，
    // 而连接回收反而从未配置。
    const config = makeConfig({ qoder: { idleTtlMinutes: 7 } });

    const opts = qoderRunnerOptions(makeDeps(config));

    expect(opts.idleTtlMs).toBe(420_000);
    expect(opts).not.toHaveProperty('turnIdleTimeoutMs');
    expect(opts.permissionMode).toBe(QODER_DEFAULTS.permissionMode);
  });

  it('codex maps app-server timeouts and defaults', () => {
    const config = makeConfig({
      codex: { appServer: { requestTimeoutMs: 1234, idleTtlMs: 5678, turnIdleTimeoutMinutes: 9 } },
    });

    const opts = codexRunnerOptions(makeDeps(config));

    expect(opts.requestTimeoutMs).toBe(1234);
    expect(opts.idleTtlMs).toBe(5678);
    expect(opts.turnTimeoutMs).toBe(540_000);
  });

  it('opencode joins provider/model only when modelID is not already qualified', () => {
    const qualified = opencodeRunnerOptions(
      makeDeps(makeConfig({ opencode: { providerID: 'acme', modelID: 'vendor/model' } })),
    );
    expect(qualified.model).toBe('vendor/model');

    const joined = opencodeRunnerOptions(
      makeDeps(makeConfig({ opencode: { providerID: 'acme', modelID: 'model-x' } })),
    );
    expect(joined.model).toBe('acme/model-x');
    expect(joined.mode).toBe('build');
  });

  it('pi parses the comma-separated tool list and applies defaults', () => {
    const opts = piRunnerOptions(makeDeps(makeConfig({ pi: { tools: ' read, bash ,, edit ' } })), {
      cwd: '/tmp/ws',
    });

    expect(opts.tools).toEqual(['read', 'bash', 'edit']);
    expect(opts.provider).toBe(PI_DEFAULTS.provider);
    expect(opts.cwd).toBe('/tmp/ws');
  });

  it('kimi applies defaults and maps turn idle minutes', () => {
    const opts = kimiRunnerOptions(
      makeDeps(makeConfig({ kimi: { acp: { turnIdleTimeoutMinutes: 4 } } })),
    );

    expect(opts.model).toBe(KIMI_DEFAULTS.model);
    expect(opts.permissionMode).toBe('manual');
    expect(opts.turnIdleTimeoutMs).toBe(240_000);
  });

  it('codebuddy applies permission default', () => {
    const opts = codebuddyRunnerOptions(makeDeps(makeConfig()));

    expect(opts.permissionMode).toBe(CODEBUDDY_DEFAULTS.permissionMode);
  });

  it('dsh maps start timeout and derives the inflight marker from configDir', () => {
    const config = makeConfig({ dsh: { startTimeoutMs: 45_000 } });

    const opts = dshRunnerOptions(makeDeps(config));

    expect(opts.serviceReadyTimeoutMs).toBe(45_000);
    expect(opts.inflightPath).toBe(path.join(TEST_CONFIG_DIR, 'dsh-inflight.json'));
  });
});

describe('runner registry wiring', () => {
  it('registers a factory for every agent kind', () => {
    expect(Object.keys(RUNNER_FACTORIES).sort()).toEqual([...AGENT_KINDS].sort());
  });

  it('createConfigLatest reads updates and falls back to the startup snapshot', () => {
    const registry = new AgentRegistry();
    const startup = makeConfig();
    const latest = createConfigLatest(registry, startup);

    expect(latest()).toBe(startup);

    const updated = makeConfig({ qoder: { model: 'qmodel' } });
    registry.updateConfig(updated);
    expect(latest()).toBe(updated);
  });
});
