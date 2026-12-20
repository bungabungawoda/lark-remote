import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MAX_FILE_UPLOAD_SIZE } from '../connector/file-limits.js';
import { SEND_CONTEXT_ENV } from './protocol.js';
import type { SendRuntime } from './runtime.js';
import {
  capabilityRecordPath,
  makeConnector,
  makeTempDir,
  readSendContext,
  runSend,
  startSendRuntime,
  type SentMedia,
} from '../../tests/lib/send-harness.js';

const dirs: string[] = [];
const runtimes: SendRuntime[] = [];

function tempDir(): string {
  const dir = makeTempDir();
  dirs.push(dir);
  return dir;
}

async function start(
  configDir: string,
  connector: ReturnType<typeof makeConnector>,
  appId = 'app-1',
): Promise<SendRuntime> {
  const runtime = await startSendRuntime(configDir, connector, appId);
  runtimes.push(runtime);
  return runtime;
}

function makeSource(name: string, content: Buffer | string): string {
  const source = path.join(tempDir(), name);
  fs.writeFileSync(source, content);
  return source;
}

afterEach(async () => {
  await Promise.all(runtimes.splice(0).map((runtime) => runtime.stop()));
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('agent file send CLI', () => {
  it('streams a readable file to its bound chat and exits silently after confirmation', async () => {
    const calls: SentMedia[] = [];
    const runtime = await start(tempDir(), makeConnector(calls));
    const source = makeSource('report.bin', 'file-body');

    const result = await runSend(source, runtime.envForChat('chat-1'));

    expect(result).toEqual({ code: 0, stdout: '', stderr: '' });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ kind: 'file', chatId: 'chat-1', fileName: 'report.bin' });
    expect(calls[0].bytes.toString()).toBe('file-body');
    expect(calls[0].tempPath).not.toBe(source);
  });

  it('sends an empty regular file', async () => {
    const calls: SentMedia[] = [];
    const runtime = await start(tempDir(), makeConnector(calls));
    const source = makeSource('empty.bin', Buffer.alloc(0));

    const result = await runSend(source, runtime.envForChat('chat-1'));

    expect(result.code).toBe(0);
    expect(calls).toHaveLength(1);
    expect(calls[0].bytes.length).toBe(0);
  });

  it('detects supported image content and sends it as an image message', async () => {
    const calls: SentMedia[] = [];
    const runtime = await start(tempDir(), makeConnector(calls));
    const source = makeSource(
      'renamed.dat',
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]),
    );

    const result = await runSend(source, runtime.envForChat('chat-1'));

    expect(result.code).toBe(0);
    expect(calls[0]).toMatchObject({ kind: 'image', chatId: 'chat-1', fileName: 'renamed.dat' });
  });

  it('routes each capability only to its own instance and chat', async () => {
    const callsA: SentMedia[] = [];
    const callsB: SentMedia[] = [];
    const runtimeA = await start(tempDir(), makeConnector(callsA), 'app-a');
    await start(tempDir(), makeConnector(callsB), 'app-b');
    const source = makeSource('one.txt', 'one');

    expect((await runSend(source, runtimeA.envForChat('chat-a'))).code).toBe(0);

    expect(callsA).toHaveLength(1);
    expect(callsA[0].chatId).toBe('chat-a');
    expect(callsB).toHaveLength(0);
  });

  it('does not fall back to another running instance when its own instance is stopped', async () => {
    const configDir = tempDir();
    const callsA: SentMedia[] = [];
    const runtimeA = await start(configDir, makeConnector(callsA));
    const envA = runtimeA.envForChat('chat-a');
    await runtimeA.stop();
    const callsB: SentMedia[] = [];
    await start(tempDir(), makeConnector(callsB));
    const source = makeSource('one.txt', 'one');

    const result = await runSend(source, envA);

    expect(result.code).toBe(1);
    expect(callsA).toHaveLength(0);
    expect(callsB).toHaveLength(0);
    expect(result.stderr).toContain('未发送');
  });

  it('keeps the same capability across an instance restart', async () => {
    const configDir = tempDir();
    const calls: SentMedia[] = [];
    const first = await start(configDir, makeConnector(calls));
    const env = first.envForChat('chat-1');
    await first.stop();
    await start(configDir, makeConnector(calls));

    const result = await runSend(makeSource('after-restart.txt', 'after'), env);

    expect(result.code).toBe(0);
    expect(calls).toHaveLength(1);
  });

  it('invalidates a capability as soon as its persisted record is deleted', async () => {
    const configDir = tempDir();
    const calls: SentMedia[] = [];
    const runtime = await start(configDir, makeConnector(calls));
    const env = runtime.envForChat('chat-1');
    fs.rmSync(capabilityRecordPath(configDir, readSendContext(env).capabilityId));

    const result = await runSend(makeSource('denied.txt', 'denied'), env);

    expect(result.code).toBe(1);
    expect(result.stderr).toContain('未发送');
    expect(calls).toHaveLength(0);
  });

  it('stops an in-flight upload on early auth rejection', async () => {
    const configDir = tempDir();
    const calls: SentMedia[] = [];
    const runtime = await start(configDir, makeConnector(calls));
    const env = runtime.envForChat('chat-1');
    fs.rmSync(capabilityRecordPath(configDir, readSendContext(env).capabilityId));

    const result = await runSend(makeSource('large.bin', Buffer.alloc(512 * 1024, 1)), env);

    expect(result.code).toBe(1);
    expect(result.stderr).toContain('未发送');
    expect(calls).toHaveLength(0);
  });

  it('does not revive an old process when a new agent capability is issued', async () => {
    const configDir = tempDir();
    const calls: SentMedia[] = [];
    const runtime = await start(configDir, makeConnector(calls));
    const oldEnv = runtime.envForChat('chat-1');
    fs.rmSync(capabilityRecordPath(configDir, readSendContext(oldEnv).capabilityId));
    const newEnv = runtime.envForChat('chat-1');
    const source = makeSource('after-reissue.txt', 'after');

    expect(newEnv[SEND_CONTEXT_ENV]).not.toBe(oldEnv[SEND_CONTEXT_ENV]);

    const oldResult = await runSend(source, oldEnv);
    const newResult = await runSend(source, newEnv);

    expect(oldResult.code).toBe(1);
    expect(newResult.code).toBe(0);
    expect(calls).toHaveLength(1);
  });

  it('rejects a capability after the instance bot identity changes', async () => {
    const configDir = tempDir();
    const calls: SentMedia[] = [];
    const first = await start(configDir, makeConnector(calls), 'app-old');
    const env = first.envForChat('chat-1');
    await first.stop();
    await start(configDir, makeConnector(calls), 'app-new');

    const result = await runSend(makeSource('denied.txt', 'denied'), env);

    expect(result.code).toBe(1);
    expect(calls).toHaveLength(0);
  });

  it('rejects files above the existing upload limit before sending bytes', async () => {
    const calls: SentMedia[] = [];
    const runtime = await start(tempDir(), makeConnector(calls));
    const source = path.join(tempDir(), 'too-large.bin');
    const handle = fs.openSync(source, 'w');
    fs.ftruncateSync(handle, MAX_FILE_UPLOAD_SIZE + 1);
    fs.closeSync(handle);

    const result = await runSend(source, runtime.envForChat('chat-1'));

    expect(result.code).toBe(1);
    expect(result.stderr).toContain('未发送');
    expect(calls).toHaveLength(0);
  });

  it('reports an uncertain outcome without retrying when Feishu delivery fails', async () => {
    const calls: SentMedia[] = [];
    const runtime = await start(
      tempDir(),
      makeConnector(calls, async () => {
        throw new Error('connection reset');
      }),
    );

    const result = await runSend(makeSource('maybe.txt', 'maybe'), runtime.envForChat('chat-1'));

    expect(result.code).toBe(1);
    expect(calls).toHaveLength(1);
    expect(result.stderr).toContain('可能已发送');
    expect(result.stderr).toContain('不要自动重试');
  });
});
