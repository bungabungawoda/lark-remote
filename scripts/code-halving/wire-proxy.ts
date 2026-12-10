#!/usr/bin/env bun
/**
 * Transparent stdio proxy that records an agent wire conversation.
 *
 * It is deliberately protocol-agnostic: bytes flow through unchanged, and
 * every complete newline-delimited frame is appended as one JSONL record.
 * This lets us capture real ACP / codex / pi / claude transcripts without
 * adding a tap to production code.
 *
 *   bun scripts/code-halving/wire-proxy.ts --out fixtures/kimi.jsonl -- kimi acp
 *
 * To capture through lark-remote, point the agent's configured binary at a
 * tiny wrapper (ACP runners do not expose spawn args in config):
 *
 *   #!/bin/sh
 *   exec bun /abs/path/scripts/code-halving/wire-proxy.ts \
 *     --out /tmp/kimi.jsonl -- kimi "$@"
 *
 * Forward "$@" — qoder/codebuddy receive protocol/model args from the runner.
 *
 * Frame format (one JSON object per line):
 *   {"v":1,"type":"meta","startedAt":"...","command":"kimi","args":["acp"],"cwd":"..."}
 *   {"v":1,"ts":12,"dir":"to-agent","stream":"stdin","line":"{\"jsonrpc\":...}"}
 *   {"v":1,"ts":15,"dir":"from-agent","stream":"stdout","line":"{\"jsonrpc\":...}"}
 *
 * stderr is recorded too, but `line` is not necessarily JSON.
 *
 * DSH is HTTP/WS, not stdio; it needs a separate capture path (documented gap).
 */
import { createWriteStream, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { spawnProcess } from '../../src/platform/spawn.js';

type Direction = 'to-agent' | 'from-agent';
type WireStream = 'stdin' | 'stdout' | 'stderr';

interface WireFrame {
  v: 1;
  type?: 'meta';
  ts?: number;
  dir?: Direction;
  stream?: WireStream;
  line?: string;
  [key: string]: unknown;
}

interface Options {
  out: string;
  label?: string;
  command: string;
  args: string[];
}

function usage(): never {
  console.error(
    'usage: bun scripts/code-halving/wire-proxy.ts --out <file> [--label <name>] -- <command> [args...]',
  );
  process.exit(2);
}

function parseArgs(argv: string[]): Options {
  let out: string | undefined;
  let label: string | undefined;
  let index = 0;

  while (index < argv.length) {
    const arg = argv[index];
    if (arg === '--') {
      index++;
      break;
    }
    if (arg === '--out') {
      out = argv[++index];
      index++;
      continue;
    }
    if (arg === '--label') {
      label = argv[++index];
      index++;
      continue;
    }
    if (arg === '--help' || arg === '-h') usage();
    break;
  }

  const command = argv[index];
  const args = argv.slice(index + 1);
  if (!out || !command) usage();
  return { out, label, command, args };
}

const options = parseArgs(process.argv.slice(2));
const outputPath = resolve(options.out);
mkdirSync(dirname(outputPath), { recursive: true });

const output = createWriteStream(outputPath, { flags: 'w' });
const startedAt = Date.now();

function record(frame: WireFrame): void {
  output.write(`${JSON.stringify(frame)}\n`);
}

function recorder(dir: Direction, stream: WireStream) {
  const decoder = new StringDecoder('utf8');
  let buffer = '';

  const writeLine = (line: string): void => {
    record({ v: 1, ts: Date.now() - startedAt, dir, stream, line });
  };

  const drain = (): void => {
    let newline = buffer.indexOf('\n');
    while (newline !== -1) {
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      writeLine(line);
      newline = buffer.indexOf('\n');
    }
  };

  return {
    push(chunk: Buffer, passthrough: (chunk: Buffer) => void): void {
      passthrough(chunk);
      buffer += decoder.write(chunk);
      drain();
    },
    end(): void {
      buffer += decoder.end();
      drain();
      if (buffer.length > 0) {
        writeLine(buffer);
        buffer = '';
      }
    },
  };
}

record({
  v: 1,
  type: 'meta',
  startedAt: new Date(startedAt).toISOString(),
  command: options.command,
  args: options.args,
  cwd: process.cwd(),
  label: options.label,
});

const child = spawnProcess(options.command, options.args, {
  cwd: process.cwd(),
  stdio: ['pipe', 'pipe', 'pipe'],
});

const stdinRecorder = recorder('to-agent', 'stdin');
const stdoutRecorder = recorder('from-agent', 'stdout');
const stderrRecorder = recorder('from-agent', 'stderr');

process.stdin.resume();
process.stdin.on('data', (chunk: Buffer) => {
  stdinRecorder.push(chunk, (bytes) => {
    if (child.stdin && !child.stdin.write(bytes)) process.stdin.pause();
  });
});
process.stdin.on('end', () => {
  stdinRecorder.end();
  child.stdin?.end();
});
child.stdin?.on('drain', () => process.stdin.resume());

child.stdout?.on('data', (chunk: Buffer) => {
  stdoutRecorder.push(chunk, (bytes) => process.stdout.write(bytes));
});
child.stderr?.on('data', (chunk: Buffer) => {
  stderrRecorder.push(chunk, (bytes) => process.stderr.write(bytes));
});

let finished = false;
function finish(code: number): void {
  if (finished) return;
  finished = true;
  stderrRecorder.end();
  stdoutRecorder.end();
  stdinRecorder.end();
  output.end(() => {
    console.error(`[wire-proxy] recorded ${outputPath}`);
    process.exit(code);
  });
}

child.on('error', (error: Error) => {
  console.error(`[wire-proxy] spawn failed: ${error.message}`);
  finish(1);
});

// `close` (not `exit`) guarantees stdout/stderr are drained before we flush.
child.on('close', (code, signal) => {
  finish(code ?? (signal ? 1 : 0));
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => child.kill(signal));
}
