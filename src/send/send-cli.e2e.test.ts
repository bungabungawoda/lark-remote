import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { mergeProcessEnv, spawnProcess } from '../platform/spawn.js';
import type { SendRuntime } from './runtime.js';
import { makeConnector, startSendRuntime, type SentMedia } from '../../tests/lib/send-harness.js';

const PROJECT_ROOT = path.resolve(import.meta.dirname, '../..');

function runCli(
  filePath: string,
  env: NodeJS.ProcessEnv,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawnProcess('bun', ['src/cli.ts', 'send', filePath], {
      cwd: PROJECT_ROOT,
      env: mergeProcessEnv(process.env, env),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('send CLI timed out'));
    }, 15_000);
    child.stdout?.on('data', (chunk: Buffer) => stdout.push(chunk));
    child.stderr?.on('data', (chunk: Buffer) => stderr.push(chunk));
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({
        code,
        stdout: Buffer.concat(stdout).toString('utf-8'),
        stderr: Buffer.concat(stderr).toString('utf-8'),
      });
    });
  });
}

let rootDir = '';
let runtime: SendRuntime;
const calls: SentMedia[] = [];

beforeAll(async () => {
  rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lark-remote-send-e2e-'));
  runtime = await startSendRuntime(path.join(rootDir, 'config'), makeConnector(calls));
});

beforeEach(() => {
  calls.length = 0;
});

afterAll(async () => {
  await runtime.stop();
  fs.rmSync(rootDir, { recursive: true, force: true });
});

const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from('png-payload'),
]);
const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('jpeg-payload')]);
const gif = Buffer.from('GIF89a-gif-payload');
const webp = Buffer.concat([
  Buffer.from('RIFF'),
  Buffer.from([0x20, 0x00, 0x00, 0x00]),
  Buffer.from('WEBPwebp-payload'),
]);
const mp4 = Buffer.concat([
  Buffer.from([0x00, 0x00, 0x00, 0x18]),
  Buffer.from('ftypisom'),
  Buffer.alloc(256 * 1024, 0x5a),
]);
const mov = Buffer.concat([Buffer.from([0x00, 0x00, 0x00, 0x14]), Buffer.from('ftypqt  ')]);
const webm = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01]);
const pdf = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.from('quarterly-report')]);
const docx = Buffer.concat([Buffer.from('PK\u0003\u0004'), Buffer.from('word/document.xml')]);
const xlsx = Buffer.concat([Buffer.from('PK\u0003\u0004'), Buffer.from('xl/workbook.xml')]);
const pptx = Buffer.concat([Buffer.from('PK\u0003\u0004'), Buffer.from('ppt/presentation.xml')]);
const zip = Buffer.concat([Buffer.from('PK\u0003\u0004'), Buffer.from('archive-entry')]);

const cases = [
  ['PNG image', 'diagram.png', png, 'image'],
  ['JPEG image', 'photo.jpg', jpeg, 'image'],
  ['GIF image', 'animation.gif', gif, 'image'],
  ['WebP image', 'screenshot.webp', webp, 'image'],
  ['MP4 video', 'demo.mp4', mp4, 'file'],
  ['MOV video', 'camera.mov', mov, 'file'],
  ['WebM video', 'screen.webm', webm, 'file'],
  ['PDF document', '季度报告 2026.pdf', pdf, 'file'],
  ['Word document', 'proposal.docx', docx, 'file'],
  ['Excel workbook', 'budget.xlsx', xlsx, 'file'],
  ['PowerPoint deck', 'roadmap.pptx', pptx, 'file'],
  ['plain text', 'notes.txt', Buffer.from('plain text'), 'file'],
  ['CSV table', 'export.csv', Buffer.from('name,value\nalpha,1\n'), 'file'],
  ['ZIP archive', 'bundle.zip', zip, 'file'],
] as const;

describe.each(cases)('real CLI process: %s', (_label, fileName, bytes, expectedKind) => {
  it('sends exact bytes through the instance socket', async () => {
    const source = path.join(rootDir, fileName);
    fs.writeFileSync(source, bytes);

    const result = await runCli(source, runtime.envForChat('chat-e2e'));

    expect(result).toEqual({ code: 0, stdout: '', stderr: '' });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ kind: expectedKind, chatId: 'chat-e2e', fileName });
    expect(calls[0].bytes.equals(bytes)).toBe(true);
    expect(calls[0].tempPath).not.toBe(source);
  });
});
