import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runSendCli } from '../../src/send/client.js';
import { SEND_CONTEXT_ENV, type SendContext } from '../../src/send/protocol.js';
import { SendRuntime, type SendConnector } from '../../src/send/runtime.js';

export interface SentMedia {
  kind: 'file' | 'image';
  chatId: string;
  fileName: string;
  bytes: Buffer;
  tempPath: string;
}

export function makeConnector(
  calls: SentMedia[],
  result: () => Promise<string> = async () => 'message-1',
): SendConnector {
  const send = (kind: 'file' | 'image') => async (chatId: string, filePath: string) => {
    calls.push({
      kind,
      chatId,
      fileName: path.basename(filePath),
      bytes: fs.readFileSync(filePath),
      tempPath: filePath,
    });
    return result();
  };
  return { sendFile: send('file'), sendImage: send('image') };
}

export function makeTempDir(prefix = 'lark-remote-send-'): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export async function startSendRuntime(
  configDir: string,
  connector: SendConnector,
  appId = 'app-1',
): Promise<SendRuntime> {
  const runtime = new SendRuntime({ configDir, appId, connector });
  await runtime.start();
  return runtime;
}

export function readSendContext(env: NodeJS.ProcessEnv): SendContext {
  const raw = env[SEND_CONTEXT_ENV];
  if (!raw) throw new Error('missing send context');
  return JSON.parse(raw) as SendContext;
}

export function capabilityRecordPath(configDir: string, capabilityId: string): string {
  return path.join(configDir, 'send', 'capabilities', `${capabilityId}.json`);
}

export async function runSend(
  filePath: string,
  env: NodeJS.ProcessEnv,
): Promise<{ code: number; stdout: string; stderr: string }> {
  let stdout = '';
  let stderr = '';
  const code = await runSendCli([filePath], {
    env,
    stdout: (text) => {
      stdout += text;
    },
    stderr: (text) => {
      stderr += text;
    },
  });
  return { code, stdout, stderr };
}
