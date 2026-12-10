import type { AgentEvent } from '../types.js';

/**
 * Build a synthetic system.init event for pre-spawn failure paths. — Without a synthetic init, the bridge's
 * pre-init result guard (§9.22) and the run-state reducer's sessionId check would silently drop the error
 * result, leaving the card showing "输出…
 */
export function syntheticInitEvent(sessionId = ''): AgentEvent {
  return {
    type: 'system',
    subtype: 'init',
    session_id: sessionId,
    cwd: '',
    model: '',
    timestamp: new Date().toISOString(),
  };
}

/** Build a standardized setup-failure result event for yield. */
export function setupErrorEvent(errorMessage: string, sessionId = ''): AgentEvent {
  return {
    type: 'result',
    subtype: 'error',
    session_id: sessionId,
    errorMessage,
    timestamp: new Date().toISOString(),
  };
}
