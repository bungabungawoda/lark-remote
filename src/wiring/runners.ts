/** 组合根：runner / session reader 构造与注册。入口带进程副作用无法 import，
 *  故把纯装配逻辑放这里，可直接构造 AppConfig 单测字段映射。 */
import {
  getAgentConfig,
  PI_DEFAULTS,
  KIMI_DEFAULTS,
  CODEBUDDY_DEFAULTS,
  QODER_DEFAULTS,
  type AppConfig,
} from '../config/index.js';
import {
  ClaudeRunner,
  CodexAppServerRunner,
  OpencodeAcpRunner,
  PiRpcRunner,
  KimiAcpRunner,
  DshRunner,
  CodebuddyAcpRunner,
  QoderAcpRunner,
  type Runner,
} from '../runner/index.js';
import { AgentRegistry } from '../runner/registry.js';
import { AGENT_KINDS, type AgentKind } from '../agent-kinds.js';
import {
  ClaudeSessionReader,
  CodexSessionReader,
  OpencodeSessionReader,
  PiSessionReader,
  KimiSessionReader,
  DshSessionReader,
  CodebuddySessionReader,
  QoderSessionReader,
  SessionReaderRegistry,
} from '../session/index.js';
import { DshDaemon } from '../runner/dsh/daemon.js';
import { dshInflightPath } from '../runner/dsh/inflight.js';
import { resolveCodebuddyEnv } from '../config/codebuddy-catalog.js';
import { resolveCodebuddyModel } from '../config/codebuddy-model-state.js';
import { getLogger } from '../logger/index.js';
import { mergeProcessEnv } from '../platform/spawn.js';

/** 分钟 → 毫秒；未配置 → undefined = 不设该超时。 */
export function minutesToMs(minutes?: number): number | undefined {
  return minutes != null ? minutes * 60_000 : undefined;
}

/** runner factory 与 SessionReaderRegistry 必须共享同一实例（usage / session
 *  列表走同一份缓存）。 */
export interface AgentSessionReaders {
  claude: ClaudeSessionReader;
  codex: CodexSessionReader;
  opencode: OpencodeSessionReader;
  pi: PiSessionReader;
  kimi: KimiSessionReader;
  dsh: DshSessionReader;
  codebuddy: CodebuddySessionReader;
  qoder: QoderSessionReader;
}

/** runner 不 import session 层避免循环依赖，统一由组合根注入。 */
function createSessionReaders(config: AppConfig, latest: () => AppConfig): AgentSessionReaders {
  const claude = new ClaudeSessionReader();
  const codex = new CodexSessionReader({ codexHome: process.env.CODEX_HOME });
  // 与 ACP runner 共用配置里的 binary，避免 `opencode2` 被 reader 悄悄回退到 v1。
  const opencode = new OpencodeSessionReader({
    binary: getAgentConfig(config, 'opencode')?.acp?.binary,
  });
  const pi = new PiSessionReader();
  const kimi = new KimiSessionReader();
  // Qoder 会话目录随配置（configDir 缺省自动探测 ~/.qoder-cn → ~/.qoder）。
  const qoder = new QoderSessionReader({
    configDir: getAgentConfig(config, 'qoder')?.configDir,
  });
  // CodeBuddy 会话目录固定 ~/.codebuddy（无多形态安装），reader 免配置。
  const codebuddy = new CodebuddySessionReader();
  const dsh = new DshSessionReader({
    // 每次调用读最新 config：/config 改 host 后 reader 也跟随。
    hostProvider: () => getAgentConfig(latest(), 'dsh')?.host,
    dshHomeProvider: () => getAgentConfig(latest(), 'dsh')?.dshHome,
    tokenProvider: () => getAgentConfig(latest(), 'dsh')?.token,
    credentialsFileProvider: () => getAgentConfig(latest(), 'dsh')?.credentialsFile,
  });
  return { claude, codex, opencode, pi, kimi, dsh, codebuddy, qoder };
}

export interface RunnerFactoryDeps {
  configDir: string;
  cliArgs: { settings?: string };
  latest: () => AppConfig;
  dshDaemon: DshDaemon;
  readers: AgentSessionReaders;
  sendEnv?: () => NodeJS.ProcessEnv;
}

export function claudeRunnerOptions(deps: RunnerFactoryDeps, cwdOpt: { cwd: string }) {
  const { cliArgs, configDir, latest, readers } = deps;
  const claudeConfig = latest().claude;
  return {
    model: claudeConfig.model,
    effort: claudeConfig.effort,
    stopGraceMs: claudeConfig.stopGraceMs,
    settings: cliArgs.settings,
    pidDir: configDir,
    cwd: cwdOpt.cwd,
    sessionReader: readers.claude,
    permissionMode: claudeConfig.permissionMode,
    idleTtlMs: minutesToMs(claudeConfig.idleTtlMinutes),
  };
}

export function codexRunnerOptions(deps: RunnerFactoryDeps) {
  const codexConfig = getAgentConfig(deps.latest(), 'codex');
  return {
    kind: 'codex' as const,
    model: codexConfig?.model,
    modelProvider: codexConfig?.modelProvider,
    reasoningEffort: codexConfig?.reasoningEffort,
    sessionReader: deps.readers.codex,
    sandbox: codexConfig?.sandbox,
    approvalPolicy: codexConfig?.approvalPolicy,
    binary: codexConfig?.appServer?.binary,
    requestTimeoutMs: codexConfig?.appServer?.requestTimeoutMs,
    idleTtlMs: codexConfig?.appServer?.idleTtlMs,
    turnTimeoutMs: minutesToMs(codexConfig?.appServer?.turnIdleTimeoutMinutes),
  };
}

export function opencodeRunnerOptions(deps: RunnerFactoryDeps) {
  const ocConfig = getAgentConfig(deps.latest(), 'opencode');

  // modelID 已带 '/' 时视为 provider/model 全名，否则拼上 providerID。
  let model: string | undefined;
  if (ocConfig?.modelID) {
    model = ocConfig.modelID.includes('/')
      ? ocConfig.modelID
      : `${ocConfig.providerID ?? 'anthropic'}/${ocConfig.modelID}`;
  }

  return {
    kind: 'opencode' as const,
    model,
    sessionReader: deps.readers.opencode,
    mode: ocConfig?.mode ?? 'build',
    binary: ocConfig?.acp?.binary,
    requestTimeoutMs: ocConfig?.acp?.requestTimeoutMs,
    idleTtlMs: ocConfig?.acp?.idleTtlMs,
    turnIdleTimeoutMs: minutesToMs(ocConfig?.acp?.turnIdleTimeoutMinutes),
    additionalDirectories: ocConfig?.additionalDirectories,
  };
}

export function piRunnerOptions(deps: RunnerFactoryDeps, cwdOpt: { cwd: string }) {
  const piConf = getAgentConfig(deps.latest(), 'pi');
  return {
    provider: piConf?.provider ?? PI_DEFAULTS.provider,
    model: piConf?.model ?? PI_DEFAULTS.model,
    thinking: piConf?.thinking ?? PI_DEFAULTS.thinking,
    tools: (piConf?.tools ?? PI_DEFAULTS.tools)
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean),
    cwd: cwdOpt.cwd,
    sessionReader: deps.readers.pi,
  };
}

export function kimiRunnerOptions(deps: RunnerFactoryDeps) {
  const kimiConf = getAgentConfig(deps.latest(), 'kimi');
  const acpConf = kimiConf?.acp;
  return {
    kind: 'kimi' as const,
    sessionReader: deps.readers.kimi,
    binary: acpConf?.binary ?? 'kimi',
    requestTimeoutMs: acpConf?.requestTimeoutMs,
    idleTtlMs: acpConf?.idleTtlMs,
    turnIdleTimeoutMs: minutesToMs(acpConf?.turnIdleTimeoutMinutes),
    model: kimiConf?.model ?? KIMI_DEFAULTS.model,
    thinkingEffort: kimiConf?.thinkingEffort,
    permissionMode: kimiConf?.permissionMode ?? 'manual',
    additionalDirectories: kimiConf?.additionalDirectories,
  };
}

export function codebuddyRunnerOptions(deps: RunnerFactoryDeps) {
  const conf = getAgentConfig(deps.latest(), 'codebuddy');
  const acpConf = conf?.acp;
  return {
    kind: 'codebuddy' as const,
    sessionReader: deps.readers.codebuddy,
    binary: acpConf?.binary,
    // env 透传（如 CN 版 CODEBUDDY_INTERNET_ENVIRONMENT），undefined 不覆盖。
    // 显式配置优先；未配置时叠加启动双探针判定的区域，保持与目录探针同口径。
    env: resolveCodebuddyEnv(conf?.env),
    requestTimeoutMs: acpConf?.requestTimeoutMs,
    idleTtlMs: acpConf?.idleTtlMs,
    turnIdleTimeoutMs: minutesToMs(acpConf?.turnIdleTimeoutMinutes),
    // 换区后配置里的 model 可能已不在当前目录（跨区域 id 不同），按目录对齐。
    model: resolveCodebuddyModel(conf?.model),
    permissionMode: conf?.permissionMode ?? CODEBUDDY_DEFAULTS.permissionMode,
    thinkingLevel: conf?.thinkingLevel,
    sandbox: conf?.sandbox,
    additionalDirectories: conf?.additionalDirectories,
  };
}

export function qoderRunnerOptions(deps: RunnerFactoryDeps) {
  const conf = getAgentConfig(deps.latest(), 'qoder');
  return {
    kind: 'qoder' as const,
    sessionReader: deps.readers.qoder,
    binary: conf?.cli?.binary,
    model: conf?.model,
    reasoningEffort: conf?.reasoningEffort,
    contextWindow: conf?.contextWindow,
    permissionMode: conf?.permissionMode ?? QODER_DEFAULTS.permissionMode,
    // idleTtlMinutes 是会话级空闲回收（连接空闲 TTL），不是单轮无输出超时。
    idleTtlMs: minutesToMs(conf?.idleTtlMinutes),
    additionalDirectories: conf?.additionalDirectories,
  };
}

/** 后台预热共享 DSH 进程；失败由 DshRunner.run() 的同一 resolver 兜底报出。 */
export function warmDshDaemon(dshDaemon: DshDaemon, failureLabel: string): void {
  void dshDaemon.ensure().catch((error: unknown) => {
    getLogger().warn(`[dsh] ${failureLabel}: ${(error as Error).message}`);
  });
}

export function dshRunnerOptions(deps: RunnerFactoryDeps) {
  const dshConf = getAgentConfig(deps.latest(), 'dsh');
  return {
    kind: 'dsh' as const,
    sessionReader: deps.readers.dsh,
    daemon: deps.dshDaemon,
    host: dshConf?.host,
    dshHome: dshConf?.dshHome,
    token: dshConf?.token,
    credentialsFile: dshConf?.credentialsFile,
    agentPreset: dshConf?.agentPreset,
    permissionPreset: dshConf?.permissionPreset,
    provider: dshConf?.provider,
    model: dshConf?.model,
    reasoningEffort: dshConf?.reasoningEffort,
    // daemon 的启动预算也覆盖 host 的异步 session-service 激活：0.2.2 会在
    // `sessionController` 就绪前先应答 HTTP。
    serviceReadyTimeoutMs: dshConf?.startTimeoutMs,
    // 跨进程存活的 turn 标记；下次启动时对账（reconcileInflightDshRuns）。
    inflightPath: dshInflightPath(deps.configDir),
  };
}

/** agent → runner 构造。 */
export function withRunnerEnv<T extends object>(
  opts: T,
  env?: NodeJS.ProcessEnv,
): T & { env?: NodeJS.ProcessEnv } {
  if (!env) return opts;
  const base = (opts as { env?: Record<string, string | undefined> }).env;
  return { ...opts, env: base ? mergeProcessEnv(base, env) : env };
}

export const RUNNER_FACTORIES: Record<AgentKind, (deps: RunnerFactoryDeps, ws: string) => Runner> =
  {
    claude: (deps, ws) =>
      new ClaudeRunner(withRunnerEnv(claudeRunnerOptions(deps, { cwd: ws }), deps.sendEnv?.())),
    codex: (deps) =>
      new CodexAppServerRunner(withRunnerEnv(codexRunnerOptions(deps), deps.sendEnv?.())),
    opencode: (deps) =>
      new OpencodeAcpRunner(withRunnerEnv(opencodeRunnerOptions(deps), deps.sendEnv?.())),
    pi: (deps, ws) =>
      new PiRpcRunner(withRunnerEnv(piRunnerOptions(deps, { cwd: ws }), deps.sendEnv?.())),
    kimi: (deps) => new KimiAcpRunner(withRunnerEnv(kimiRunnerOptions(deps), deps.sendEnv?.())),
    dsh: (deps) => {
      warmDshDaemon(deps.dshDaemon, 'background start failed');
      return new DshRunner(dshRunnerOptions(deps));
    },
    codebuddy: (deps) =>
      new CodebuddyAcpRunner(withRunnerEnv(codebuddyRunnerOptions(deps), deps.sendEnv?.())),
    qoder: (deps) => new QoderAcpRunner(withRunnerEnv(qoderRunnerOptions(deps), deps.sendEnv?.())),
  };

function registerRunners(agentRegistry: AgentRegistry, deps: RunnerFactoryDeps): void {
  for (const kind of AGENT_KINDS) {
    agentRegistry.register(kind, (ws) => RUNNER_FACTORIES[kind](deps, ws));
  }
}

/** 按 agent 家族注册 session reader（与 runner factory 共享同一实例）。 */
function registerSessionReaders(
  registry: SessionReaderRegistry,
  readers: AgentSessionReaders,
): void {
  for (const kind of AGENT_KINDS) {
    registry.register(kind, readers[kind]);
  }
}

/** 单机单 DSH（按 DSH_HOME）：provider 每次读最新 config。 */
function createDshDaemon(latest: () => AppConfig): DshDaemon {
  return new DshDaemon({
    host: () => getAgentConfig(latest(), 'dsh')?.host,
    dshHome: () => getAgentConfig(latest(), 'dsh')?.dshHome,
    dshCommand: () => getAgentConfig(latest(), 'dsh')?.dshCommand,
    manageProcess: () => getAgentConfig(latest(), 'dsh')?.manageProcess ?? true,
    startTimeoutMs: () => getAgentConfig(latest(), 'dsh')?.startTimeoutMs,
  });
}

/** runner factory 取最新 config 的唯一入口（未更新时回退启动快照）。 */
export function createConfigLatest(
  agentRegistry: AgentRegistry,
  config: AppConfig,
): () => AppConfig {
  return () => agentRegistry.getLatestConfig(config);
}

interface RunnerWiring {
  agentRegistry: AgentRegistry;
  sessionReaderRegistry: SessionReaderRegistry;
  dshDaemon: DshDaemon;
  readers: AgentSessionReaders;
}

/** 装配 runner 注册表与 session reader 注册表（不启动后台预热）。 */
export function createRunnerWiring(opts: {
  config: AppConfig;
  configDir: string;
  cliArgs: { settings?: string };
  sendEnv?: () => NodeJS.ProcessEnv;
}): RunnerWiring {
  const agentRegistry = new AgentRegistry();
  const latest = createConfigLatest(agentRegistry, opts.config);
  const dshDaemon = createDshDaemon(latest);
  const readers = createSessionReaders(opts.config, latest);
  registerRunners(agentRegistry, {
    configDir: opts.configDir,
    cliArgs: opts.cliArgs,
    latest,
    dshDaemon,
    readers,
    sendEnv: opts.sendEnv,
  });

  const sessionReaderRegistry = new SessionReaderRegistry();
  registerSessionReaders(sessionReaderRegistry, readers);
  return { agentRegistry, sessionReaderRegistry, dshDaemon, readers };
}
