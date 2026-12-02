/**
 * ACP agent capability snapshot (initialize result → typed, gated).
 *
 * Why a separate module: optional wire features (image prompt blocks,
 * embedded context, additionalDirectories) must be gated by what the server
 * actually advertised in `initialize`. Calling an unadvertised method either
 * hangs or returns -32601. Parsing the raw result once keeps that decision in
 * one place and lets tests pin the shape.
 *
 * Shape sources (live `initialize` handshakes, 2026-11):
 *   kimi 2.8.0      sessionCapabilities{list,resume,close,delete,fork,
 *                   additionalDirectories}, promptCapabilities.image
 *   opencode 2.4.2  same session set + promptCapabilities.image,
 *                   `_meta['opencode/child-session-updates']`
 * Unknown/absent flags are false (fail closed).
 */

export interface AcpAgentCapabilities {
  promptImage: boolean;
  promptEmbeddedContext: boolean;
  session: {
    additionalDirectories: boolean;
  };
}

export const EMPTY_ACP_AGENT_CAPABILITIES: AcpAgentCapabilities = {
  promptImage: false,
  promptEmbeddedContext: false,
  session: {
    additionalDirectories: false,
  },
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

  return {
    promptImage: asBool(prompt.image),
    promptEmbeddedContext: asBool(prompt.embeddedContext),
    session: {
      additionalDirectories: sessionCaps.additionalDirectories !== undefined,
    },
  };
}

/** Compact, log-friendly capability summary. */
export function describeAgentCapabilities(caps: AcpAgentCapabilities): string {
  const sessionOps = caps.session.additionalDirectories ? ['additionalDirectories'] : [];
  const flags = [
    caps.promptImage ? 'image' : undefined,
    caps.promptEmbeddedContext ? 'embedded' : undefined,
  ].filter((flag): flag is string => flag !== undefined);
  return `session=[${sessionOps.join(',')}] prompt=[${flags.join(',')}]`;
}
