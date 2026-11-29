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

/**
 * Claude 的权限模式取值：'default' 之外都是 CLI `--permission-mode` 的真实枚举
 * （claude --help：acceptEdits | auto | bypassPermissions | manual
 * | dontAsk | plan）。
 * 'default' 是本项目自造的值，不是 CLI 的取值 —— 它表示"不传 --permission-mode"，
 * 由 CLI 自己决定默认模式，转换在 runner/claude/session.ts 的 spawn 参数处。
 * 'manual' 与 'default' 不是别名关系：一个是显式传给 CLI 的取值，一个是省略该参数，
 * schema 保留两者只为兼容旧配置（UI 下拉的处理见 router/config/claude.ts）。
 */
export const CLAUDE_PERMISSION_MODES = [
  'default',
  'acceptEdits',
  'auto',
  'bypassPermissions',
  'manual',
  'dontAsk',
  'plan',
] as const;

/**
 * Valid thinking levels for Pi：与 `pi --thinking` 的合法取值一致（pi 0.80.6 起
 * 新增 max）。各模型实际支持的档位不同（例如 glm-5.3 只有 low/high/max），
 * 下发不受支持的档位时 pi 自己夹取到最近一档，不会报错，所以这里列全集。
 */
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
  /** ACP/app-server turn idle 超时默认 30 分钟：Kimi/opencode/codex 常因
   *  等待 SubAgent 或长思考长时间静默，10 分钟会误杀正常进行中的 run。 */
  TURN_IDLE_TIMEOUT_MINUTES: 30,
  /** 审批超时默认 5 分钟（对齐 codex 红线：勿随意改短）。 */
  APPROVAL_TIMEOUT_MS: 5 * 60 * 1000,
  /** Claude 会话级空闲回收默认 30 分钟（对齐 codex appServer.idleTtlMs）。 */
  CLAUDE_IDLE_TTL_MINUTES: 30,
} as const;

/**
 * Default SIGTERM→SIGKILL grace period (ms). Exported so runners (SpawningRunner)
 * and config-loading paths (src/index.ts) can reuse the same source of truth
 * instead of re-literalizing `5000` (Clean Code G25).
 */
export const DEFAULT_STOP_GRACE_MS = DEFAULTS.STOP_GRACE_MS;

/** Codex app-server turn idle timeout default (minutes). */
export const DEFAULT_TURN_IDLE_TIMEOUT_MINUTES = DEFAULTS.TURN_IDLE_TIMEOUT_MINUTES;

/** Approval timeout default (ms), shared by schema and bridge fallback. */
export const DEFAULT_APPROVAL_TIMEOUT_MS = DEFAULTS.APPROVAL_TIMEOUT_MS;

/**
 * 入站媒体默认配置（schema 默认与 connector 兜底共用，避免双源漂移）。
 *
 * 单文件上限默认 100MB：50MB 对视频偏小（mp4 会被丢弃）。
 * 注意飞书侧 `type=file` 超过 100MB 必须用 Range 分片下载，而 SDK 的
 * `downloadResourceToFile` 不分片（必报 234037），所以 100 是实际可用上限
 * （inbound-message-matrix.md §4 第 4 条）。
 */
export const DEFAULT_INBOUND_MEDIA_DIR_NAME = '.lark-remote-temp';
export const DEFAULT_INBOUND_MEDIA_MAX_SIZE_MB = 100;

const FeishuConfigSchema = z.object({
  appId: z.string().min(1),
  appSecret: z.string().min(1),
});

const ClaudeConfigSchema = z.object({
  model: z.string().default(DEFAULTS.CLAUDE_MODEL),
  effort: z.enum(CLAUDE_EFFORTS).default('medium'),
  /**
   * Claude 权限模式（官方 --permission-mode 枚举 + 'default'=省略该参数）。
   * 默认 auto：低风险操作自动放行，高风险操作走审批（control_request →
   * run 卡审批区）；bypassPermissions 仍可选，但不再是默认值。
   */
  permissionMode: z.enum(CLAUDE_PERMISSION_MODES).default('auto'),
  /** 审批请求超时（ms），默认 5 分钟；超时自动发送 cancel 并中断 turn。
   *  0 = 立即过期（fail-fast，避免审批永久挂起），不推荐；勿随意改短。 */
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

/** Codex-specific configuration. */
export const CodexConfigSchema = z.object({
  /** model to use. Undefined → codex reads from its config.toml. */
  model: z.string().optional(),
  /** model provider, e.g. 'volcengine-coding-plan'. Undefined → codex reads from its config.toml. */
  modelProvider: z.string().optional(),
  /**
   * Reasoning effort level。codex 标准档位 minimal/low/medium/high/xhigh/max/ultra
   * 之外还接受 none 与模型自定义值（ReasoningEffort::Custom），目录声明什么就存什么
   * 故用字符串而非枚举。
   */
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
  additionalDirectories: z.array(z.string().min(1)).optional(),
  /** ACP sub-configuration. Structurally mirrors kimi: the card exposes
   *  turnIdleTimeoutMinutes; binary/requestTimeoutMs/idleTtlMs are YAML-only
   *  engineering params. */
  acp: z
    .object({
      /** Path to opencode binary for ACP mode. */
      binary: z.string().default('opencode'),
      /** Request timeout in milliseconds. 0 = 不设超时（不是「0ms 即超时」）。 */
      requestTimeoutMs: z.number().int().min(0).default(60000),
      /** Idle TTL in milliseconds. 0 = 不回收常驻连接（对齐 claude.idleTtlMinutes）。 */
      idleTtlMs: z.number().int().min(0).default(1800000),
      /** Turn idle timeout in minutes (0 disables). */
      turnIdleTimeoutMinutes: z.number().int().min(0).default(DEFAULT_TURN_IDLE_TIMEOUT_MINUTES),
    })
    .optional(),
});

/**
 * pi 默认配置：schema default、src/index.ts 注册兜底与 runner 构造器兜底
 * 三处共用，避免三抄漂移。
 */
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

/** kimi 默认模型：schema default 与 src/index.ts 注册兜底共用，避免双抄漂移。 */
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
  additionalDirectories: z.array(z.string().min(1)).optional(),
  /** ACP sub-configuration. */
  acp: z
    .object({
      /** Path to kimi binary for ACP mode. */
      binary: z.string().default('kimi'),
      /** Request timeout in milliseconds. 0 = 不设超时（不是「0ms 即超时」）。 */
      requestTimeoutMs: z.number().int().min(0).default(60000),
      /** Idle TTL in milliseconds. 0 = 不回收常驻连接（对齐 claude.idleTtlMinutes）。 */
      idleTtlMs: z.number().int().min(0).default(1800000),
      /** Turn idle timeout in minutes (0 disables). */
      turnIdleTimeoutMinutes: z.number().int().min(0).default(DEFAULT_TURN_IDLE_TIMEOUT_MINUTES),
    })
    .optional(),
});

/** DSH (DeepSeek Harness) Web Host default base URL. */
export const DEFAULT_DSH_HOST = 'http://127.0.0.1:3080';

/** DSH (DeepSeek Harness) Web Host connection config. */
const DshConfigSchema = z.object({
  /** DSH Web Host base URL (local). */
  host: z.string().url().default(DEFAULT_DSH_HOST),
  /**
   * 全局 DSH 未运行时是否由 lark-remote 后台拉起（detached，lark-remote
   * 退出后继续运行）。默认 true；设为 false 时只连接已运行的 DSH。
   */
  manageProcess: z.boolean().default(true),
  /** DSH 的 $DSH_HOME；默认 $DSH_HOME 或 ~/.dsh。用于启动锁和 DSH 日志目录。 */
  dshHome: z.string().optional(),
  /** DSH 可执行文件；默认 dsh。 */
  dshCommand: z.string().optional(),
  /** 等待 DSH 端口与 session 服务就绪的上限（毫秒）；后台拉起与外部已运行都适用。 */
  startTimeoutMs: z.number().int().min(1000).max(600000).default(30_000),
  /**
   * DSH Web launch token (0.2.x requires auth). Paste the token from the URL
   * printed by `dsh web`, or the whole URL — the client extracts `token`.
   * Optional fallback: normally lark-remote mints cookies from the durable
   * DSH browser-session secret instead.
   */
  token: z.string().optional(),
  /**
   * DSH credentials file containing the durable browser-session signing
   * secret. Defaults to `$DSH_HOME/.credentials.yaml` or
   * `~/.dsh/.credentials.yaml`. Reading that secret lets lark-remote mint a
   * fresh browser cookie after an external `dsh web` restart.
   */
  credentialsFile: z.string().optional(),
  /**
   * Session preset（agentPreset）。preset 在 session 创建时固定，中途切换会被
   * 服务端拒绝（agent-preset-conflict）。留空 = 跟随服务端默认（不传 agentPreset）。
   * 枚举不在此硬编码：preset 清单随 DSH profile bundle 变化，合法性由配置卡下拉
   * 控制 + 运行时 DSH API 报错兜底。
   */
  agentPreset: z.string().optional(),
  /**
   * 权限预设（沙箱模式 + 审批策略）。与 agentPreset 不同，它可以在会话中
   * 切换；lark-remote 会在会话首次 run 前执行一次 `/permission <preset>`
   * 对齐。留空 = 不干预，跟随 DSH 当前会话/服务端默认。
   */
  permissionPreset: z.string().optional(),
  /**
   * 模型服务商（DSH provider route）。取值来自 `session/modelCatalog` 的
   * `groups[].id`，例如 deepseek-official / deepseek-account / anthropic。
   * 留空 = 兼容旧配置：按 deepseek-official 处理（与 provider 硬编码时代的
   * 行为一致）。枚举不在此硬编码：provider 清单随 DSH profile bundle 与
   * 用户配置变化。
   */
  provider: z.string().optional(),
  /** 模型 ID。留空 = 跟随服务端默认。 */
  model: z.string().optional(),
  /**
   * 推理强度（off / low / high / max，跟随 session/modelCatalog 实际档位）。留空 = 跟随
   * 服务端默认。枚举不硬编码（理由同上 agentPreset）。
   */
  reasoningEffort: z.string().optional(),
});

/**
 * CodeBuddy 的权限模式取值：CLI `--permission-mode` 的官方枚举
 * （acceptEdits | bypassPermissions | default | plan | dontAsk | auto）。
 * 'default' 表示「不传 --permission-mode」（与 claude 的同名词义一致），
 * 转换在 runner/codebuddy/acp/runner.ts 的会话设置处。
 */
export const CODEBUDDY_PERMISSION_MODES = [
  'default',
  'acceptEdits',
  'bypassPermissions',
  'plan',
  'dontAsk',
  'auto',
  'fullAccess',
] as const;

/**
 * CodeBuddy 默认配置：schema default、src/index.ts 注册兜底与 runner 构造器兜底
 * 三处共用（同 PI_DEFAULTS / KIMI_DEFAULTS 口径）。model 不设默认：缺省时跟随
 * CodeBuddy 自己的 settings.json。
 */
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
  additionalDirectories: z.array(z.string().min(1)).optional(),
  /** ACP sub-configuration. Structurally mirrors kimi/opencode. */
  acp: z
    .object({
      /** Path to codebuddy binary for ACP mode. */
      binary: z.string().default('codebuddy'),
      /** Request timeout in milliseconds. 0 = 不设超时（不是「0ms 即超时」）。 */
      requestTimeoutMs: z.number().int().min(0).default(60000),
      /** Idle TTL in milliseconds. 0 = 不回收常驻连接（对齐 claude.idleTtlMinutes）。 */
      idleTtlMs: z.number().int().min(0).default(1800000),
      /** Turn idle timeout in minutes (0 disables). */
      turnIdleTimeoutMinutes: z.number().int().min(0).default(DEFAULT_TURN_IDLE_TIMEOUT_MINUTES),
    })
    .optional(),
  /**
   * 思考档位（ACP configId `thought_level`）。取值随模型/版本目录变化
   * （真机 2.142.0 观测 8 档：enabled/disabled/minimal..max），故用字符串
   * 而非枚举（同 codex reasoningEffort 口径）。Undefined = 不下发。
   */
  thinkingLevel: z.string().min(1).optional(),
  /**
   * 沙箱（ACP configId `sandbox`）：true = Bash 跑在 sandbox-cli 隔离层。
   * Undefined = 不下发，跟随 CodeBuddy 默认（false）。
   */
  sandbox: z.boolean().optional(),
  /**
   * 透传给 ACP 子进程的环境变量（如 CodeBuddy CN 版需要的
   * CODEBUDDY_INTERNET_ENVIRONMENT=internal）。键值原样传递，不校验语义。
   */
  env: z.record(z.string(), z.string()).optional(),
});

/**
 * Qoder 的权限模式取值：CLI `--permission-mode` 的官方枚举是 snake_case
 * （default | plan | auto | bypass_permissions | accept_edits | dont_ask），
 * Qoder 已切 ACP 传输（`qodercn --acp`）：卡片与 session/set_mode 用 ACP 原生
 * camelCase 词汇（1.1.84 session/new 实测 availableModes）。stream-json 时代的
 * snake_case 旧值经 normalizeQoderPermissionMode 归一（schema 仍接受旧值）；
 * 'plan' 无 ACP 对应模式，归一为 'default'。
 */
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
  // 旧 'plan' 在 ACP 模式表里不存在（1.1.84 实测五档），落到 default 最接近
  // 「不越权」的原语义。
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

/**
 * Qoder 默认配置：schema default、src/index.ts 注册兜底与 runner 构造器兜底
 * 三处共用。model / reasoningEffort 不设默认：缺省时跟随 Qoder 自己的
 * settings.json。
 */
export const QODER_DEFAULTS = {
  permissionMode: 'default',
  /** 会话级空闲回收默认 30 分钟（对齐 claude.idleTtlMinutes）。 */
  idleTtlMinutes: 30,
} as const;

/** Qoder-specific configuration. Generic CLI mode (long-lived stream-json session). */
const QoderConfigSchema = z.object({
  /** Model ID（如 'qfmodel'）。Undefined → Qoder 读自己的 settings.json。 */
  model: z.string().optional(),
  /**
   * 推理强度。档位集随 CLI 版本变化（卡片下拉动态探测，见
   * qoder-config.ts），schema 保持宽松字符串（同 codex reasoningEffort
   * 口径）。Undefined → 跟随 Qoder 默认（不传 --reasoning-effort）。
   */
  reasoningEffort: z.string().min(1).optional(),
  /**
   * Permission mode（ACP modeId 词汇；stream-json 时代的 snake_case 旧值仍
   * 接受，读取侧经 normalizeQoderPermissionMode 归一）。
   */
  permissionMode: z
    .enum([...QODER_PERMISSION_MODES, 'accept_edits', 'bypass_permissions', 'dont_ask', 'plan'])
    .default(QODER_DEFAULTS.permissionMode),
  /** Extra roots passed to session/new|resume (ACP additionalDirectories). */
  additionalDirectories: z.array(z.string().min(1)).optional(),
  /** 显式上下文窗口（--context-window，正整数 tokens）。缺省 = 跟随 CLI/模型默认。 */
  contextWindow: z.number().int().min(1).optional(),
  /** CLI 子配置。 */
  cli: z
    .object({
      /** Path to qoder binary. CN 版默认 `qodercn`，国际版可改 `qoder`。 */
      binary: z.string().default('qodercn'),
    })
    .optional(),
  /**
   * Qoder 配置根目录（会话 jsonl 在 `<configDir>/projects/` 下）。CN 版默认
   * `~/.qoder-cn`、国际版 `~/.qoder`；缺省时按该顺序自动探测。
   */
  configDir: z.string().optional(),
  /** 会话级空闲回收（分钟）：turn 之间无新消息超过该窗口则停止长驻进程。 */
  idleTtlMinutes: z.number().int().min(0).default(QODER_DEFAULTS.idleTtlMinutes),
  stopGraceMs: z.number().int().min(0).default(DEFAULTS.STOP_GRACE_MS),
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
  /**
   * Idle watchdog 超时窗口（分钟）。Claude run 在此时间内无 stdout 事件则被
   * 视为挂死，bridge 自动 runner.stop() 解除串行队列阻塞（§9.12）。
   * 0 = 关闭 watchdog（不推荐，单次卡死会永久阻塞队列）。
   */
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

defaultAgent: claude
`;

/**
 * 旧配置迁移：agentChoices 曾是 agents.<agent> 的第二份拷贝，现已删除。
 * 按旧 resolveAgentChoices 的优先级把缺失字段补进 agents 槽位，再丢弃整段
 * agentChoices —— 保留它会让用户清空的字段在重启后被旧值填回。
 */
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
  // YAML 语法错误（tab 缩进等）必须与校验失败同路径（console.error + exit）：
  // 直接上抛会冒到 main().catch——此时 logger 尚未 initLogger，getLogger()
  // 写的是默认目录的自定义 --config-dir 对不上，且 logger 只写文件，终端
  // 零输出，用户只看到进程无声退出。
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

/**
 * Agent key 前缀，这些前缀的 key 会映射到 `agents.<key>` 路径下。
 * `claude.` 保持顶层（不映射到 agents.claude）。
 */
const AGENT_PREFIXES = ['pi', 'codex', 'opencode', 'kimi', 'dsh', 'codebuddy', 'qoder'] as const;

/**
 * 将卡片短 key 映射到 schema 期望的路径：
 *   pi.xxx       → agents.pi.xxx
 *   codex.xxx    → agents.codex.xxx
 *   opencode.xxx → agents.opencode.xxx
 *   claude.xxx   → claude.xxx （顶层）
 *   其他         → 原样返回
 *
 * config 与 router 共用此函数（G11 Inconsistency 修复）。
 */
export function mapAgentKey(key: string): string {
  const firstDot = key.indexOf('.');
  const prefix = firstDot === -1 ? key : key.slice(0, firstDot);
  if (AGENT_PREFIXES.includes(prefix as (typeof AGENT_PREFIXES)[number])) {
    return `agents.${key}`;
  }
  return key;
}

/**
 * 将字符串值强制转换为合适的类型（boolean / number / string）。
 * 支持 case-insensitive 的 'true'/'false'，以及整数和浮点数（含负数）。
 */
function coerceValue(raw: string): string | number | boolean {
  const lower = raw.toLowerCase();
  if (lower === 'true') return true;
  if (lower === 'false') return false;
  if (/^-?\d+$/.test(raw)) return Number(raw);
  if (/^-?\d+\.\d+$/.test(raw)) return Number(raw);
  return raw;
}

/**
 * 拒绝原型链危险 key 段。
 *
 * `/config` 直写路径的 key 是用户自由输入：`__proto__.polluted` 会通过
 * `current['__proto__']` 拿到 Object.prototype 并写入，污染整个进程且不可恢复；
 * `constructor.prototype.x` 会把垃圾键写进 config.yaml。三个危险段在合法
 * config 路径中不存在，写/删/读三条路径统一拒绝。
 */
export function assertSafeKeyPart(part: string): void {
  if (part === '__proto__' || part === 'prototype' || part === 'constructor') {
    throw new Error(`[lark-remote] invalid config key segment: '${part}'`);
  }
}

/**
 * 按 dot-separated key 下钻到目标键的父容器（不含最后一段）。
 *
 * - create=true：中间缺失/非对象段自动补 `{}`（set 语义）
 * - create=false：中间缺失/非对象段返回 undefined（get/delete 语义）
 *
 * 危险段（__proto__/prototype/constructor）在每段统一拒绝。
 */
export function walkNestedContainer(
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

/** 在对象上按 dot-separated key 设置嵌套值（仅修改内存对象，不写盘）。 */
function setNestedValue(target: AppConfig, key: string, value: unknown): void {
  const parts = key.split('.');
  const container = walkNestedContainer(target, parts, true);
  const lastPart = parts[parts.length - 1];
  assertSafeKeyPart(lastPart);
  container![lastPart] = value;
}

/** Get a nested value from config by dot-separated key, e.g. "feishu.appId" */
export function getConfigValue(config: AppConfig, key: string): unknown {
  const parts = key.split('.');
  const container = walkNestedContainer(config, parts, false);
  if (!container) return undefined;
  const lastPart = parts[parts.length - 1];
  assertSafeKeyPart(lastPart);
  return container[lastPart];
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

/**
 * Set multiple nested values in config, write back to YAML file once.
 *
 * 在 draft 副本上操作（structuredClone），验证通过后才写盘，避免校验失败时
 * 内存中的 config 已被污染（atomicity）。
 */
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
      deleteNestedValue(draft, mapAgentKey(key));
    } else {
      setNestedValue(draft, mapAgentKey(key), coerceValue(value));
    }
  }

  // 运行时校验：不能用 loadConfig（它失败时会 process.exit 杀死 bridge），
  // 改用 safeParse + throw，让 router 把错误反馈给用户
  const result = AppConfigSchema.safeParse(draft);
  if (!result.success) {
    const errors = result.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`[lark-remote] config validation failed:\n${errors}`);
  }

  atomicWrite(configPath, renderConfigPatch(configPath, updates, result.data));
  return result.data;
}

/**
 * 写盘内容：读磁盘原文，把改动逐条打在 YAML Document 上（setIn 会按需补中间层），
 * 而不是把校验结果整份 stringify —— 后者会把 dir.ts 正引导用户手写的注释、以及
 * schema 不认识的键（Zod 默认剥离）在第一次保存时清光，还会把每个默认值都落进文件。
 *
 * 原文读不到或解析不了（进程启动后被改坏）时退回校验结果：那份原文已无保留价值，
 * 与修复前的行为一致。
 */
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
    // 保存载荷里只写"校验结果中存活下来"的键：schema 不认识的键（foo.bar）
    // 会被 Zod 剥掉，跟着打在 Document 上就是把垃圾永久写进用户配置文件。
    // 磁盘上原有的未知键不受影响 —— 那是用户手写的，本函数不碰。
    const accepted = getConfigValue(validated, parts.join('.'));
    if (accepted === undefined) {
      getLogger().warn(`[config] save payload key not in schema, not written: ${key}`);
      continue;
    }
    doc.setIn(parts, accepted);
  }
  return doc.toString();
}

/**
 * 按 dot-separated key 删除嵌套值（不存在的键静默忽略）。
 */
function deleteNestedValue(target: AppConfig, key: string): void {
  const parts = key.split('.');
  const container = walkNestedContainer(target, parts, false);
  if (!container) return;
  const lastPart = parts[parts.length - 1];
  assertSafeKeyPart(lastPart);
  delete container[lastPart];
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

/**
 * Claude settings.json 的路径：`CLAUDE_SETTINGS_PATH` 优先，其次
 * `~/.claude/settings.json`；都不存在返回 undefined。
 */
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

/**
 * 读 Claude settings.json 的 env，解析成模型名与自定义端点。
 *
 * 端点只在配了 `ANTHROPIC_BASE_URL` / `CLAUDE_CODE_BASE_URL` 时存在——用官方
 * API 时没有任何可问的清单，模型选项沿用 alias。
 */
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

/**
 * 从 Claude settings.json 的 env 中读取所有以 MODEL 结尾的环境变量值，
 * 返回去重后的模型 ID 列表。
 * 例如 env 中有 ANTHROPIC_MODEL, ANTHROPIC_DEFAULT_OPUS_MODEL 等，
 * 提取所有值作为可选模型。
 *
 * 注意：只有当用户配置了自定义 base URL 时才返回动态模型列表，
 * 否则返回空数组（使用默认的 alias 列表）。
 */
export function getModelOptionsFromSettings(settingsPath: string): string[] {
  return readClaudeSettingsEnv(settingsPath).models;
}

/**
 * Claude Code 当前指向的自定义端点（base URL + 凭据）；用官方 API 时为
 * undefined。凭据只用于清单请求的头，不落日志。
 */
export function getClaudeSettingsEndpoint(
  settingsPath: string,
): { baseUrl: string; apiKey?: string } | undefined {
  return readClaudeSettingsEnv(settingsPath).endpoint;
}

/**
 * 启动预热：Claude Code 指向自定义 base 时，后台探一次它的模型清单，
 * 让首次打开 /config 卡片时已经命中缓存。
 */
export function warmClaudeEndpointModels(): void {
  const settingsPath = resolveClaudeSettingsPath();
  const endpoint = settingsPath ? getClaudeSettingsEndpoint(settingsPath) : undefined;
  if (!endpoint) return;
  warmEndpointModels({ ...endpoint, anthropic: true });
}
