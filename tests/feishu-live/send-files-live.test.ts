import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { FeishuConnector } from '../../src/connector/index.js';
import { loadConfig } from '../../src/config/index.js';
import { mergeProcessEnv, spawnProcess } from '../../src/platform/spawn.js';
import { SendRuntime, type SendConnector } from '../../src/send/runtime.js';
import { TEST_CONFIG_DIR, configPath, describeLive, skipIfNoConfig } from './live-helpers.js';

const PROJECT_ROOT = path.resolve(import.meta.dirname, '../..');
const FIXTURE_DIR = path.join(PROJECT_ROOT, 'tests', 'fixtures', 'send-live');
const PNG = fs.readFileSync(path.join(FIXTURE_DIR, 'live-image.png'));
const MP4 = fs.readFileSync(path.join(FIXTURE_DIR, 'live-video.mp4'));
const PDF = fs.readFileSync(path.join(FIXTURE_DIR, 'live-document.pdf'));

interface Delivered {
  kind: 'file' | 'image';
  fileName: string;
  bytes: Buffer;
  messageId: string;
}

interface CliResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

function runCli(filePath: string, env: NodeJS.ProcessEnv): Promise<CliResult> {
  return new Promise((resolve, reject) => {
    const child = spawnProcess('bun', ['src/cli.ts', 'send', filePath], {
      cwd: PROJECT_ROOT,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('live send CLI timed out'));
    }, 30_000);
    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf-8');
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf-8');
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

describeLive('飞书真实 API - lark-remote send 文件发送', () => {
  it('通过真实 CLI、本地发送入口和飞书 API 发送图片、视频、PDF 与文本文件', async () => {
    if (skipIfNoConfig()) return;
    const contactPath = path.join(TEST_CONFIG_DIR, 'startup-contact.json');
    if (!fs.existsSync(contactPath)) return;
    const contact = JSON.parse(fs.readFileSync(contactPath, 'utf-8')) as { chatId?: string };
    if (!contact.chatId) return;

    const config = loadConfig(configPath);
    const feishu = new FeishuConnector(config);
    await feishu.connect();

    const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lark-remote-send-live-'));
    const sampleDir = path.join(configDir, 'samples');
    fs.mkdirSync(sampleDir);
    const delivered: Delivered[] = [];
    const recordingConnector: SendConnector = {
      sendFile: async (chatId, filePath) => {
        const bytes = fs.readFileSync(filePath);
        const messageId = await feishu.sendFile(chatId, filePath);
        delivered.push({ kind: 'file', fileName: path.basename(filePath), bytes, messageId });
        return messageId;
      },
      sendImage: async (chatId, filePath) => {
        const bytes = fs.readFileSync(filePath);
        const messageId = await feishu.sendImage(chatId, filePath);
        delivered.push({ kind: 'image', fileName: path.basename(filePath), bytes, messageId });
        return messageId;
      },
    };
    const runtime = new SendRuntime({
      configDir,
      appId: config.feishu.appId,
      connector: recordingConnector,
    });
    let runtimeStarted = false;

    try {
      await runtime.start();
      runtimeStarted = true;
      const env = mergeProcessEnv(process.env, runtime.envForChat(contact.chatId));
      const samples = [
        { name: 'live-image.png', bytes: PNG, kind: 'image' },
        { name: 'live-video.mp4', bytes: MP4, kind: 'file' },
        { name: 'live-document.pdf', bytes: PDF, kind: 'file' },
        {
          name: 'live-notes.txt',
          bytes: Buffer.from('lark-remote live send test\n'),
          kind: 'file',
        },
      ] as const;

      for (const sample of samples) {
        const filePath = path.join(sampleDir, sample.name);
        fs.writeFileSync(filePath, sample.bytes);
        const result = await runCli(filePath, env);

        expect(result).toEqual({ code: 0, stdout: '', stderr: '' });
        const sent = delivered.at(-1);
        expect(sent).toMatchObject({
          kind: sample.kind,
          fileName: sample.name,
        });
        expect(sent?.messageId).toBeTruthy();
        expect(sent?.bytes.equals(sample.bytes)).toBe(true);
      }
    } finally {
      if (runtimeStarted) await runtime.stop();
      await feishu.disconnect();
      fs.rmSync(configDir, { recursive: true, force: true });
    }
  });
});
