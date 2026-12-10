import type { TurnStartedEvent } from '../types.js';

export function makeTurnStartedEvent(
  sessionId: string,
  turnId: string,
  operationKind: 'turn' | 'compact',
): TurnStartedEvent {
  return {
    type: 'turn_started',
    threadId: sessionId,
    turnId,
    operationKind: operationKind === 'compact' ? 'compaction' : 'turn',
    timestamp: new Date().toISOString(),
  };
}

/** 自产 turn_started 事件的完整序列：先让调用方记录 per-turn 状态，再构造事件。 */
export function produceTurnStartedEvent(
  sessionId: string,
  turnId: string,
  operationKind: 'turn' | 'compact',
  recordState: (sessionId: string, turnId: string) => void,
): TurnStartedEvent {
  recordState(sessionId, turnId);
  return makeTurnStartedEvent(sessionId, turnId, operationKind);
}
