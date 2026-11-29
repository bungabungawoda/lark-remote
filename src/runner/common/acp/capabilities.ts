/**
 * ACP agent capability snapshot (initialize result → typed, gated).
 *
 * Why a separate module: optional wire features (image prompt blocks,
 * additionalDirectories, CodeBuddy delegate tools) and agent-advertised
 * commands must be gated by what the server actually advertised in
 * `initialize`. Calling an unadvertised method either hangs or returns -32601.
 * Parsing the raw result once keeps that decision in one place and lets tests
 * pin the shape. Client-initiated session lifecycle/auth flags are still
 * recorded for logging, but no caller uses them.
 *
 * Shape sources (live `initialize` handshakes, 2026-11):
 *   kimi 2.8.0      sessionCapabilities{list,resume,close,delete,fork,
 *                   additionalDirectories}, promptCapabilities.image
 *   opencode 2.4.2  same session set + promptCapabilities.image,
 *                   `_meta['opencode/child-session-updates']`
 *   codebuddy 2.187 delegateToolsSupport:true
 * Unknown/absent flags are false (fail closed).
 */

const SESSION_OPS = ['list', 'resume', 'close', 'delete', 'fork', 'additionalDirectories'] as const;

export type AcpSessionOp = (typeof SESSION_OPS)[number];

export interface AcpAgentCapabilities {
  loadSession: boolean;
  promptImage: boolean;
  promptAudio: boolean;
  promptEmbeddedContext: boolean;
  session: Record<AcpSessionOp, boolean>;
  mcpHttp: boolean;
  mcpSse: boolean;
  authLogout: boolean;
  delegateTools: boolean;
  childSessionUpdates: boolean;
  /** Raw advertised object, for logging / future flags without a parser edit. */
  raw?: Record<string, unknown>;
}

export const EMPTY_ACP_AGENT_CAPABILITIES: AcpAgentCapabilities = {
  loadSession: false,
  promptImage: false,
  promptAudio: false,
  promptEmbeddedContext: false,
  session: {
    list: false,
    resume: false,
    close: false,
    delete: false,
    fork: false,
    additionalDirectories: false,
  },
  mcpHttp: false,
  mcpSse: false,
  authLogout: false,
  delegateTools: false,
  childSessionUpdates: false,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asBool(value: unknown): boolean {
  return value === true;
}

/** Parse the `initialize` result into the typed capability snapshot. */
export function parseAgentCapabilities(init: unknown): AcpAgentCapabilities {
  if (!isRecord(init))
    return {
      ...EMPTY_ACP_AGENT_CAPABILITIES,
      session: { ...EMPTY_ACP_AGENT_CAPABILITIES.session },
    };
  const caps = isRecord(init.agentCapabilities) ? init.agentCapabilities : {};
  const prompt = isRecord(caps.promptCapabilities) ? caps.promptCapabilities : {};
  const sessionCaps = isRecord(caps.sessionCapabilities) ? caps.sessionCapabilities : {};
  const mcp = isRecord(caps.mcpCapabilities) ? caps.mcpCapabilities : {};
  const auth = isRecord(caps.auth) ? caps.auth : {};
  const meta = isRecord(caps._meta) ? caps._meta : {};

  return {
    loadSession: asBool(caps.loadSession),
    promptImage: asBool(prompt.image),
    promptAudio: asBool(prompt.audio),
    promptEmbeddedContext: asBool(prompt.embeddedContext),
    session: {
      list: sessionCaps.list !== undefined,
      resume: sessionCaps.resume !== undefined,
      close: sessionCaps.close !== undefined,
      delete: sessionCaps.delete !== undefined,
      fork: sessionCaps.fork !== undefined,
      additionalDirectories: sessionCaps.additionalDirectories !== undefined,
    },
    mcpHttp: asBool(mcp.http),
    mcpSse: asBool(mcp.sse),
    authLogout: auth.logout !== undefined,
    delegateTools: asBool(caps.delegateToolsSupport),
    childSessionUpdates: asBool(meta['opencode/child-session-updates']),
    raw: caps,
  };
}

/** Compact, log-friendly capability summary. */
export function describeAgentCapabilities(caps: AcpAgentCapabilities): string {
  const sessionOps = SESSION_OPS.filter((op) => caps.session[op]);
  const flags = [
    caps.loadSession ? 'load' : undefined,
    caps.promptImage ? 'image' : undefined,
    caps.promptAudio ? 'audio' : undefined,
    caps.promptEmbeddedContext ? 'embedded' : undefined,
    caps.delegateTools ? 'delegateTools' : undefined,
    caps.childSessionUpdates ? 'childSessions' : undefined,
    caps.authLogout ? 'logout' : undefined,
  ].filter((flag): flag is string => flag !== undefined);
  return `session=[${sessionOps.join(',')}] prompt=[${flags.join(',')}]`;
}
