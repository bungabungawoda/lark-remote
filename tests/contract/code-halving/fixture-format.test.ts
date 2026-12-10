import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { sanitizeJsonl } from '../../../scripts/code-halving/sanitize-fixture.js';

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');
const DIRECTIONS = new Set(['to-agent', 'from-agent']);
const STREAMS = new Set(['stdin', 'stdout', 'stderr']);
const FORBIDDEN = [
  /\/Users\//,
  /\/Volumes\//,
  /C:[\\/]+Users/i,
  /\bsk-[A-Za-z0-9_-]{8,}\b/,
  /[A-Za-z0-9._%+-]+@(?!example\.com)[A-Za-z0-9.-]+\.[A-Za-z]{2,}/,
];

interface Frame {
  v?: unknown;
  type?: unknown;
  ts?: unknown;
  dir?: unknown;
  stream?: unknown;
  line?: unknown;
}

function files(): string[] {
  return readdirSync(FIXTURES)
    .filter((name) => name.endsWith('.jsonl'))
    .sort()
    .map((name) => join(FIXTURES, name));
}

describe('wire fixture format', () => {
  it('has at least one fixture', () => {
    expect(files().length).toBeGreaterThan(0);
  });

  it('keeps every fixture sanitized and structurally valid', () => {
    for (const file of files()) {
      const text = readFileSync(file, 'utf8');
      for (const pattern of FORBIDDEN) {
        expect(pattern.test(text), `${file} matches ${pattern}`).toBe(false);
      }

      const frames: Frame[] = text
        .split(/\r?\n/)
        .filter((line) => line.trim() !== '')
        .map((line) => JSON.parse(line) as Frame);

      expect(frames.length).toBeGreaterThan(0);
      const [meta, ...rest] = frames;
      expect(meta.type, `${file} meta`).toBe('meta');
      expect(typeof meta.command, `${file} meta.command`).toBe('string');
      expect(Array.isArray(meta.args), `${file} meta.args`).toBe(true);

      const directions = new Set<unknown>();
      for (const frame of rest) {
        expect(frame.v, `${file} v`).toBe(1);
        expect(typeof frame.ts, `${file} ts`).toBe('number');
        expect(DIRECTIONS.has(String(frame.dir)), `${file} dir`).toBe(true);
        expect(STREAMS.has(String(frame.stream)), `${file} stream`).toBe(true);
        expect(typeof frame.line, `${file} line`).toBe('string');
        directions.add(frame.dir);
        if (frame.stream !== 'stderr') {
          expect(() => JSON.parse(String(frame.line)), `${file} line JSON`).not.toThrow();
        }
      }
      expect(directions, `${file} directions`).toEqual(new Set(['to-agent', 'from-agent']));
    }
  });
});

describe('fixture sanitizer', () => {
  const dirty = `${JSON.stringify({
    v: 1,
    ts: 1,
    dir: 'to-agent',
    stream: 'stdin',
    line: JSON.stringify({
      cwd: '/Users/alice/project',
      email: 'alice@corp.example.org',
      key: 'sk-abcdefgh1234',
      token: 'super-secret-token',
      sessionId: 'aaaaaaaa-1111-2222-3333-444444444444',
      sameSession: 'aaaaaaaa-1111-2222-3333-444444444444',
    }),
  })}\n`;

  it('redacts paths, emails, secrets, and maps ids consistently', () => {
    const { output, stats } = sanitizeJsonl(dirty);
    expect(output).toContain('/home/user/project');
    expect(output).toContain('user@example.com');
    expect(output).toContain('sk-REDACTED');
    expect(output).not.toContain('alice');
    expect(stats.changed).toBe(1);

    const frame = JSON.parse(output.trim()) as { line: string };
    const payload = JSON.parse(frame.line) as {
      sessionId: string;
      sameSession: string;
      token: string;
    };
    expect(payload.token).toBe('REDACTED');
    expect(payload.sessionId).toBe(payload.sameSession);
    expect(payload.sessionId).toMatch(/^00000000-0000-4000-8000-\d{12}$/);
  });

  it('is idempotent', () => {
    const once = sanitizeJsonl(dirty).output;
    const twice = sanitizeJsonl(once).output;
    expect(twice).toBe(once);
  });
});
