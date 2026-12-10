import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import axios from 'axios';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { FeishuConnector, REACTION_MAX_RETRIES } from './index.js';
import { AppConfigSchema, type AppConfig } from '../config/index.js';

vi.mock('@larksuite/channel', () => ({
  createLarkChannel: () => ({
    on: vi.fn(),
    connect: vi.fn().mockResolvedValue(undefined),
    disconnect: vi.fn(),
    send: vi.fn(),
    stream: vi.fn(),
    updateCard: vi.fn(),
    addReaction: vi.fn(),
    removeReactionByEmoji: vi.fn(),
  }),
}));

vi.mock('axios', () => {
  // 生产代码走 axios.create({ keepAlive agents }) 共享实例；mock 让 create()
  // 返回自身，directFeishuApi.post 与 axios.post 断言同一份 mock。
  const axiosMock: { post: ReturnType<typeof vi.fn>; create: ReturnType<typeof vi.fn> } = {
    post: vi.fn(),
    create: vi.fn(),
  };
  axiosMock.create.mockReturnValue(axiosMock);
  return { default: axiosMock };
});

vi.mock('../logger/index.js', async () =>
  (await import('../../tests/lib/logger-mock.js')).loggerModuleMock(),
);

const config: AppConfig = AppConfigSchema.parse({
  feishu: { appId: 'app-id', appSecret: 'app-secret' },
  claude: {
    model: 'claude-opus-4-8',
    effort: 'medium',
    permissionMode: 'auto',
    approvalTimeoutMs: 300000,
    idleTtlMinutes: 30,
    stopGraceMs: 5000,
  },
  idle: { watchdogMinutes: 15 },
  defaultAgent: 'claude',
  logging: { level: 'info' },
});

describe('FeishuConnector.sendWithRetry', () => {
  let connector: FeishuConnector;
  let mockChannel: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    connector = new FeishuConnector(config);
    mockChannel = connector.channel.send as ReturnType<typeof vi.fn>;
  });

  it('should succeed on first attempt', async () => {
    mockChannel.mockResolvedValueOnce({ messageId: 'msg-123' });

    const result = await connector.sendWithRetry('chat-1', { text: 'hello' });

    expect(result).toBe('msg-123');
    expect(mockChannel).toHaveBeenCalledTimes(1);
  });

  it('should retry once on rate limit error', async () => {
    mockChannel
      .mockRejectedValueOnce({ code: 'rate_limited', message: 'rate limited' })
      .mockResolvedValueOnce({ messageId: 'msg-456' });

    const result = await connector.sendWithRetry('chat-1', { text: 'hello' });

    expect(result).toBe('msg-456');
    expect(mockChannel).toHaveBeenCalledTimes(2);
  });

  it('should throw after retry fails on rate limit', async () => {
    mockChannel
      .mockRejectedValueOnce({ code: 'rate_limited', message: 'rate limited' })
      .mockRejectedValueOnce({ code: 'rate_limited', message: 'rate limited' });

    await expect(connector.sendWithRetry('chat-1', { text: 'hello' })).rejects.toEqual({
      code: 'rate_limited',
      message: 'rate limited',
    });
    expect(mockChannel).toHaveBeenCalledTimes(2);
  });

  it('should throw immediately on non-rate-limit errors', async () => {
    mockChannel.mockRejectedValueOnce({ code: 'internal_error', message: 'internal error' });

    await expect(connector.sendWithRetry('chat-1', { text: 'hello' })).rejects.toEqual({
      code: 'internal_error',
      message: 'internal error',
    });
    expect(mockChannel).toHaveBeenCalledTimes(1);
  });

  // §9.5：@larksuite/channel 把飞书限流码 99991400/99991401 归成
  // code='permission_denied'，原始业务码只留在 context / cause 链上，低版本 SDK
  // 干脆拼进 message。只认 code==='rate_limited' 会让这条重试路径对设计目标完全
  // 死亡 —— 所以每种形态各自钉住，缺一条就是「限流不重试」回归。
  const rateLimitShapes: Array<[string, unknown]> = [
    ['context.feishuCode', { code: 'permission_denied', context: { feishuCode: 99991400 } }],
    ['cause.code', { code: 'permission_denied', cause: { code: 99991401 } }],
    ['cause.data.code', { code: 'permission_denied', cause: { data: { code: 99991400 } } }],
    [
      'cause.response.data.code',
      { code: 'permission_denied', cause: { response: { data: { code: 99991401 } } } },
    ],
    ['message 里的业务码', new Error('send failed: 99991400 request frequency limited')],
  ];
  it.each(rateLimitShapes)('retries once on rate limit reported as %s', async (_shape, err) => {
    mockChannel.mockRejectedValueOnce(err).mockResolvedValueOnce({ messageId: 'msg-789' });

    await expect(connector.sendWithRetry('chat-1', { text: 'hello' })).resolves.toBe('msg-789');
    expect(mockChannel).toHaveBeenCalledTimes(2);
  });

  it('does not retry a permission_denied that is not a rate limit (99991663)', async () => {
    // 缺 scope 这类真权限错误重试无意义，只会放大无效出站。
    mockChannel.mockRejectedValueOnce({
      code: 'permission_denied',
      context: { feishuCode: 99991663 },
    });

    await expect(connector.sendWithRetry('chat-1', { text: 'hello' })).rejects.toMatchObject({
      code: 'permission_denied',
    });
    expect(mockChannel).toHaveBeenCalledTimes(1);
  });

  it('should handle 502 Bad Gateway and throw gracefully', async () => {
    const axiosError = new Error('Request failed with status code 502');
    Object.assign(axiosError, {
      isAxiosError: true,
      code: 'ERR_BAD_RESPONSE',
      response: { status: 502 },
    });
    mockChannel.mockRejectedValueOnce(axiosError);

    // Should throw, not crash
    await expect(connector.sendWithRetry('chat-1', { text: 'hello' })).rejects.toBeDefined();
    expect(mockChannel).toHaveBeenCalledTimes(1);
  });

  it('should handle network errors gracefully', async () => {
    const networkError = new Error('ECONNREFUSED');
    Object.assign(networkError, { code: 'ECONNREFUSED' });
    mockChannel.mockRejectedValueOnce(networkError);

    await expect(connector.sendWithRetry('chat-1', { text: 'hello' })).rejects.toBeDefined();
    expect(mockChannel).toHaveBeenCalledTimes(1);
  });
});

describe('FeishuConnector.updateCard', () => {
  let connector: FeishuConnector;
  let mockChannel: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    connector = new FeishuConnector(config);
    mockChannel = connector.channel.updateCard as ReturnType<typeof vi.fn>;
  });

  it('should handle 502 error without crashing', async () => {
    const axiosError = new Error('Bad Gateway');
    Object.assign(axiosError, {
      isAxiosError: true,
      code: 'ERR_BAD_RESPONSE',
      response: { status: 502 },
    });
    mockChannel.mockRejectedValueOnce(axiosError);

    // 错误被包装传播，且 formatError 保留 HTTP status 分类信息
    await expect(connector.updateCard('msg-123', { config: {} })).rejects.toMatchObject({
      message: expect.stringContaining('(HTTP 502)'),
    });
  });

  it('should handle 503 error gracefully', async () => {
    const axiosError = new Error('Service Unavailable');
    Object.assign(axiosError, {
      isAxiosError: true,
      code: 'ERR_BAD_RESPONSE',
      response: { status: 503 },
    });
    mockChannel.mockRejectedValueOnce(axiosError);

    await expect(connector.updateCard('msg-123', { config: {} })).rejects.toMatchObject({
      message: expect.stringContaining('(HTTP 503)'),
    });
  });

  it('should handle timeout errors', async () => {
    const axiosError = new Error('timeout');
    Object.assign(axiosError, { code: 'ETIMEDOUT' });
    mockChannel.mockRejectedValueOnce(axiosError);

    await expect(connector.updateCard('msg-123', { config: {} })).rejects.toMatchObject({
      message: expect.stringContaining('(code: ETIMEDOUT)'),
    });
  });

  it('should return successfully when updateCard succeeds', async () => {
    mockChannel.mockResolvedValueOnce(undefined);

    await expect(connector.updateCard('msg-123', { config: {} })).resolves.not.toThrow();
    expect(mockChannel).toHaveBeenCalledTimes(1);
  });
});

describe('FeishuConnector.streamCard', () => {
  let connector: FeishuConnector;
  let mockChannel: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    connector = new FeishuConnector(config);
    mockChannel = connector.channel.stream as ReturnType<typeof vi.fn>;
  });

  it('should return messageId on success', async () => {
    mockChannel.mockResolvedValueOnce({ messageId: 'msg-123' });

    const result = await connector.streamCard('chat-1', { config: {} }, async () => {});

    expect(result).toBe('msg-123');
    expect(mockChannel).toHaveBeenCalledTimes(1);
  });

  it('should throw formatted error on 502', async () => {
    const axiosError = new Error('Bad Gateway');
    Object.assign(axiosError, {
      isAxiosError: true,
      code: 'ERR_BAD_RESPONSE',
      response: { status: 502 },
    });
    mockChannel.mockRejectedValueOnce(axiosError);

    await expect(
      connector.streamCard('chat-1', { config: {} }, async () => {}),
    ).rejects.toMatchObject({
      message: expect.stringContaining('streamCard failed: Bad Gateway (HTTP 502)'),
    });
  });

  it('should throw formatted error on network error', async () => {
    const networkError = new Error('ECONNRESET');
    Object.assign(networkError, { code: 'ECONNRESET' });
    mockChannel.mockRejectedValueOnce(networkError);

    await expect(
      connector.streamCard('chat-1', { config: {} }, async () => {}),
    ).rejects.toMatchObject({
      message: expect.stringContaining('streamCard failed: ECONNRESET (code: ECONNRESET)'),
    });
  });
});

describe('FeishuConnector.sendFile', () => {
  let axiosMock: ReturnType<typeof vi.fn>;
  let fetchMock: ReturnType<typeof vi.fn>;
  let tmpDir: string;
  let filePath: string;

  beforeEach(() => {
    axiosMock = vi.mocked(axios.post);
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    // Create a real temp file for the test
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lark-test-'));
    filePath = path.join(tmpDir, 'test.txt');
    fs.writeFileSync(filePath, 'hello');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('should throw formatted error when token request fails', async () => {
    const networkError = new Error('Network Error');
    Object.assign(networkError, { code: 'ENOTFOUND' });
    axiosMock.mockRejectedValueOnce(networkError);

    const connector = new FeishuConnector(config);
    await expect(connector.sendFile('chat-1', filePath)).rejects.toThrow(/sendFile failed/);
  });

  it('should throw formatted error when upload fails', async () => {
    axiosMock.mockResolvedValueOnce({ data: { tenant_access_token: 'token' } });
    fetchMock.mockRejectedValueOnce(new Error('upload failed'));

    const connector = new FeishuConnector(config);
    await expect(connector.sendFile('chat-1', filePath)).rejects.toThrow(/sendFile failed/);
  });

  it('should throw formatted error when message send fails', async () => {
    axiosMock
      .mockResolvedValueOnce({ data: { tenant_access_token: 'token' } })
      .mockRejectedValueOnce(new Error('message failed'));
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ code: 0, data: { file_key: 'key' } }),
    });

    const connector = new FeishuConnector(config);
    await expect(connector.sendFile('chat-1', filePath)).rejects.toThrow(/sendFile failed/);
  });
});

describe('FeishuConnector.disconnect', () => {
  let connector: FeishuConnector;
  let mockChannel: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    connector = new FeishuConnector(config);
    mockChannel = connector.channel.disconnect as ReturnType<typeof vi.fn>;
  });

  it('should handle disconnect error gracefully', async () => {
    mockChannel.mockRejectedValueOnce(new Error('WebSocket error'));

    // Should not throw unhandled rejection - error is logged but not propagated
    await expect(connector.disconnect()).resolves.not.toThrow();
  });

  it('clears the connected flag on a clean disconnect', async () => {
    await connector.connect();
    expect(connector.connected).toBe(true);

    await connector.disconnect();

    // /restart 与看门狗都读 connected：置位漏掉会让进程以为还连着，不再重连
    expect(connector.connected).toBe(false);
  });

  it('clears the connected flag even when the SDK throws', async () => {
    await connector.connect();
    mockChannel.mockRejectedValueOnce(new Error('WebSocket error'));

    await connector.disconnect();

    expect(connector.connected).toBe(false);
  });
});

describe('FeishuConnector reaction retry', () => {
  let connector: FeishuConnector;
  let addReaction: ReturnType<typeof vi.fn>;
  let removeReactionByEmoji: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    connector = new FeishuConnector(config);
    addReaction = connector.channel.addReaction as ReturnType<typeof vi.fn>;
    removeReactionByEmoji = connector.channel.removeReactionByEmoji as ReturnType<typeof vi.fn>;
  });

  it('retries a transient addReaction failure and succeeds', async () => {
    addReaction
      .mockRejectedValueOnce({ code: 'ECONNRESET', message: 'socket closed unexpectedly' })
      .mockResolvedValueOnce('reaction-1');

    await connector.addReaction('msg-1', 'Typing');

    expect(addReaction).toHaveBeenCalledTimes(2);
  });

  it('gives up after the retry limit without throwing', async () => {
    addReaction.mockRejectedValue({ code: 'ECONNRESET', message: 'socket closed unexpectedly' });

    await expect(connector.addReaction('msg-1', 'Typing')).resolves.toBeUndefined();

    expect(addReaction).toHaveBeenCalledTimes(REACTION_MAX_RETRIES + 1);
  });

  it('does not retry a business rejection', async () => {
    addReaction.mockRejectedValueOnce({
      message: 'invalid emoji',
      response: { status: 400, data: { code: 230027 } },
    });

    await connector.addReaction('msg-1', 'Typing');

    expect(addReaction).toHaveBeenCalledTimes(1);
  });

  it('retries a transient removeReactionByEmoji failure', async () => {
    removeReactionByEmoji
      .mockRejectedValueOnce({ code: 'ETIMEDOUT', message: 'request timed out' })
      .mockResolvedValueOnce(true);

    await connector.removeReactionByEmoji('msg-1', 'Typing');

    expect(removeReactionByEmoji).toHaveBeenCalledTimes(2);
  });
});
