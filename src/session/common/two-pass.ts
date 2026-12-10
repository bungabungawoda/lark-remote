/**
 * Two-pass scan skeleton shared by the claude / pi session readers ( lineage): pass 1 STREAMS the whole file
 * once via `sc…
 */
import { scanJsonlLines, readJsonlLinesFromOffset } from './jsonl.js';
import { capEvents } from './pagination.js';
import type { AgentSessionContentEvent } from '../../session-contract.js';

/** Byte offset where the tail begins: the start of the line AFTER `line`. */
export function tailOffsetAfter(line: string, offset: number): number {
  return offset + Buffer.byteLength(line, 'utf-8') + 1;
}

/**
 * Pass 1: stream the file once, parse each line exactly once (broken lines skipped), and feed the parsed
 * object + raw lin…
 */
export function scanJsonlOnce(
  filePath: string,
  handle: (obj: Record<string, unknown>, line: string, offset: number) => void,
): boolean {
  return scanJsonlLines(filePath, (line, offset) => {
    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(line);
    } catch {
      return;
    }
    handle(obj, line, offset);
  });
}

/**
 * Pass 2: re-read only the tail (lines after `tailOffset`; the whole file when tailOffset is -1) and map each
 * parsed line…
 */
export function scanTailEvents(
  filePath: string,
  tailOffset: number,
  mapLine: (obj: Record<string, unknown>) => AgentSessionContentEvent[] | null,
  maxEvents?: number,
): AgentSessionContentEvent[] {
  const tailLines = readJsonlLinesFromOffset(filePath, tailOffset >= 0 ? tailOffset : 0);
  const events: AgentSessionContentEvent[] = [];
  for (const line of tailLines) {
    if (!line.trim()) continue;
    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(line);
    } catch {
      continue;
    }
    const produced = mapLine(obj);
    if (produced) events.push(...produced);
  }
  return capEvents(events, maxEvents);
}
