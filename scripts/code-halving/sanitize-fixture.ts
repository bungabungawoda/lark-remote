#!/usr/bin/env bun
/**
 * Sanitize a wire-proxy JSONL capture before it is committed.
 *
 * Rules:
 * - home directories (/Users/<name>, /home/<name>, C:\Users\<name>) -> /home/user
 * - /Volumes/<name> -> /mnt/volume
 * - emails -> user@example.com
 * - API keys / bearer tokens / app secrets -> REDACTED
 * - UUIDs and Feishu opaque ids -> stable synthetic ids (same input -> same output)
 *
 * JSON payloads inside `line` are parsed and re-serialized only when something
 * actually changed, so clean captures keep their original bytes.
 *
 *   bun scripts/code-halving/sanitize-fixture.ts capture.jsonl --out clean.jsonl
 *   bun scripts/code-halving/sanitize-fixture.ts tests/.../fixtures --check
 */
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

interface WireFrame {
  v: 1;
  type?: 'meta';
  ts?: number;
  dir?: 'to-agent' | 'from-agent';
  stream?: 'stdin' | 'stdout' | 'stderr';
  line?: string;
  [key: string]: unknown;
}

interface SanitizeContext {
  uuids: Map<string, string>;
  opaqueIds: Map<string, string>;
  replacements: number;
}

interface SanitizeStats {
  frames: number;
  changed: number;
  replacements: number;
}

interface Change {
  line: number;
  before: string;
  after: string;
}

const HOME_POSIX = /\/(?:Users|home)\/[^/\s"'\\]+/g;
const HOME_WIN32 = /[A-Za-z]:[\\/]+Users[\\/]+[^\\/\s"']+/g;
const VOLUMES = /\/Volumes\/[^/\s"']+/g;
const EMAIL = /[A-Za-z0-9._%+-]+@(?!example\.com)[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const FEISHU_ID = /\b(oc|ou|on|cli)_[A-Za-z0-9]{8,}\b/g;
const CANONICAL_UUID = /^00000000-0000-4000-8000-\d{12}$/i;
const CANONICAL_OPAQUE = /^(?:oc|ou|on|cli)_\d{8}$/;
const SENSITIVE_KEY =
  /^(?:app_?secret|tenant_access_token|access_token|refresh_token|token|api_?key|authorization|password|secret)$/i;

const SECRET_PATTERNS: Array<[RegExp, string]> = [
  [/\bsk-[A-Za-z0-9_-]{8,}\b/g, 'sk-REDACTED'],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/g, 'Bearer REDACTED'],
  [/\b(APP_SECRET|TENANT_ACCESS_TOKEN|ACCESS_TOKEN|API_KEY)=([^\s"']+)/gi, '$1=REDACTED'],
  [
    /("(?:app_secret|appSecret|tenant_access_token|access_token|refresh_token|token|api_key|apiKey)"\s*:\s*")[^"]*(")/gi,
    '$1REDACTED$2',
  ],
  [/([?&](?:access_token|tenant_access_token|app_secret)=)[^&\s"']+/gi, '$1REDACTED'],
];

function newContext(): SanitizeContext {
  return { uuids: new Map(), opaqueIds: new Map(), replacements: 0 };
}

function mapId(value: string, map: Map<string, string>, build: (index: number) => string): string {
  const existing = map.get(value);
  if (existing) return existing;
  const mapped = build(map.size + 1);
  map.set(value, mapped);
  return mapped;
}

function sanitizeString(value: string, context: SanitizeContext): string {
  let output = value;
  output = output.replace(HOME_POSIX, '/home/user');
  output = output.replace(HOME_WIN32, 'C:\\Users\\user');
  output = output.replace(VOLUMES, '/mnt/volume');
  output = output.replace(EMAIL, 'user@example.com');
  output = output.replace(UUID, (match) => {
    if (CANONICAL_UUID.test(match)) return match;
    return mapId(match, context.uuids, (index) => {
      return `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
    });
  });
  output = output.replace(FEISHU_ID, (match, prefix: string) => {
    if (CANONICAL_OPAQUE.test(match)) return match;
    return mapId(
      match,
      context.opaqueIds,
      (index) => `${prefix}_${String(index).padStart(8, '0')}`,
    );
  });
  for (const [pattern, replacement] of SECRET_PATTERNS) {
    output = output.replace(pattern, replacement);
  }
  if (output !== value) context.replacements++;
  return output;
}

function sanitizeValue(value: unknown, context: SanitizeContext): unknown {
  if (typeof value === 'string') return sanitizeString(value, context);
  if (Array.isArray(value)) return value.map((item) => sanitizeValue(item, context));
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, child]) => {
        if (SENSITIVE_KEY.test(key)) {
          if (child !== 'REDACTED') context.replacements++;
          return [key, 'REDACTED'];
        }
        return [key, sanitizeValue(child, context)];
      }),
    );
  }
  return value;
}

function sanitizeFrame(frame: WireFrame, context: SanitizeContext): WireFrame {
  const next: WireFrame = { ...frame };
  for (const key of Object.keys(frame)) {
    if (key === 'line') continue;
    next[key] = sanitizeValue(frame[key], context);
  }
  if (typeof frame.line === 'string') {
    try {
      const payload: unknown = JSON.parse(frame.line);
      next.line = JSON.stringify(sanitizeValue(payload, context));
    } catch {
      next.line = sanitizeString(frame.line, context);
    }
  }
  return next;
}

function sanitizeLine(raw: string, context: SanitizeContext): { output: string; changed: boolean } {
  const frame = JSON.parse(raw) as WireFrame;
  const before = JSON.stringify(frame);
  const sanitized = sanitizeFrame(frame, context);
  const after = JSON.stringify(sanitized);
  return { output: after === before ? raw : after, changed: after !== before };
}

function sanitizeJsonl(
  input: string,
  context = newContext(),
): { output: string; stats: SanitizeStats } {
  const lines = input.split(/\r?\n/);
  const output: string[] = [];
  let frames = 0;
  let changed = 0;

  lines.forEach((raw, index) => {
    if (raw.trim() === '') {
      output.push(raw);
      return;
    }
    let result: { output: string; changed: boolean };
    try {
      result = sanitizeLine(raw, context);
    } catch (error) {
      throw new Error(`invalid JSONL frame at line ${index + 1}: ${(error as Error).message}`);
    }
    frames++;
    if (result.changed) changed++;
    output.push(result.output);
  });

  return {
    output: output.join('\n'),
    stats: { frames, changed, replacements: context.replacements },
  };
}

function findChanges(input: string): Change[] {
  const context = newContext();
  const changes: Change[] = [];
  input.split(/\r?\n/).forEach((raw, index) => {
    if (raw.trim() === '') return;
    const frame = JSON.parse(raw) as WireFrame;
    const sanitized = sanitizeFrame(frame, context);
    const before = JSON.stringify(frame);
    const after = JSON.stringify(sanitized);
    if (before !== after) changes.push({ line: index + 1, before, after });
  });
  return changes;
}

function jsonlFiles(path: string): string[] {
  if (statSync(path).isFile()) return [path];
  return readdirSync(path, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.jsonl'))
    .map((entry) => join(path, entry.name))
    .sort();
}

function main(): void {
  const args = process.argv.slice(2);
  let inputPath: string | undefined;
  let outputPath: string | undefined;
  let check = false;

  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === '--out') {
      outputPath = args[++index];
    } else if (arg === '--check') {
      check = true;
    } else if (!arg.startsWith('--')) {
      inputPath = arg;
    }
  }

  if (!inputPath) {
    console.error(
      'usage: bun scripts/code-halving/sanitize-fixture.ts <file-or-dir> [--out <file>] [--check]',
    );
    process.exit(2);
  }

  if (check) {
    let failed = false;
    const files = jsonlFiles(inputPath);
    if (files.length === 0) {
      console.error(`no .jsonl files under ${inputPath}`);
      process.exit(1);
    }
    for (const file of files) {
      const changes = findChanges(readFileSync(file, 'utf8'));
      if (changes.length === 0) continue;
      failed = true;
      console.error(`${file}: ${changes.length} unsanitized frame(s)`);
      for (const change of changes.slice(0, 5)) {
        console.error(`  line ${change.line}`);
        console.error(`    before: ${change.before.slice(0, 200)}`);
        console.error(`    after:  ${change.after.slice(0, 200)}`);
      }
    }
    if (failed) {
      console.error('run the sanitizer without --check and commit the cleaned fixture');
      process.exit(1);
    }
    console.log(`sanitized OK: ${files.length} file(s)`);
    return;
  }

  const source = readFileSync(inputPath, 'utf8');
  const { output, stats } = sanitizeJsonl(source);
  if (outputPath) writeFileSync(outputPath, output);
  else process.stdout.write(output);
  console.error(
    `sanitized ${stats.frames} frame(s), ${stats.changed} changed, ${stats.replacements} value(s)`,
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}

export { sanitizeFrame, sanitizeJsonl, sanitizeString };
export type { SanitizeStats, WireFrame };
