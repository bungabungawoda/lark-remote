import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { MAX_FILE_UPLOAD_SIZE } from '../connector/file-limits.js';
import {
  SEND_CONTEXT_ENV,
  parseSendContext,
  type SendContext,
  type SendResponse,
} from './protocol.js';

interface SendCliDeps {
  env?: NodeJS.ProcessEnv;
  stdout?: (text: string) => void;
  stderr?: (text: string) => void;
}

type Result = { code: number; message: string };
const HELP = 'Usage: lark-remote send <file>\n';
const MAX_RESPONSE_BYTES = 16_384;
const notSent = (message: string) => `未发送：${message}\n`;
const unknownOutcome = (message: string) => `可能已发送，不要自动重试：${message}\n`;

function responseResult(raw: string): Result {
  let parsed: SendResponse | undefined;
  try {
    parsed = JSON.parse(raw.slice(raw.indexOf('\r\n\r\n') + 4)) as SendResponse;
  } catch {}
  if (parsed?.ok === true) return { code: 0, message: '' };
  if (parsed?.ok === false && typeof parsed.message === 'string') {
    return { code: 1, message: (parsed.unknown ? unknownOutcome : notSent)(parsed.message) };
  }
  return { code: 1, message: unknownOutcome('unexpected response') };
}

export async function runSendCli(args: string[], deps: SendCliDeps = {}): Promise<number> {
  const env = deps.env ?? process.env;
  const stdout = deps.stdout ?? ((text: string) => process.stdout.write(text));
  const stderr = deps.stderr ?? ((text: string) => process.stderr.write(text));
  if (args.length === 1 && (args[0] === '-h' || args[0] === '--help')) {
    stdout(HELP);
    return 0;
  }
  const file = args[0] === '--' ? args[1] : args[0];
  if (args.length !== (args[0] === '--' ? 2 : 1) || !file || file.startsWith('-')) {
    stderr(`expected exactly one file\n${HELP}`);
    return 1;
  }
  const fail = (message: string) => {
    stderr(notSent(message));
    return 1;
  };
  const context = parseSendContext(env[SEND_CONTEXT_ENV]);
  if (!context) return fail('当前进程没有 lark-remote 发送入口。');
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile()) return fail('只能发送普通文件。');
    if (stat.size > MAX_FILE_UPLOAD_SIZE) return fail('文件超过上传大小限制。');
    const result = await sendRequest(context, file, stat.size);
    if (result.code !== 0) stderr(result.message);
    return result.code;
  } catch (err) {
    return fail((err as Error).message);
  }
}

function sendRequest(context: SendContext, file: string, size: number): Promise<Result> {
  return new Promise((resolve) => {
    let connected = false;
    let settled = false;
    let raw = '';
    let stream: fs.ReadStream | undefined;
    const socket = net.connect({ path: context.endpoint });
    const finish = (result: Result) => {
      if (settled) return;
      settled = true;
      stream?.destroy();
      socket.destroy();
      resolve(result);
    };
    const fail = (message: string) =>
      finish({
        code: 1,
        message: connected
          ? unknownOutcome(message)
          : notSent(`无法连接所属 lark-remote 实例（${message}）`),
      });
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => {
      raw += chunk;
      if (raw.length > MAX_RESPONSE_BYTES) finish(responseResult(''));
    });
    const done = () => {
      if (settled) return;
      if (!connected) fail('连接已关闭');
      else finish(responseResult(raw));
    };
    socket.on('end', done);
    socket.on('close', done);
    socket.once('connect', () => {
      connected = true;
      socket.write(
        `POST /send HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\nContent-Length: ${size}\r\n` +
          `X-Capability: ${context.capabilityId}\r\nX-Token: ${context.token}\r\n` +
          `X-File-Name: ${encodeURIComponent(path.basename(file))}\r\n\r\n`,
      );
      if (size === 0) return;
      stream = fs.createReadStream(file, { start: 0, end: size - 1 });
      stream.on('error', (err) => finish({ code: 1, message: notSent((err as Error).message) }));
      stream.pipe(socket, { end: false });
    });
    socket.on('error', (err) => fail(err.message));
  });
}
