import { z } from 'zod';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import YAML from 'yaml';
import { getLogger } from '../logger/index.js';
import { atomicWrite } from '../persistence/atomic-write.js';
import { AGENT_KINDS, type AgentKind } from '../agent-kinds.js';
export { getConfigDir } from './dir.js';

// Import constants from agent config files (SSOT: Layer 1 source)
import { KIMI_THINKING_EFFORTS } from './kimi-config.js';
import { warmEndpointModels } from './endpoint-models.js';

/** Valid effort values for Claude */
export const CLAUDE_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;

/** 'default' = 省略 --permission-mode；'manual' 是 CLI 的显式取值，二者不等价。 */
export const CLAUDE_PERMISSION_MODES = [
  'default',
  'acceptEdits',
  'auto',
  'bypassPermissions',
  'manual',
  'dontAsk',
  'plan',
] as const;

/** `pi --thinking` 全集；模型不支持时由 pi 自己夹取到最近一档。 */
export const PI_THINKING_LEVELS = [
  'off',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
] as const;

/** 默认值常量：schema 与 template 共享，避免双源不一致（G25 Magic Numbers）。 */
const DEFAULTS = {
  CLAUDE_MODEL: 'claude-opus-4-8',
  STOP_GRACE_MS: 5000,
  IDLE_WATCHDOG_MINUTES: 15,
  /** ACP/app-server 长静默（SubAgent/长思考）常见，默认 30 分钟。 */
  TURN_IDLE_TIMEOUT_MINUTES: 30,
  /** 审批超时默认 5 分钟（对齐 codex 红线：勿随意改短）。 */
  APPROVAL_TIMEOUT_MS: 5 * 60 * 1000,
  /** Claude 会话级空闲回收默认 30 分钟（对齐 codex appServer.idleTtlMs）。 */
  CLAUDE_IDLE_TTL_MINUTES: 30,
} as const;

/** SIGTERM→SIGKILL 宽限期（ms）；runner 与入口共用，避免再写字面量 5000。 */
export const DEFAULT_STOP_GRACE_MS = DEFAULTS.STOP_GRACE_MS;

/** Codex app-server turn idle timeout default (minutes). */
export const DEFAULT_TURN_IDLE_TIMEOUT_MINUTES = DEFAULTS.TURN_IDLE_TIMEOUT_MINUTES;

/** Approval timeout default (ms), shared by schema and bridge fallback. */
export const DEFAULT_APPROVAL_TIMEOUT_MS = DEFAULTS.APPROVAL_TIMEOUT_MS;

/** 飞书 SDK 不分片下载，>100MB 必报 234037，故上限取 100。 */
export const DEFAULT_INBOUND_MEDIA_DIR_NAME = '.lark-remote-temp';
export const DEFAULT_INBOUND_MEDIA_MAX_SIZE_MB = 100;

const FeishuConfigSchema = z.object({
  appId: z.string().min(1),
  appSecret: z.string().min(1),
});

const ClaudeConfigSchema = z.object({
  model: z.string().default(DEFAULTS.CLAUDE_MODEL),
  effort: z.enum(CLAUDE_EFFORTS).default('medium'),
  /** 官方 --permission-mode 枚举 + 'default'=省略参数；默认 auto（低风险
   *  放行、高风险走 run 卡审批），bypassPermissions 仍可选。 */
  permissionMode: z.enum(CLAUDE_PERMISSION_MODES).default('auto'),
  /** 审批超时（ms）：超时发 cancel 并中断 turn；0 = 立即过期，勿随意改短。 */
  approvalTimeoutMs: z.number().int().min(0).default(DEFAULTS.APPROVAL_TIMEOUT_MS),
  /** 会话级空闲回收（分钟）：turn 之间无新消息超过该窗口则停止长驻进程。 */
  idleTtlMinutes: z.number().int().min(0).default(DEFAULTS.CLAUDE_IDLE_TTL_MINUTES),
  stopGraceMs: z.number().int().min(0).default(DEFAULTS.STOP_GRACE_MS),
});

/** Codex app-server connection configuration. */
const CodexAppServerConfigSchema = z.object({
  /** Path to the codex binary for app-server mode. */
  binary: z.string().default('codex'),
  /** Request timeout in milliseconds. 0 = 不设超时（不是「0ms 即超时」）。 */
  requestTimeoutMs: z.number().int().min(0).default(60000),
  /** Idle TTL in milliseconds. 0 = 不回收常驻连接（对齐 claude.idleTtlMinutes）。 */
  idleTtlMs: z.number().int().min(0).default(1800000),
  /** Turn idle timeout in minutes: no app-server output for this long triggers
   *  turn/interrupt and fails the run. 0 disables the timeout. */
  turnIdleTimeoutMinutes: z.number().int().min(0).default(DEFAULT_TURN_IDLE_TIMEOUT_MINUTES),
});

/** ACP 子进程连接参数：opencode/kimi/codebuddy 字段一致，仅 binary 默认值不同。 */
function acpTransportSchema(defaultBinary: string) {
  return z
    .object({
      /** Path to the agent binary for ACP mode. */
      binary: z.string().default(defaultBinary),
      /** Request timeout in milliseconds. 0 = 不设超时（不是「0ms 即超时」）。 */
      requestTimeoutMs: z.number().int().min(0).default(60000),
      /** Idle TTL in milliseconds. 0 = 不回收常驻连接（对齐 claude.idleTtlMinutes）。 */
      idleTtlMs: z.number().int().min(0).default(1800000),
      /** Turn idle timeout in minutes (0 disables). */
      turnIdleTimeoutMinutes: z.number().int().min(0).default(DEFAULT_TURN_IDLE_TIMEOUT_MINUTES),
    })
    .optional();
}

/** Extra roots passed to session/new|resume (ACP additionalDirectories). */
const AdditionalDirectoriesSchema = z.array(z.string().min(1)).optional();

/** Codex-specific configuration. */
export const CodexConfigSchema = z.object({
  /** model to use. Undefined → codex reads from its config.toml. */
  model: z.string().optional(),
  /** model provider, e.g. 'volcengine-coding-plan'. Undefined → codex reads from its config.toml. */
  modelProvider: z.string().optional(),
  /** 档位按目录声明透传（含 none/Custom），故用字符串而非枚举。 */
  // codex 拒绝空串档位（ReasoningEffort::from_str "" → Err）
  reasoningEffort: z.string().min(1).optional(),
  /** Approval policy (Codex 官方 AskForApproval 标准值). 默认 on-request。 */
  approvalPolicy: z.enum(['untrusted', 'on-request', 'never']).default('on-request'),
  /** Sandbox mode (Codex 官方 SandboxMode 标准值). 默认 workspace-write。 */
  sandbox: z
    .enum(['read-only', 'workspace-write', 'danger-full-access'])
    .default('workspace-write'),
  /** App-server connection configuration. */
  appServer: CodexAppServerConfigSchema.optional(),
});

/** OpenCode-specific configuration (pure ACP mode: `opencode acp` over stdio). */
const OpencodeConfigSchema = z.object({
  /** Provider ID for the LLM backend. `opencode` is present in both v1 and v2
   *  catalogs; a user-selected provider/model overrides it. */
  providerID: z.string().default('opencode'),
  /** Model ID for the LLM backend. `big-pickle` exists in both v1 and v2. */
  modelID: z.string().default('big-pickle'),
  /** Session mode (opencode agent name): 'build' (default) or 'plan'. */
  mode: z.enum(['build', 'plan']).default('build'),
  /** Extra roots passed to session/new|resume (ACP additionalDirectories). */
  additionalDirectories: AdditionalDirectoriesSchema,
  /** ACP sub-configuration. The card exposes turnIdleTimeoutMinutes;
   *  binary/requestTimeoutMs/idleTtlMs are YAML-only engineering params. */
  acp: acpTransportSchema('opencode'),
});

/** pi 默认配置：schema default 与 runner 兜底共用，避免三抄漂移。 */
export const PI_DEFAULTS = {
  provider: 'Volcano',
  model: 'glm-5.2',
  thinking: 'medium',
  tools: 'read,bash,edit,write,grep,find,ls',
} as const;

/** Pi-specific configuration. pi is a spawn-per-message CLI like Claude. */
const PiConfigSchema = z.object({
  /** LLM provider, e.g. 'Volcano', 'anthropic', 'openai'. */
  provider: z.string().default(PI_DEFAULTS.provider),
  /** Model ID or alias, e.g. 'glm-5.2'. */
  model: z.string().default(PI_DEFAULTS.model),
  /** Thinking level: off/minimal/low/medium/high/xhigh/max（按模型能力夹取）。 */
  thinking: z.enum(PI_THINKING_LEVELS).default(PI_DEFAULTS.thinking),
  /** Comma-separated tool whitelist. */
  tools: z.string().default(PI_DEFAULTS.tools),
});

/** kimi 默认模型：schema default 与 runner 注册兜底共用。 */
export const KIMI_DEFAULTS = {
  model: 'kimi-code/k3',
} as const;

/** Kimi-specific configuration. Pure ACP mode (persistent `kimi acp` connection). */
const KimiConfigSchema = z.object({
  /** Model ID or alias, e.g. 'kimi-code/k3'. */
  model: z.string().default(KIMI_DEFAULTS.model),
  /** Thinking effort，取值见 KIMI_THINKING_EFFORTS（'low' | 'high' | 'max'）。 */
  thinkingEffort: z.enum(KIMI_THINKING_EFFORTS).default('max'),
  /** Permission mode: 'manual' (approve each), 'auto' (engine decides), 'yolo' (allow all). */
  permissionMode: z.enum(['manual', 'auto', 'yolo']).default('manual'),
  /** Extra roots passed to session/new|resume (ACP additionalDirectories). */
  additionalDirectories: AdditionalDirectoriesSchema,
  /** ACP sub-configuration. */
  acp: acpTransportSchema('kimi'),
});

/** DSH (DeepSeek Harness) Web Host default base URL. */
export const DEFAULT_DSH_HOST = 'http://127.0.0.1:3080';

/** DSH (DeepSeek Harness) Web Host connection config. */
const DshConfigSchema = z.object({
  /** DSH Web Host base URL (local). */
  host: z.string().url().default(DEFAULT_DSH_HOST),
  /** 未运行时由 lark-remote 后台拉起；false = 只连接已运行的 DSH。 */
  manageProcess: z.boolean().default(true),
  /** DSH 的 $DSH_HOME；默认 $DSH_HOME 或 ~/.dsh。用于启动锁和 DSH 日志目录。 */
  dshHome: z.string().optional(),
  /** DSH 可执行文件；默认 dsh。 */
  dshCommand: z.string().optional(),
  /** 等待 DSH 端口与 session 服务就绪的上限（毫秒）；后台拉起与外部已运行都适用。 */
  startTimeoutMs: z.number().int().min(1000).max(600000).default(30_000),
  /** 0.2.x URL token 兜底；常态由 credentialsFile 的 secret 铸 cookie。 */
  token: z.string().optional(),
  /** 默认 `$DSH_HOME/.credentials.yaml` 或 `~/.dsh/.credentials.yaml`。 */
  credentialsFile: z.string().optional(),
  /** 会话创建时固定，中途切换报 agent-preset-conflict；留空跟随服务端。 */
  agentPreset: z.string().optional(),
  /** 可在会话中切换；首次 run 前以 `/permission <preset>` 对齐，留空不干预。 */
  permissionPreset: z.string().optional(),
  /** 留空按旧语义归到 deepseek-official；清单随服务端目录变化，不硬编码。 */
  provider: z.string().optional(),
  /** 模型 ID。留空 = 跟随服务端默认。 */
  model: z.string().optional(),
  /** 档位跟随 models/catalog；留空跟随服务端默认。 */
  reasoningEffort: z.string().optional(),
});

/** 'default' = 省略 --permission-mode，其余为 CLI 官方枚举。 */
export const CODEBUDDY_PERMISSION_MODES = [
  'default',
  'acceptEdits',
  'bypassPermissions',
  'plan',
  'dontAsk',
  'auto',
  'fullAccess',
] as const;

/** CodeBuddy 默认配置（schema 与 runner 兜底共用）。model 不设默认：跟随
 *  CodeBuddy 自己的 settings.json。 */
export const CODEBUDDY_DEFAULTS = {
  permissionMode: 'default',
} as const;

/** CodeBuddy-specific configuration. Pure ACP mode (persistent `codebuddy --acp` connection). */
const CodebuddyConfigSchema = z.object({
  /** Model ID (e.g. 'hy4-preview'). Undefined → CodeBuddy reads its own settings.json. */
  model: z.string().optional(),
  /** Permission mode（官方 --permission-mode 枚举；'default' = 省略该参数）。 */
  permissionMode: z.enum(CODEBUDDY_PERMISSION_MODES).default(CODEBUDDY_DEFAULTS.permissionMode),
  /** Extra roots passed to session/new|resume (ACP additionalDirectories). */
  additionalDirectories: AdditionalDirectoriesSchema,
  /** ACP sub-configuration. Structurally mirrors kimi/opencode. */
  acp: acpTransportSchema('codebuddy'),
  /** 思考档位（ACP `thought_level`）：随目录变化，用字符串；未设 = 不下发。 */
  thinkingLevel: z.string().min(1).optional(),
  /** 沙箱（ACP `sandbox`）：true = sandbox-cli 隔离；未设 = 跟随默认 false。 */
  sandbox: z.boolean().optional(),
  /** 透传给 ACP 子进程的 env（如 CN 版 CODEBUDDY_INTERNET_ENVIRONMENT）。 */
  env: z.record(z.string(), z.string()).optional(),
});

/** ACP 用 camelCase；旧 snake_case 值由 normalizeQoderPermissionMode 归一。 */
export const QODER_PERMISSION_MODES = [
  'default',
  'acceptEdits',
  'auto',
  'dontAsk',
  'yolo',
] as const;

/** stream-json 时代的旧词汇 → ACP modeId（schema 兼容旧配置，runner 统一归一）。 */
const QODER_PERMISSION_MODE_LEGACY: Record<string, QoderPermissionMode> = {
  accept_edits: 'acceptEdits',
  bypass_permissions: 'yolo',
  dont_ask: 'dontAsk',
  // ACP 模式表无 plan，落到 default。
  plan: 'default',
};

type QoderPermissionMode = (typeof QODER_PERMISSION_MODES)[number];

/** 旧 snake_case 值 → ACP modeId；已是 ACP 词汇原样返回（未知值兜底 default）。 */
export function normalizeQoderPermissionMode(value: string): QoderPermissionMode {
  if ((QODER_PERMISSION_MODES as readonly string[]).includes(value)) {
    return value as QoderPermissionMode;
  }
  return QODER_PERMISSION_MODE_LEGACY[value] ?? 'default';
}

/** Qoder 默认配置（schema 与 runner 兜底共用）。model/reasoningEffort 跟随
 *  Qoder 自己的 settings.json。 */
export const QODER_DEFAULTS = {
  permissionMode: 'default',
  /** 会话级空闲回收默认 30 分钟（对齐 claude.idleTtlMinutes）。 */
  idleTtlMinutes: 30,
} as const;

/** Qoder-specific configuration. Generic CLI mode (long-lived stream-json session). */
const QoderConfigSchema = z.object({
  /** Model ID（如 'qfmodel'）。Undefined → Qoder 读自己的 settings.json。 */
  model: z.string().optional(),
  /** 档位集随 CLI 版本变化（qoder-config.ts 动态探测），故用宽松字符串；
   *  未设 → 不传 --reasoning-effort。 */
  reasoningEffort: z.string().min(1).optional(),
  /** ACP modeId；旧 snake_case 值仍接受，读取侧经 normalize 归一。 */
  permissionMode: z
    .enum([...QODER_PERMISSION_MODES, 'accept_edits', 'bypass_permissions', 'dont_ask', 'plan'])
    .default(QODER_DEFAULTS.permissionMode),
  /** Extra roots passed to session/new|resume (ACP additionalDirectories). */
  additionalDirectories: AdditionalDirectoriesSchema,
  /** 显式上下文窗口（--context-window，正整数 tokens）。缺省 = 跟随 CLI/模型默认。 */
  contextWindow: z.number().int().min(1).optional(),
  /** CLI 子配置。 */
  cli: z
    .object({
      /** Path to qoder binary. CN 版默认 `qodercn`，国际版可改 `qoder`。 */
      binary: z.string().default('qodercn'),
    })
    .optional(),
  /** 配置根目录（会话 jsonl 在 `<configDir>/projects/`）；缺省自动探测 CN→国际版。 */
  configDir: z.string().optional(),
  /** 会话级空闲回收（分钟）：turn 之间无新消息超过该窗口则停止长驻进程。 */
  idleTtlMinutes: z.number().int().min(0).default(QODER_DEFAULTS.idleTtlMinutes),
});

/** 首次启动的默认 agents 配置：codex 默认 app-server / on-request / workspace-write。 */
const DEFAULT_AGENTS_CONFIG = {
  codex: CodexConfigSchema.parse({}),
};

/** Agents configuration: per-agent settings keyed by agent kind. */
const AgentsConfigSchema = z.object({
  codex: CodexConfigSchema.default(DEFAULT_AGENTS_CONFIG.codex),
  opencode: OpencodeConfigSchema.optional(),
  pi: PiConfigSchema.optional(),
  kimi: KimiConfigSchema.optional(),
  dsh: DshConfigSchema.optional(),
  codebuddy: CodebuddyConfigSchema.optional(),
  qoder: QoderConfigSchema.optional(),
});

const IdleConfigSchema = z.object({
  /** 无 stdout 超过该窗口视为挂死，bridge 自动 stop 解除队列阻塞；0=关闭。 */
  watchdogMinutes: z.number().int().min(0).default(DEFAULTS.IDLE_WATCHDOG_MINUTES),
});

const LoggingConfigSchema = z.object({
  level: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
});

/** 入站媒体落盘配置（预留可配置，默认即可用）。 */
const InboundMediaConfigSchema = z.object({
  /** 是否启用图片/文件落盘。 */
  enabled: z.boolean().default(true),
  /** 落盘根目录名（位于当前 cwd 下）。 */
  dirName: z.string().min(1).default(DEFAULT_INBOUND_MEDIA_DIR_NAME),
  /** 单文件大小上限（MiB）。 */
  maxFileSizeMb: z.number().int().min(1).default(DEFAULT_INBOUND_MEDIA_MAX_SIZE_MB),
});

/** Git 只读观测配置；不写也能用默认值。 */
const GitConfigSchema = z.object({
  enabled: z.boolean().default(true),
  statusTimeoutMs: z.number().int().min(100).default(800),
  inventoryTimeoutMs: z.number().int().min(100).default(1000),
  snapshotTtlMs: z.number().int().min(0).default(5000),
  inventoryTtlMs: z.number().int().min(0).default(30000),
  /** Run 结束刷新 Snapshot + Inventory 的总预算。 */
  runEndBudgetMs: z.number().int().min(100).default(1000),
  maxWorktreesInStatus: z.number().int().min(1).default(5),
});

export type GitConfig = z.infer<typeof GitConfigSchema>;

export const AppConfigSchema = z.object({
  feishu: FeishuConfigSchema,
  /** Claude config (top-level; other agents live under `agents`). */
  claude: ClaudeConfigSchema.default(ClaudeConfigSchema.parse({})),
  /** Per-agent configuration for non-claude agents. 首次启动默认含 codex（app-server / workspace-write / on-request）。 */
  agents: AgentsConfigSchema.default(DEFAULT_AGENTS_CONFIG),
  idle: IdleConfigSchema.default(IdleConfigSchema.parse({})),
  logging: LoggingConfigSchema.default(LoggingConfigSchema.parse({})),
  /** 入站媒体（图片/文件）落盘配置。 */
  inboundMedia: InboundMediaConfigSchema.default(InboundMediaConfigSchema.parse({})),
  /** Git 只读观测（状态栏 / worktree 发现）。 */
  git: GitConfigSchema.default(GitConfigSchema.parse({})),
  /** Default agent for new runs. */
  defaultAgent: z.enum(AGENT_KINDS).default('claude'),
  /** Check for updates on lark-remote startup (default: false). */
  checkUpdateOnStartup: z.boolean().default(false),
});

export type AppConfig = z.infer<typeof AppConfigSchema>;

const TEMPLATE = `feishu:
  appId: ""
  appSecret: ""

claude:
  model: ${DEFAULTS.CLAUDE_MODEL}
  effort: medium
  permissionMode: auto
  approvalTimeoutMs: ${DEFAULTS.APPROVAL_TIMEOUT_MS}
  idleTtlMinutes: ${DEFAULTS.CLAUDE_IDLE_TTL_MINUTES}
  stopGraceMs: ${DEFAULTS.STOP_GRACE_MS}

idle:
  watchdogMinutes: ${DEFAULTS.IDLE_WATCHDOG_MINUTES}

logging:
  level: info

git:
  enabled: true
  statusTimeoutMs: 800
  inventoryTimeoutMs: 1000
  snapshotTtlMs: 5000
  inventoryTtlMs: 30000
  runEndBudgetMs: 1000
  maxWorktreesInStatus: 5

defaultAgent: claude
`;

/** 把旧 agentChoices 中缺失的字段补进 agents 后整段删除，防止清空值被回填。 */
const LEGACY_AGENT_CHOICE_FIELDS: Record<string, readonly (readonly [string, string])[]> = {
  codex: [
    ['model', 'model'],
    ['modelProvider', 'modelProvider'],
  ],
  pi: [
    ['model', 'model'],
    ['provider', 'provider'],
    ['thinking', 'thinking'],
  ],
  opencode: [
    ['modelID', 'modelID'],
    ['providerID', 'providerID'],
  ],
  kimi: [
    ['model', 'model'],
    ['thinkingEffort', 'thinkingEffort'],
  ],
  codebuddy: [
    ['model', 'model'],
    ['permissionMode', 'permissionMode'],
    ['thinkingLevel', 'thinkingLevel'],
    ['sandbox', 'sandbox'],
  ],
  qoder: [
    ['model', 'model'],
    ['reasoningEffort', 'reasoningEffort'],
    ['permissionMode', 'permissionMode'],
  ],
};

function migrateLegacyAgentChoices(parsed: unknown): void {
  if (!parsed || typeof parsed !== 'object') return;
  const root = parsed as Record<string, unknown>;
  const choices = root.agentChoices;
  delete root.agentChoices;
  if (!choices || typeof choices !== 'object') return;

  let agents = root.agents;
  if (!agents || typeof agents !== 'object') {
    agents = {};
    root.agents = agents;
  }
  const agentsRecord = agents as Record<string, unknown>;
  const choicesRecord = choices as Record<string, unknown>;

  for (const [agent, fields] of Object.entries(LEGACY_AGENT_CHOICE_FIELDS)) {
    const chosen = choicesRecord[agent];
    if (!chosen || typeof chosen !== 'object') continue;
    let slot = agentsRecord[agent];
    if (!slot || typeof slot !== 'object') {
      slot = {};
      agentsRecord[agent] = slot;
    }
    const target = slot as Record<string, unknown>;
    const source = chosen as Record<string, unknown>;
    for (const [configKey, choicesKey] of fields) {
      const value = source[choicesKey];
      if (target[configKey] === undefined && value) target[configKey] = value;
    }
  }
}

export function loadConfig(configPath: string): AppConfig {
  if (!fs.existsSync(configPath)) {
    const dir = path.dirname(configPath);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(configPath, TEMPLATE, 'utf-8');
    console.error(`[lark-remote] config template generated at ${configPath}`);
    console.error('[lark-remote] please fill in feishu.appId and feishu.appSecret, then restart');
    process.exit(1);
  }

  const raw = fs.readFileSync(configPath, 'utf-8');
  // 此时 logger 尚未初始化，必须与校验失败同路径输出到终端后退出。
  let parsed: unknown;
  try {
    parsed = YAML.parse(raw);
  } catch (err) {
    console.error(`[lark-remote] config YAML parse failed at ${configPath}:`);
    console.error(`  ${(err as Error).message}`);
    process.exit(1);
  }

  migrateLegacyAgentChoices(parsed);
  const result = AppConfigSchema.safeParse(parsed);
  if (!result.success) {
    const errors = result.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n');
    console.error(`[lark-remote] config validation failed:\n${errors}`);
    process.exit(1);
  }

  const config = result.data;
  return config;
}

/** 这些前缀映射到 agents.<key>；claude. 保持顶层。 */
const AGENT_PREFIXES = ['pi', 'codex', 'opencode', 'kimi', 'dsh', 'codebuddy', 'qoder'] as const;

/** 卡片短 key → schema 路径；config 与 router 共用。 */
export function mapAgentKey(key: string): string {
  const firstDot = key.indexOf('.');
  const prefix = firstDot === -1 ? key : key.slice(0, firstDot);
  if (AGENT_PREFIXES.includes(prefix as (typeof AGENT_PREFIXES)[number])) {
    return `agents.${key}`;
  }
  return key;
}

/** 字符串值按 YAML 口径转 boolean / number / string（支持负数与小数）。 */
function coerceValue(raw: string): string | number | boolean {
  const lower = raw.toLowerCase();
  if (lower === 'true') return true;
  if (lower === 'false') return false;
  if (/^-?\d+$/.test(raw)) return Number(raw);
  if (/^-?\d+\.\d+$/.test(raw)) return Number(raw);
  return raw;
}

/** 拒绝原型链段：`__proto__.x` 会污染整个进程。写/删/读三路径统一校验。 */
function assertSafeKeyPart(part: string): void {
  if (part === '__proto__' || part === 'prototype' || part === 'constructor') {
    throw new Error(`[lark-remote] invalid config key segment: '${part}'`);
  }
}

/** 下钻到父容器；create=false 时缺失/非对象段返回 undefined。 */
function walkNestedContainer(
  target: unknown,
  parts: string[],
  create: boolean,
): Record<string, unknown> | undefined {
  let current = target as Record<string, unknown>;
  for (let i = 0; i < parts.length - 1; i++) {
    assertSafeKeyPart(parts[i]);
    const next = current[parts[i]];
    if (next == null || typeof next !== 'object') {
      if (!create) return undefined;
      current[parts[i]] = {};
    }
    current = current[parts[i]] as Record<string, unknown>;
  }
  return current;
}

interface NestedKeyTarget {
  container: Record<string, unknown>;
  lastPart: string;
}

/** 解析 dot-separated key 的父容器与最后一段，并校验最后一段。 */
function resolveNestedKey(
  target: unknown,
  key: string,
  create: boolean,
): NestedKeyTarget | undefined {
  const parts = key.split('.');
  const container = walkNestedContainer(target, parts, create);
  if (!container) return undefined;
  const lastPart = parts[parts.length - 1];
  assertSafeKeyPart(lastPart);
  return { container, lastPart };
}

/** 按 dot key 写内存对象；value=undefined 表示删除该键。 */
export function setNestedValue(target: AppConfig, key: string, value: unknown): void {
  const resolved = resolveNestedKey(target, mapAgentKey(key), true);
  if (!resolved) return;
  if (value === undefined) {
    delete resolved.container[resolved.lastPart];
  } else {
    resolved.container[resolved.lastPart] = value;
  }
}

/** Get a nested value from config by dot-separated key, e.g. "feishu.appId" */
export function getConfigValue(config: AppConfig, key: string): unknown {
  const resolved = resolveNestedKey(config, key, false);
  return resolved?.container[resolved.lastPart];
}

/** Set a nested value in config by dot-separated key, write back to YAML file */
export function setConfigValue(
  configPath: string,
  config: AppConfig,
  key: string,
  value: string,
): AppConfig {
  return setConfigValues(configPath, config, { [key]: value });
}

/** 在 draft 副本上批量修改，校验通过后一次写盘。 */
export function setConfigValues(
  configPath: string,
  config: AppConfig,
  updates: Record<string, string | undefined>,
): AppConfig {
  const draft = structuredClone(config);

  for (const [key, value] of Object.entries(updates)) {
    if (value === undefined) {
      // undefined 表示删除该键（如清空 reasoningEffort），
      // 不能写 "undefined" 字面量进 config.yaml
      deleteNestedValue(draft, key);
    } else {
      setNestedValue(draft, key, coerceValue(value));
    }
  }

  // 不能用 loadConfig：它会 process.exit 杀死 bridge。
  const result = AppConfigSchema.safeParse(draft);
  if (!result.success) {
    const errors = result.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`[lark-remote] config validation failed:\n${errors}`);
  }

  atomicWrite(configPath, renderConfigPatch(configPath, updates, result.data));
  return result.data;
}

/** 在原文上 setIn，保留注释与未知键；原文不可读时整份 stringify。 */
function renderConfigPatch(
  configPath: string,
  updates: Record<string, string | undefined>,
  validated: AppConfig,
): string {
  let doc: ReturnType<typeof YAML.parseDocument>;
  try {
    doc = YAML.parseDocument(fs.readFileSync(configPath, 'utf-8'), { prettyErrors: true });
    if (doc.errors.length > 0) throw new Error(doc.errors[0].message);
  } catch (err) {
    getLogger().warn(
      `[config] existing file unusable, rewriting from validated config: ${(err as Error).message}`,
    );
    return YAML.stringify(validated);
  }
  // 已删除的旧字段：下一次写盘顺手清掉，避免 config.yaml 永远留一段失效配置。
  if (YAML.isMap(doc.contents)) doc.deleteIn(['agentChoices']);
  for (const [key, value] of Object.entries(updates)) {
    const parts = mapAgentKey(key).split('.');
    if (value === undefined) {
      doc.deleteIn(parts);
      continue;
    }
    // 只写校验后仍存在的键，避免把 schema 不认识的垃圾写进用户配置。
    const accepted = getConfigValue(validated, parts.join('.'));
    if (accepted === undefined) {
      getLogger().warn(`[config] save payload key not in schema, not written: ${key}`);
      continue;
    }
    doc.setIn(parts, accepted);
  }
  return doc.toString();
}

/** 按 dot-separated key 删除嵌套值（不存在的键静默忽略）。 */
function deleteNestedValue(target: AppConfig, key: string): void {
  const resolved = resolveNestedKey(target, mapAgentKey(key), false);
  if (!resolved) return;
  delete resolved.container[resolved.lastPart];
}

/** Type helpers for agent config (used by getAgentConfig). */
type ClaudeConfig = z.infer<typeof ClaudeConfigSchema>;
type CodexConfig = z.infer<typeof CodexConfigSchema>;
type OpencodeConfig = z.infer<typeof OpencodeConfigSchema>;
type PiConfig = z.infer<typeof PiConfigSchema>;
type KimiConfig = z.infer<typeof KimiConfigSchema>;
export type DshConfig = z.infer<typeof DshConfigSchema>;
type CodebuddyConfig = z.infer<typeof CodebuddyConfigSchema>;
type QoderConfig = z.infer<typeof QoderConfigSchema>;

/** Get configuration for a specific agent. Falls back to defaults if not configured. */
export function getAgentConfig(config: AppConfig, kind: 'claude'): ClaudeConfig;
export function getAgentConfig(config: AppConfig, kind: 'codex'): CodexConfig | undefined;
export function getAgentConfig(config: AppConfig, kind: 'opencode'): OpencodeConfig | undefined;
export function getAgentConfig(config: AppConfig, kind: 'pi'): PiConfig | undefined;
export function getAgentConfig(config: AppConfig, kind: 'kimi'): KimiConfig | undefined;
export function getAgentConfig(config: AppConfig, kind: 'dsh'): DshConfig | undefined;
export function getAgentConfig(config: AppConfig, kind: 'codebuddy'): CodebuddyConfig | undefined;
export function getAgentConfig(config: AppConfig, kind: 'qoder'): QoderConfig | undefined;
export function getAgentConfig(
  config: AppConfig,
  kind: AgentKind,
):
  | ClaudeConfig
  | CodexConfig
  | OpencodeConfig
  | PiConfig
  | KimiConfig
  | DshConfig
  | CodebuddyConfig
  | QoderConfig
  | undefined {
  if (kind === 'claude') {
    return config.claude;
  }
  return config.agents?.[kind];
}

/** `CLAUDE_SETTINGS_PATH` 优先，其次 `~/.claude/settings.json`。 */
export function resolveClaudeSettingsPath(): string | undefined {
  const envPath = process.env.CLAUDE_SETTINGS_PATH;
  if (envPath && fs.existsSync(envPath)) return envPath;
  const defaultPath = path.join(os.homedir(), '.claude', 'settings.json');
  return fs.existsSync(defaultPath) ? defaultPath : undefined;
}

/** Claude settings.json 的 env：模型名、自定义 base URL 与凭据。 */
interface ClaudeSettingsEnv {
  /** env 里所有以 MODEL 结尾的值（去重）：用户手填过的模型名。 */
  models: string[];
  /** 自定义 Anthropic 兼容端点；用官方 API 时为 undefined。 */
  endpoint?: { baseUrl: string; apiKey?: string };
}

/** 只有自定义 base URL 时才返回端点与动态模型清单。 */
function readClaudeSettingsEnv(settingsPath: string): ClaudeSettingsEnv {
  const empty: ClaudeSettingsEnv = { models: [] };
  if (!settingsPath) return empty;

  try {
    const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf-8'));
    if (!settings.env || typeof settings.env !== 'object') return empty;
    const env = settings.env as Record<string, unknown>;

    const baseUrl = str(env.ANTHROPIC_BASE_URL) || str(env.CLAUDE_CODE_BASE_URL) || '';
    if (!baseUrl) return empty;

    const modelSet = new Set<string>();
    for (const [key, value] of Object.entries(env)) {
      if (!key.endsWith('MODEL')) continue;
      const model = str(value);
      if (model) modelSet.add(model);
    }

    return {
      models: Array.from(modelSet),
      endpoint: {
        baseUrl,
        apiKey: str(env.ANTHROPIC_AUTH_TOKEN) || str(env.ANTHROPIC_API_KEY) || undefined,
      },
    };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return empty;
    getLogger().warn(`[config] readClaudeSettingsEnv failed for ${settingsPath}: ${err}`);
    return empty;
  }
}

/** 非空字符串，其余（含非字符串）一律空串。 */
function str(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** 所有以 MODEL 结尾的 env 值去重；无自定义 base URL 时为空。 */
export function getModelOptionsFromSettings(settingsPath: string): string[] {
  return readClaudeSettingsEnv(settingsPath).models;
}

/** 自定义端点；凭据只用于请求头，不落日志。 */
export function getClaudeSettingsEndpoint(
  settingsPath: string,
): { baseUrl: string; apiKey?: string } | undefined {
  return readClaudeSettingsEnv(settingsPath).endpoint;
}

/** 启动预热：指向自定义 base 时后台探一次模型清单，让首开 /config 命中缓存。 */
export function warmClaudeEndpointModels(): void {
  const settingsPath = resolveClaudeSettingsPath();
  const endpoint = settingsPath ? getClaudeSettingsEndpoint(settingsPath) : undefined;
  if (!endpoint) return;
  warmEndpointModels({ ...endpoint, anthropic: true });
}
