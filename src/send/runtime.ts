import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { MAX_FILE_UPLOAD_SIZE } from '../connector/file-limits.js';
import { getLogger } from '../logger/index.js';
import { atomicWriteJson } from '../persistence/atomic-write.js';
import { isWin32 } from '../platform/select.js';
import { SEND_CONTEXT_ENV, isHexId, type SendResponse } from './protocol.js';

export interface SendConnector {
  sendFile(chatId: string, filePath: string): Promise<string>;
  sendImage(chatId: string, filePath: string): Promise<string>;
}

type SendRuntimeOptions = { configDir: string; appId: string; connector: SendConnector };
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const hashToken = (token: string): string => createHash('sha256').update(token).digest('hex');

function safeFileName(encoded: string): string {
  const leaf = decodeURIComponent(encoded).replace(/\\/g, '/').split('/').pop() ?? '';
  const name = Array.from(leaf, (c) => (c < ' ' || c === '\x7f' ? '_' : c))
    .join('')
    .trim();
  return name && name !== '.' && name !== '..' ? name.slice(0, 200) : 'file';
}

function isImage(head: Buffer): boolean {
  const ascii = head.toString('latin1');
  return (
    (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) ||
    head.subarray(0, 8).equals(PNG) ||
    /^GIF8[79]a/.test(ascii) ||
    (ascii.startsWith('RIFF') && ascii.slice(8, 12) === 'WEBP')
  );
}

function readMagic(filePath: string): Buffer {
  const fd = fs.openSync(filePath, 'r');
  try {
    const buffer = Buffer.alloc(12);
    return buffer.subarray(0, fs.readSync(fd, buffer, 0, buffer.length, 0));
  } finally {
    fs.closeSync(fd);
  }
}

function reply(res: http.ServerResponse, status: number, body: SendResponse): void {
  if (res.destroyed || res.writableEnded) return;
  const payload = Buffer.from(JSON.stringify(body));
  res.writeHead(status, { 'content-length': payload.length, connection: 'close' });
  res.end(payload);
}

async function discardBody(req: http.IncomingMessage): Promise<void> {
  if (req.complete) return;
  await new Promise<void>((resolve) => {
    const done = () => resolve();
    // Bun on Windows only pulls more than the pipe buffer once a data consumer exists.
    req.on('data', () => {});
    req.once('end', done).once('close', done).once('error', done);
    req.resume();
  });
}

const shellQuote = (value: string): string => `'${value.replace(/'/g, `'\\''`)}'`;

function writeShim(binDir: string): void {
  const entry = process.argv[1] && path.resolve(process.argv[1]);
  if (!entry) return;
  fs.mkdirSync(binDir, { recursive: true, mode: 0o700 });
  const win = isWin32();
  const target = path.join(binDir, win ? 'lark-remote.cmd' : 'lark-remote');
  const content = win
    ? `@echo off\r\n"${process.execPath}" "${entry}" %*\r\n`
    : `#!/bin/sh\nexec ${shellQuote(process.execPath)} ${shellQuote(entry)} "$@"\n`;
  fs.writeFileSync(target, content, win ? undefined : { mode: 0o755 });
  if (!win) fs.chmodSync(target, 0o755);
}

export class SendRuntime {
  private readonly endpoint: string;
  private readonly sendDir: string;
  private readonly binDir: string;
  private server?: http.Server;

  constructor(private readonly opts: SendRuntimeOptions) {
    const hash = createHash('sha256')
      .update(path.resolve(opts.configDir))
      .digest('hex')
      .slice(0, 24);
    this.endpoint = isWin32()
      ? `\\\\.\\pipe\\lark-remote-send-${hash}`
      : path.join(os.tmpdir(), `lark-remote-send-${hash}.sock`);
    this.sendDir = path.join(opts.configDir, 'send');
    this.binDir = path.join(this.sendDir, 'bin');
  }

  async start(): Promise<void> {
    for (const dir of ['capabilities', 'tmp']) {
      fs.mkdirSync(path.join(this.sendDir, dir), { recursive: true, mode: 0o700 });
    }
    writeShim(this.binDir);
    if (!isWin32()) fs.rmSync(this.endpoint, { force: true });
    const server = http.createServer((req, res) => {
      void this.handle(req, res).catch((err: unknown) => {
        getLogger().warn(`[send] request failed: ${(err as Error).message}`);
        if (!res.headersSent) reply(res, 500, { ok: false, message: 'internal send error' });
      });
    });
    server.listen(this.endpoint);
    await once(server, 'listening');
    this.server = server;
    if (!isWin32()) fs.chmodSync(this.endpoint, 0o600);
  }

  async stop(): Promise<void> {
    const server = this.server;
    this.server = undefined;
    if (!server) return;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (!isWin32()) fs.rmSync(this.endpoint, { force: true });
  }

  stopSync(): void {
    if (!this.server) return;
    this.server.close();
    this.server = undefined;
    if (!isWin32()) fs.rmSync(this.endpoint, { force: true });
  }

  envForChat(chatId: string): NodeJS.ProcessEnv {
    if (!this.server) return {};
    const capabilityId = randomBytes(16).toString('hex');
    const token = randomBytes(32).toString('hex');
    const recordPath = path.join(this.sendDir, 'capabilities', `${capabilityId}.json`);
    try {
      atomicWriteJson(recordPath, { appId: this.opts.appId, chatId, tokenHash: hashToken(token) });
      fs.chmodSync(recordPath, 0o600);
    } catch (err) {
      getLogger().warn(`[send] failed to create capability: ${(err as Error).message}`);
      return {};
    }
    const basePath = process.env.Path ?? process.env.PATH ?? '';
    return {
      [SEND_CONTEXT_ENV]: JSON.stringify({ endpoint: this.endpoint, capabilityId, token }),
      PATH: basePath ? `${this.binDir}${path.delimiter}${basePath}` : this.binDir,
    };
  }

  private authorize(capabilityId: string, token: string): string | undefined {
    if (!isHexId(capabilityId, 32) || !isHexId(token, 64)) return;
    try {
      const record = JSON.parse(
        fs.readFileSync(path.join(this.sendDir, 'capabilities', `${capabilityId}.json`), 'utf-8'),
      ) as Record<string, unknown>;
      if (
        record.appId !== this.opts.appId ||
        typeof record.chatId !== 'string' ||
        !isHexId(record.tokenHash, 64)
      ) {
        return;
      }
      const actual = Buffer.from(hashToken(token), 'hex');
      return timingSafeEqual(Buffer.from(record.tokenHash, 'hex'), actual)
        ? record.chatId
        : undefined;
    } catch {
      return;
    }
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    let tempDir = '';
    let delivered = false;
    try {
      const rawSize = req.headers['content-length'];
      const capabilityId = req.headers['x-capability'];
      const token = req.headers['x-token'];
      const fileName = req.headers['x-file-name'];
      const size = Number(rawSize);
      if (
        req.method !== 'POST' ||
        req.url !== '/send' ||
        typeof rawSize !== 'string' ||
        typeof capabilityId !== 'string' ||
        typeof token !== 'string' ||
        typeof fileName !== 'string' ||
        !Number.isSafeInteger(size) ||
        size < 0
      ) {
        return reply(res, 400, { ok: false, message: 'invalid send request' });
      }
      const chatId = this.authorize(capabilityId, token);
      if (!chatId) {
        if (size <= MAX_FILE_UPLOAD_SIZE) await discardBody(req);
        return reply(res, 401, { ok: false, message: 'send capability is invalid' });
      }
      if (size > MAX_FILE_UPLOAD_SIZE)
        return reply(res, 413, { ok: false, message: 'file exceeds upload limit' });
      tempDir = await fs.promises.mkdtemp(path.join(this.sendDir, 'tmp', 'request-'));
      const filePath = path.join(tempDir, safeFileName(fileName));
      await pipeline(req, fs.createWriteStream(filePath, { flags: 'wx', mode: 0o600 }));
      const image = isImage(readMagic(filePath));
      delivered = true;
      const messageId = await (image
        ? this.opts.connector.sendImage(chatId, filePath)
        : this.opts.connector.sendFile(chatId, filePath));
      reply(res, 200, { ok: true });
      getLogger().info(`[send] ${image ? 'image' : 'file'} delivered messageId=${messageId}`);
    } catch (err) {
      const message = (err as Error).message;
      reply(res, delivered ? 502 : 400, {
        ok: false,
        message,
        ...(delivered ? { unknown: true as const } : {}),
      });
    } finally {
      if (tempDir) await fs.promises.rm(tempDir, { recursive: true, force: true }).catch(() => {});
    }
  }
}
