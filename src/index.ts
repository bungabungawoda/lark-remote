import { loadConfig, getAgentConfig, warmClaudeEndpointModels } from './config/index.js';
import type { AgentSessionContentEvent, AgentSessionUsage } from './session-contract.js';
import { ensureConfig } from './config/wizard.js';
import {
  parseCliArgs,
  resolveConfigDir,
  setConfigDir,
  printHelp,
  printVersion,
  ordersPathForConfigDir,
} from './config/dir.js';
import { applyConfigDirPick } from './config/pick-dir.js';
import { FeishuConnector } from './connector/index.js';
import type { AgentRegistry } from './runner/registry.js';
import { probeAllAgents } from './runner/probe.js';
import { warmCodexCatalogCache, warmCodexEndpointModels } from './config/codex-config.js';
import { warmPiListCache } from './config/pi-config.js';
import { warmOpencodeConfigCache } from './config/opencode-config.js';
import { warmKimiConfigCache } from './config/kimi-config.js';
import {
  defaultCodebuddyProductConfigCacheDir,
  warmCodebuddyCatalogWithRegionDetection,
} from './config/codebuddy-catalog.js';
import { configureCodebuddyModelState } from './config/codebuddy-model-state.js';
import { warmQoderConfigCache } from './config/qoder-config.js';
import { SessionReaderRegistry, SessionStore } from './session/index.js';
import { CommandRouter } from './router/index.js';
import { DshClient } from './runner/dsh/client.js';
import {
  DshInflightStore,
  dshInflightPath,
  reconcileInflightDshRuns,
} from './runner/dsh/inflight.js';
import { Bridge } from './bridge/index.js';
import { initLogger, getLogger } from './logger/index.js';
import { StartupContactStore, sendStartupHello } from './startup-contact.js';
import { OwnerBinder, formatBindGuidance } from './binder.js';
import { CloneSession } from './clone.js';
import { InstanceAlreadyRunningError, InstanceLock } from './instance-lock.js';
import { spawnReplacementBridge, waitForPreviousInstance } from './restart.js';
import { currentPlatform } from './platform/select.js';
import { startSleepBlocker } from './platform/sleep-blocker.js';
import {
  checkLatestVersion,
  compareVersions,
  runInstallLatest,
  formatUpdateHint,
} from './update/index.js';
import { classifyRejection } from './error-classification.js';
import { WorkspaceStore } from './workspace/index.js';
import { buildSessionHistoryCard, pickResumeCardEvents } from './card/card-helpers.js';
import {
  cardButton,
  newSessionButton,
  resumeCompactButton,
  agentDisplayName,
} from './card/card-shared.js';
import path from 'node:path';
import { setupMessageHandlers } from './message-handlers.js';
import { createRunnerWiring, warmDshDaemon } from './wiring/runners.js';
import { SendRuntime } from './send/runtime.js';

/** Session display state from readSessionContent */
interface SessionDisplayState {
  events: AgentSessionContentEvent[];
  /** 完整 session usage（ccusage 式 jsonl 聚合），直接透传给 formatUsageStats。 */
  usage?: AgentSessionUsage;
  aiTitle?: string;
  recap?: string;
  displayTitle?: string;
  /** Agent type for display name (e.g. 'claude', 'pi') */
  agentKind?: string;
}

/** Send auto-resume card for a restored session */
async function sendAutoResumeCard(
  connector: FeishuConnector,
  contact: { chatId?: string; userId?: string },
  cwd: string,
  session: { sessionId: string; summary: string },
  state: SessionDisplayState,
  compactSupported = false,
  stillRunning = false,
): Promise<void> {
  if (!contact.userId) return;

  const recipient = contact.chatId ?? contact.userId;

  // Limit history events to prevent card size exceeded error (11310).
  // 窗口按"最后 N 条"截，但强制保住最后一条用户消息与最后一条 assistant 正文，
  // 否则工具往返多时（如连续 bash 面板占满窗口）会把这两条挤出卡。
  const MAX_HISTORY_EVENTS = 5;
  const eventsToShow = pickResumeCardEvents(state.events, MAX_HISTORY_EVENTS);
  const hiddenCount = state.events.length - eventsToShow.length;

  // Action buttons: Compact (idle only) / host stop (running only) + new session.
  const agentKind = state.agentKind ?? 'claude';
  const actionButtons: object[] = [];
  if (compactSupported && !stillRunning) {
    actionButtons.push(resumeCompactButton(session.sessionId, state.agentKind ?? 'codex'));
  }
  if (stillRunning) {
    actionButtons.push(
      cardButton(
        '⏹ 终止',
        {
          cmd: 'stop.session',
          sessionId: session.sessionId,
          agent: agentKind,
          cwd,
        },
        { type: 'danger' },
      ),
    );
  }
  actionButtons.push(newSessionButton());

  const card = buildSessionHistoryCard(
    {
      sessionId: session.sessionId,
      cwd,
      displayTitle: state.displayTitle,
      aiTitle: state.aiTitle,
      recap: state.recap,
      events: eventsToShow,
      usage: state.usage,
    },
    {
      agentKind,
      headerText: `📂 \`${cwd}\`\n已恢复最近会话: **${session.sessionId}**`,
      title: stillRunning
        ? `⏳ 自动恢复会话（完成中） · ${agentDisplayName(agentKind)}`
        : `🔁 自动恢复会话 · ${agentDisplayName(agentKind)}`,
      hiddenCount,
      stillRunning,
      actions: actionButtons,
    },
  );

  await connector.sendWithRetry(recipient, { card });
}

/** Initialize CLI args, config, and logger. Returns { config, configDir, logger, instanceLock }. */
async function initializeCliAndConfig(cliArgs: ReturnType<typeof parseCliArgs>): Promise<{
  config: ReturnType<typeof loadConfig>;
  configDir: string;
  logger: ReturnType<typeof getLogger>;
  instanceLock: InstanceLock;
}> {
  const configDir = resolveConfigDir(cliArgs.configDir);
  setConfigDir(configDir);

  const configPath = path.join(configDir, 'config.yaml');
  await ensureConfig(configPath);
  const config = loadConfig(configPath);

  const logDir = path.join(configDir, 'logs');
  initLogger({
    level: config.logging.level,
    dir: logDir,
  });
  const logger = getLogger();
  const instanceLock = new InstanceLock(path.join(configDir, 'lark-remote.pid'));
  return { config, configDir, logger, instanceLock };
}

/** Acquire instance lock and setup global exception handlers. */
async function setupInstanceLockAndHandlers(
  instanceLock: InstanceLock,
  logger: ReturnType<typeof getLogger>,
  configDir: string,
): Promise<void> {
  try {
    // acquire 是异步的（身份校验走 platform/identity，win32 侧是异步 CIM 查询）：
    // 必须 await，否则会在校验完成前就放行第二条实例。
    await instanceLock.acquire();
  } catch (err) {
    if (err instanceof InstanceAlreadyRunningError) {
      logger.error(
        `[startup] another lark-remote is already running for configDir=${configDir} pid=${err.pid}`,
      );
      console.error(`[lark-remote] already running (pid ${err.pid})`);
      process.exit(1);
    }
    throw err;
  }
  instanceLock.registerExitHandlers();

  process.on('uncaughtException', (err) => {
    logger.error('[fatal] uncaught exception:', err);
    instanceLock.release();
    process.exit(1);
  });

  process.on('unhandledRejection', (reason) => {
    if (classifyRejection(reason) === 'recoverable') {
      logger.error('[fatal] unhandled rejection (recoverable, will continue):', reason);
      // Don't exit — the error is logged but the process continues.
      // Covers transient network issues (502/503/504/ETIMEDOUT/ECONNRESET) and
      // feishu business errors on streaming patches (e.g. 230027 external-chat
      // permission), which escape via SDK throttle detach — see error-classification.ts.
    } else {
      logger.error('[fatal] unhandled rejection:', reason);
      instanceLock.release();
      process.exit(1);
    }
  });
}

/** 探测 agent CLI 可用性（fire-and-forget，填充 /config 卡片缓存）。 */
function probeAgentsInBackground(): void {
  probeAllAgents().then(logAgentProbeResults).catch(logAgentProbeFailure);
}

function logAgentProbeResults(availability: Awaited<ReturnType<typeof probeAllAgents>>): void {
  const unavailable = [...availability.entries()].filter(([, ok]) => !ok).map(([kind]) => kind);
  if (unavailable.length > 0) {
    getLogger().warn(`[probe] agent CLI not found or not functional: ${unavailable.join(', ')}`);
  } else {
    getLogger().info('[probe] all agent CLIs available');
  }
}

function logAgentProbeFailure(err: unknown): void {
  getLogger().warn(`[probe] background probe failed: ${(err as Error).message}`);
}

/** Initialize per-workspace runner factory + agent registry. */
function initializeRunner(
  config: ReturnType<typeof loadConfig>,
  configDir: string,
  cliArgs: { settings?: string },
  sendEnv?: () => NodeJS.ProcessEnv,
): {
  agentRegistry: AgentRegistry;
  sessionReaderRegistry: SessionReaderRegistry;
} {
  const { agentRegistry, sessionReaderRegistry, dshDaemon } = createRunnerWiring({
    config,
    configDir,
    cliArgs,
    sendEnv,
  });

  if (config.defaultAgent === 'dsh') {
    warmDshDaemon(dshDaemon, 'startup probe failed');
  }

  // Probe agent CLI availability (fire-and-forget, populates cache for /config card).
  // Don't block startup — log unavailable agents as warnings.
  probeAgentsInBackground();

  // Warm the codebuddy ACP catalog in the background（模型/思考档位下拉的
  // 数据源；失败落 negative cache，卡片回退文本输入 + 静态档位清单）。
  // 必须与 runner 同一份 agents.codebuddy.env：目录探针和会话连接若看到
  // 不同区域，/config 下拉会停留在旧账号的模型清单（国内版 internal）。
  // 未显式配区域时先跑 internal / external 双探针判定当前账号所属区域，
  // 胜出目录直接入缓存；显式配置则原样预热（用户优先）。
  const cbConf = getAgentConfig(config, 'codebuddy');
  // 模型事实源（账号可用清单 + 上次成功值）落在配置目录，跨重启复用。
  configureCodebuddyModelState(path.join(configDir, 'codebuddy-model-state.json'));
  warmCodebuddyCatalogWithRegionDetection(
    cbConf?.env,
    cbConf?.acp?.binary,
    defaultCodebuddyProductConfigCacheDir(),
  );

  // Warm the codex model catalog in the background so the first Codex /config
  // card open reads a warm cache instead of blocking the event loop for up to
  // 8s (execFileSync cold path). Fire-and-forget; failure lands in negative
  // cache and the sync card path falls back gracefully.
  warmCodexCatalogCache();

  // Warm pi's model list in the background too: `pi --list-models` merges the
  // built-in provider catalog with models.json and filters by usable
  // credentials, so it is the only source that matches what pi will actually
  // accept. Fire-and-forget; a failure lands in the negative cache and the sync
  // card path falls back to the static list.
  warmPiListCache();

  // Warm opencode / kimi catalogs too. Their sync loaders would otherwise spawn
  // `opencode models` / `kimi provider list` (up to 10s) on the first card build
  // after the TTL expires, blocking the whole event loop (run-card streaming
  // included). Startup warm keeps the sync read path on a cache hit.
  warmOpencodeConfigCache(getAgentConfig(config, 'opencode')?.acp?.binary);
  warmKimiConfigCache();

  // Warm the model list of the endpoints the agents point at, when they point at
  // a custom one (a relay, a self-hosted gateway): Claude Code's settings
  // ANTHROPIC_BASE_URL and Codex's custom model_providers base_url. Fire-and-forget
  // — a probe that fails changes nothing, the card keeps what config says.
  warmClaudeEndpointModels();
  warmCodexEndpointModels();

  // Warm the qoder model/effort catalog in the background. The probes are
  // async but each cold refresh costs seconds; warming keeps the first
  // /config open on a cache hit instead of degrading to text inputs.
  warmQoderConfigCache(getAgentConfig(config, 'qoder')?.cli?.binary);

  return { agentRegistry, sessionReaderRegistry };
}

/**
 * CLI 早期退出分支：--help / --version / --update。 — 红线：三者都必须在 config
 * 加载与单例锁之前完成——--help/--version 是纯信息查询，另一实例在跑、或还没有 config 时也必须能应答；--update
 * 不是守护类命令，等锁只会误报 "already running"。
 */
async function handleCliEarlyExit(cliArgs: ReturnType<typeof parseCliArgs>): Promise<boolean> {
  // --help/--version must bypass config loading and singleton lock — it's a pure
  // informational query that must work even when another instance is running
  // or no config exists yet.
  if (cliArgs.help) {
    printHelp();
    process.exit(0);
  }
  if (cliArgs.version) {
    printVersion();
    process.exit(0);
  }
  // --update: upgrade to latest version and exit (for cron/script automation)
  if (cliArgs.update) {
    // --update 在 acquireLock 之前执行；先解析 configDir 并初始化 logger，
    // 让版本检查的日志落到正确目录（默认 ~/.lark-remote 或 --config-dir 指定）。
    const updateConfigDir = resolveConfigDir(cliArgs.configDir);
    initLogger({ dir: path.join(updateConfigDir, 'logs') });
    try {
      const { current, latest } = await checkLatestVersion();
      if (compareVersions(current, latest) !== 1) {
        console.log(`Already up to date: ${current}`);
        process.exit(0);
      }
      console.log(`Updating ${current} → ${latest} ...`);
      const result = await runInstallLatest();
      if (!result.success) {
        console.error(`Update failed: ${result.error}`);
        process.exit(1);
      }
      console.log(`✅ Updated to ${latest}. Restart lark-remote to use the new version.`);
      process.exit(0);
    } catch (err) {
      console.error(`Update failed: ${(err as Error).message}`);
      process.exit(1);
    }
  }
  return false;
}

/** bootstrap 阶段产物：config/logger/单例锁就绪后的上下文，wire 阶段消费。 */
interface BootstrapContext {
  cliArgs: ReturnType<typeof parseCliArgs>;
  config: ReturnType<typeof loadConfig>;
  configDir: string;
  logger: ReturnType<typeof getLogger>;
}

/**
 * Bootstrap：configDir → config → logger → 单例锁 → 防休眠 → 启动配置日志。
 * 顺序红线：waitForPreviousInstance 必须先于 instanceLock.acquire()（/restart
 * 替补进程要等旧实例释放锁才能拿到单例锁）；PID 存活校验在 acquire 内完成。
 */
async function bootstrap(cliArgs: ReturnType<typeof parseCliArgs>): Promise<BootstrapContext> {
  const { config, configDir, logger, instanceLock } = await initializeCliAndConfig(cliArgs);

  // Restart handoff: if spawned as a /restart replacement, wait for the old
  // lark-remote to die (and release the instance lock) before acquiring it.
  await waitForPreviousInstance();

  await setupInstanceLockAndHandlers(instanceLock, logger, configDir);

  // 阻止系统休眠（macOS caffeinate / Windows SetThreadExecutionState）：lark-remote
  // 的场景是人不在电脑前远程使用，系统休眠即失联。恒开启、无配置开关；helper 进程
  // 绑定本进程生命周期（caffeinate -w / powershell 轮询父 pid），崩溃也能自清理；
  // 'exit' 钩子里的 stop() 仅覆盖优雅退出路径。
  const sleepBlocker = startSleepBlocker({ platform: currentPlatform, pid: process.pid });
  if (sleepBlocker) {
    process.on('exit', () => sleepBlocker.stop());
  }

  logger.info('config loaded');
  logger.info(`configDir = ${configDir}`);
  logger.info(`feishu.appId = ${config.feishu.appId}`);
  logger.info(`claude.model = ${config.claude.model}`);
  if (cliArgs.settings) {
    logger.info(`claude.settings = ${cliArgs.settings}`);
  }
  return { cliArgs, config, configDir, logger };
}

/** wire() 装配产物：启动联络（连接/问候/对账/自动恢复）所需的全部引用。 */
interface WiredApp {
  cliArgs: ReturnType<typeof parseCliArgs>;
  config: ReturnType<typeof loadConfig>;
  configDir: string;
  logger: ReturnType<typeof getLogger>;
  connector: FeishuConnector;
  startupContactStore: StartupContactStore;
  binder: OwnerBinder;
  sessionStore: SessionStore;
  bridge: Bridge;
  sessionReaderRegistry: SessionReaderRegistry;
  sendRuntime: SendRuntime;
}

/** Wiring：装配 connector / stores / bridge / router / 消息处理器（不连接）。 */
function wire(boot: BootstrapContext): WiredApp {
  const { cliArgs, config, configDir, logger } = boot;
  const connector = new FeishuConnector(config);
  const startupContactStore = new StartupContactStore(path.join(configDir, 'startup-contact.json'));
  const binder = new OwnerBinder(startupContactStore);
  const sendRuntime = new SendRuntime({
    configDir,
    appId: config.feishu.appId,
    connector,
  });
  const { agentRegistry, sessionReaderRegistry } = initializeRunner(
    config,
    configDir,
    cliArgs,
    () => {
      const chatId = startupContactStore.getContact()?.chatId;
      return chatId ? sendRuntime.envForChat(chatId) : {};
    },
  );
  if (!binder.isBound()) {
    // 未绑定：控制台（stderr）引导任意消息绑定。守护模式下被 watchdog 重定向到日志
    console.error(formatBindGuidance());
    logger.info('[binder] awaiting first binding (any first private message binds)');
  } else {
    logger.info(`[binder] bound to owner userId=${binder.boundUserId()}`);
  }

  const sessionStore = new SessionStore(path.join(configDir, 'last-session.json'));
  const workspaceStore = new WorkspaceStore(path.join(configDir, 'workspace.json'));
  const bridge = new Bridge({
    connector,
    sessionStore,
    config,
    workspaceStore,
    agentRegistry,
    sessionReaderRegistry,
  });
  const cloneSession = new CloneSession({
    connector,
    configPath: path.join(configDir, 'config.yaml'),
    configDir,
  });
  const router = new CommandRouter({
    sessionStore,
    bridge,
    config,
    configPath: path.join(configDir, 'config.yaml'),
    workspacePath: path.join(configDir, 'workspace.json'),
    ordersPath: ordersPathForConfigDir(configDir),
    restartSpawner: () => spawnReplacementBridge(path.join(configDir, 'logs'), configDir),
    sessionReaderRegistry,
    devMode: cliArgs.dev,
    updateCachePath: path.join(configDir, 'update-cache.json'),
    cloneSession,
  });

  setupMessageHandlers({
    connector,
    router,
    bridge,
    sessionStore,
    workspaceStore,
    binder,
    logger,
    config,
    cloneSession,
  });

  return {
    cliArgs,
    config,
    configDir,
    logger,
    connector,
    startupContactStore,
    binder,
    sessionStore,
    bridge,
    sessionReaderRegistry,
    sendRuntime,
  };
}

/** Auto-restore: resume the persisted sessionId if available. */
async function restoreLastSession(app: WiredApp): Promise<void> {
  const {
    config,
    logger,
    sessionStore,
    sessionReaderRegistry,
    bridge,
    connector,
    startupContactStore,
  } = app;
  const restoredContact = startupContactStore.getContact();
  if (!restoredContact?.userId) return;
  const restoredCwd = sessionStore.getCwd(restoredContact.userId);
  if (!restoredCwd) return;
  const sessionIdToResume = sessionStore.getSessionId(restoredContact.userId, config.defaultAgent);
  if (!sessionIdToResume) return;

  logger.info(`[startup] auto-resuming persisted session ${sessionIdToResume} in ${restoredCwd}`);
  const startupReader = sessionReaderRegistry.get(config.defaultAgent);
  // Bump the epoch so writebacks from a previous process (same persisted session)
  // are rejected after startup takes ownership of the pointer.
  sessionStore.bumpSessionEpoch(restoredContact.userId, config.defaultAgent);
  const content = startupReader.readSessionContent(sessionIdToResume, restoredCwd);
  // 该会话可能仍有在途 turn（上一个实例退出/崩溃后留在常驻 host 里）。
  // 不取消、不接管，但必须在卡上说明，否则用户会把它当"卡住了"。
  //
  // 只有 DSH reader 的 isSessionActive() 是服务端的 running 事实。其他
  // reader 的同名方法只表示"最近一段时间有写入"，拿它当 turn 在跑会在
  // 每次自动恢复时误报。
  const stillRunning =
    config.defaultAgent === 'dsh'
      ? (() => {
          try {
            return startupReader.isSessionActive(sessionIdToResume, restoredCwd);
          } catch (err) {
            getLogger().warn(`[startup] isSessionActive failed: ${(err as Error).message}`);
            return false;
          }
        })()
      : false;
  if (stillRunning) {
    getLogger().warn(
      `[startup] session ${sessionIdToResume} still has a running turn; auto-resume card is a snapshot`,
    );
  }
  // 完整透传 usage（含 inputTokens/outputTokens/totalTokens），
  // 让 formatUsageStats 走真实值路径，与终态卡片//resume 卡片口径一致。
  const usage = content.usage;
  // Build auto-resume card and send to the user. Auto-resume is a
  // non-critical startup nicety: a sendWithRetry failure here (e.g.
  // transient feishu API error) must not crash the bridge via
  // main().catch → process.exit(1). Logger is already initialized.
  try {
    await sendAutoResumeCard(
      connector,
      restoredContact,
      restoredCwd,
      { sessionId: sessionIdToResume, summary: '' },
      {
        events: content.events,
        usage,
        aiTitle: content.aiTitle,
        recap: content.recap,
        displayTitle: content.displayTitle,
        agentKind: config.defaultAgent,
      },
      // Compact 能力探测与 bridge 侧一致（runner 有 runCompact 才渲染）。
      bridge.hasRunCompact(config.defaultAgent),
      stillRunning,
    );
  } catch (err) {
    getLogger().warn('[startup] sendAutoResumeCard failed:', err);
  }
}

/** 启动时静默检查版本（由 checkUpdateOnStartup 控制，默认关闭）。 */
async function checkUpdateOnStartupNotify(app: WiredApp): Promise<void> {
  try {
    const cachePath = path.join(app.configDir, 'update-cache.json');
    const { current, latest } = await checkLatestVersion({ cachePath });
    const hint = formatUpdateHint(current, latest);
    if (hint) {
      const contact = app.startupContactStore.getContact();
      const recipient = contact?.chatId ?? contact?.userId;
      if (recipient) {
        await app.connector.sendWithRetry(recipient, { text: hint });
      }
    }
  } catch (err) {
    // Non-fatal: startup check failure must not crash the bridge
    app.logger.warn(`[startup] update check failed: ${(err as Error).message}`);
  }
}

/**
 * 上次进程可能死在 DSH turn 中途：清掉残留的待执行 prompt，并对仍在跑的 turn 提示 owner（不自动
 * cancel——它可能是 Web UI 的 turn）。
 */
function reconcileDshInflightOnStartup(app: WiredApp): void {
  const dshConf = getAgentConfig(app.config, 'dsh');
  if (!dshConf) return;
  const contact = app.startupContactStore.getContact();
  const recipient = contact?.chatId ?? contact?.userId;
  void reconcileInflightDshRuns({
    store: new DshInflightStore(dshInflightPath(app.configDir)),
    client: new DshClient(dshConf.host ?? 'http://127.0.0.1:3080', {
      dshHome: dshConf.dshHome,
      token: dshConf.token,
      credentialsFile: dshConf.credentialsFile,
      // Host may be down: bound the probe instead of waiting the default 60s.
      requestTimeoutMs: 3_000,
    }),
    ...(recipient
      ? {
          notify: async (text: string) => {
            await app.connector.sendWithRetry(recipient, { text });
          },
        }
      : {}),
  }).catch((err: unknown) => {
    app.logger.warn(`[startup] dsh inflight reconcile failed: ${(err as Error).message}`);
  });
}

async function main() {
  if (process.argv[2] === 'send') {
    const { runSendCli } = await import('./send/client.js');
    process.exitCode = await runSendCli(process.argv.slice(3));
    return;
  }
  const cliArgs = parseCliArgs();
  if (await handleCliEarlyExit(cliArgs)) return;
  // `-c` 不带值：先交互选目录（必须在 resolveConfigDir / ensureConfig 之前，
  // 否则会在默认目录上生成模板或进入扫码向导）。
  await applyConfigDirPick(cliArgs);
  const boot = await bootstrap(cliArgs);
  const app = wire(boot);
  const { config, logger, connector, startupContactStore, binder } = app;
  process.on('exit', () => app.sendRuntime.stopSync());
  try {
    await app.sendRuntime.start();
  } catch (err) {
    logger.warn(`[send] local control endpoint unavailable: ${(err as Error).message}`);
  }

  // run 写回（init/turn_started/result）落盘走 1.5s 去抖；退出时同步收口，
  // 防止最近一次指针更新滞留窗口内（'exit' 钩子只能跑同步代码，
  // atomicWriteJson 是同步写，覆盖 SIGINT/SIGTERM/正常退出/uncaughtException）。
  process.on('exit', () => app.sessionStore.flushPendingPersist());

  try {
    await connector.connect();
  } catch (err) {
    logger.error('failed to connect to Feishu, check appId/appSecret:', err);
    process.exit(1);
  }

  if (binder.isBound()) {
    // 仅已绑定时发送启动通知；未绑定时不打扰（PIN 引导已在控制台输出）
    await sendStartupHello(connector, startupContactStore, { dev: app.cliArgs.dev });

    // 启动时静默检查版本（由 checkUpdateOnStartup 控制，默认关闭）
    if (config.checkUpdateOnStartup) {
      void checkUpdateOnStartupNotify(app);
    }
  }

  reconcileDshInflightOnStartup(app);

  await restoreLastSession(app);

  logger.info('lark-remote is running, press Ctrl+C to exit');
}

main().catch((err) => {
  getLogger().error('fatal error:', err);
  process.exit(1);
});
