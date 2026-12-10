/**
 * ACP 协议常量（src/ 根中立模块）。 — `tests/misc/import-direction.test.ts` 禁止 `config/** →
 * runner/**`，所以常量不能放在 `runner/common/acp/protocol-types.ts`（那里是 ACP 类型层，但仍属 runner 层）。
 */

/**
 * CodeBuddy 的 clientCapabilities：fs/terminal 均不声明 → 服务端本地自执行（官方 ACP
 * 集成文档的工具代理条款；声明 true 会改发 fs/*、terminal/* reverse RPC，客…
 */
export const CODEBUDDY_CLIENT_CAPABILITIES = {
  fs: { readTextFile: false, writeTextFile: false },
  terminal: false,
  _meta: { 'codebuddy.ai': { question: true } },
} as const;

/**
 * Qoder 的 clientCapabilities：fs/terminal 均不声明 → 工具由 CLI 本地自执行（客户端未实现 fs/*、terminal/*
 * reverse RPC 面）。 — 必须用空对象 `{}` 而不是 `true`——ACP SDK 的 zod schema 是对象，布尔 true
 * 会被服务端静默丢弃（kimi 同款坑）。
 */
export const QODER_CLIENT_CAPABILITIES = {
  fs: { readTextFile: false, writeTextFile: false },
  terminal: false,
  elicitation: { form: {} },
} as const;
