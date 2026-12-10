import { describe, expect, it } from 'vitest';
import { AGENT_KINDS, type AgentKind } from '../../../src/agent-kinds.js';
import { COMPACT_CAPABILITY } from '../../../src/runner/types.js';
import { BEHAVIOR_MATRIX, CAPABILITIES } from './behavior-matrix.js';

function kindsWith(capability: (typeof CAPABILITIES)[number]): AgentKind[] {
  return AGENT_KINDS.filter((kind) => BEHAVIOR_MATRIX[kind].capabilities[capability]);
}

describe('agent behavior matrix', () => {
  it('covers every agent kind and no extras', () => {
    expect(Object.keys(BEHAVIOR_MATRIX).sort()).toEqual([...AGENT_KINDS].sort());
  });

  it('declares every capability for every agent', () => {
    for (const kind of AGENT_KINDS) {
      const behavior = BEHAVIOR_MATRIX[kind];
      for (const capability of CAPABILITIES) {
        expect(typeof behavior.capabilities[capability], `${kind}.${capability}`).toBe('boolean');
      }
      expect(['native', 'path'], `${kind}.images`).toContain(behavior.images);
      expect(behavior.note.trim().length, `${kind}.note`).toBeGreaterThan(0);
    }
  });

  it('keeps compact in sync with the runtime capability table', () => {
    for (const kind of AGENT_KINDS) {
      expect(BEHAVIOR_MATRIX[kind].capabilities.compact, kind).toBe(COMPACT_CAPABILITY[kind]);
    }
  });

  it('keeps the universal runner/session contract universal', () => {
    for (const capability of [
      'launch',
      'resume',
      'text',
      'thinking',
      'tools',
      'stop',
      'usage',
      'sessionList',
      'sessionContent',
      'sessionActive',
    ] as const) {
      expect(kindsWith(capability), capability).toEqual([...AGENT_KINDS]);
    }
  });

  it('keeps approvals and questions off only for pi', () => {
    expect(kindsWith('approvals')).toEqual(AGENT_KINDS.filter((kind) => kind !== 'pi'));
    expect(kindsWith('questions')).toEqual(AGENT_KINDS.filter((kind) => kind !== 'pi'));
  });

  it('keeps DSH-only features DSH-only', () => {
    expect(kindsWith('backgroundJobs')).toEqual(['dsh']);
    expect(kindsWith('goal')).toEqual(['dsh']);
  });

  it('keeps native image support on the ACP family', () => {
    const native = AGENT_KINDS.filter((kind) => BEHAVIOR_MATRIX[kind].images === 'native');
    expect(native).toEqual(['opencode', 'kimi', 'codebuddy', 'qoder']);
  });
});
