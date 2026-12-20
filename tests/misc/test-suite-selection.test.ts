import { describe, expect, it } from 'vitest';
import { selectSuitesForChanges } from '../../scripts/test-suite-selection.js';

const classification = {
  'infra-card': ['src/card/**/*.test.ts', 'tests/card/**/*.test.ts'],
  'infra-config': ['src/config/dir.test.ts'],
  'agent-codex': ['src/config/codex-config.test.ts', 'tests/anchor/codex/**/*.test.ts'],
  live: ['tests/feishu-live/**/*.test.ts'],
};

const sourceMap = {
  suites: {
    'infra-card': ['src/card/**'],
    'infra-config': ['src/config/**'],
    'agent-codex': ['src/config/codex-config.ts'],
  },
  fullTestFallback: ['src/*.ts'],
};

describe('selectSuitesForChanges', () => {
  it('selects every suite that owns a changed source file', () => {
    expect(
      selectSuitesForChanges(['src/config/codex-config.ts'], classification, sourceMap).suites,
    ).toEqual(['infra-config', 'agent-codex']);
  });

  it('selects the owning suite when only its test changes', () => {
    expect(
      selectSuitesForChanges(['tests/card/renderer.test.ts'], classification, sourceMap).suites,
    ).toEqual(['infra-card']);
  });

  it('prefers test ownership over a broader source pattern', () => {
    expect(
      selectSuitesForChanges(['src/config/codex-config.test.ts'], classification, sourceMap).suites,
    ).toEqual(['agent-codex']);
  });

  it('matches deleted source paths by their declared pattern', () => {
    expect(
      selectSuitesForChanges(['src/card/removed-renderer.ts'], classification, sourceMap).suites,
    ).toEqual(['infra-card']);
  });

  it('runs every non-live suite for shared code, infrastructure, or unknown source', () => {
    const selection = selectSuitesForChanges(
      ['src/index.ts', 'tests/lib/bridge-stubs.ts', 'src/unowned/helper.ts'],
      classification,
      sourceMap,
    );
    expect(selection.full).toBe(true);
    expect(selection.suites).toEqual(['infra-card', 'infra-config', 'agent-codex']);
  });

  it('does not run tests for documentation-only changes', () => {
    expect(
      selectSuitesForChanges(['docs/zh/architecture/design.md'], classification, sourceMap),
    ).toEqual({ suites: [], full: false, reasons: [] });
  });
});
