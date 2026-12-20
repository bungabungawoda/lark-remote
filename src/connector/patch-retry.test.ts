import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import { FeishuConnector, PATCH_MAX_RETRIES, PATCH_RATE_LIMIT_MAX_RETRIES } from './index.js';
import { AppConfigSchema, type AppConfig } from '../config/index.js';

/** Narrow patch signature (mirrors the production PatchableMessageService boundary). */
type PatchStubFn = (...args: unknown[]) => Promise<{ code?: number; msg?: string }>;

/**
 * 卡片 patch 的瞬态错误重试（socket-close 断连）。
 *
 * 流式卡片的 patch 由 @larksuite/channel 的 CardStreamController 经 throttle
 * 延迟触发：controller.update() 调完 throttle.note() 就 resolve，不等真正的
 * patch —— 失败是一条脱离 await 链的 detached rejection，调用方 try/catch
 * 挡不住，只能冒泡到 process.unhandledRejection。所以重试必须做在 patch 出口本身。
 */
let patchStub: Mock<PatchStubFn>;

vi.mock('@larksuite/channel', () => ({
  createLarkChannel: () => ({
    on: vi.fn(),
    connect: vi.fn().mockResolvedValue(undefined),
    disconnect: vi.fn(),
    send: vi.fn(),
    stream: vi.fn(),
    updateCard: vi.fn(),
    addReaction: vi.fn(),
    rawClient: {
      im: {
        v1: {
          message: {
            patch: (...args: unknown[]) => (patchStub ??= vi.fn<PatchStubFn>())(...args),
          },
        },
      },
    },
  }),
}));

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

/** axios-style socket-close failure: no HTTP response, transient code. */
function socketClosedError(): Error {
  return Object.assign(new Error('Socket is closed'), {
    isAxiosError: true,
    code: 'ERR_SOCKET_CLOSED',
  });
}

/** Feishu 230020: HTTP 400 with a business code in the response body. */
function messageUpdateTooFrequentError(): Error {
  return Object.assign(new Error('Request failed with status code 400'), {
    isAxiosError: true,
    response: {
      status: 400,
      data: {
        code: 230020,
        msg: 'This operation triggers the frequency limit, ext=Update the single messages too frequently',
      },
    },
  });
}

function getWrappedPatch(connector: FeishuConnector) {
  return connector.channel.rawClient.im.v1.message.patch;
}

const request = { path: { message_id: 'om_retry' }, data: { content: '{}' } };

beforeEach(() => {
  patchStub = vi.fn<PatchStubFn>();
});

describe('message.patch retry on transient errors', () => {
  it('retries a socket-closed failure and returns the eventual success', async () => {
    patchStub
      .mockRejectedValueOnce(socketClosedError())
      .mockResolvedValueOnce({ code: 0, msg: 'ok' });

    const connector = new FeishuConnector(config);
    const result = await getWrappedPatch(connector)(request);

    expect(patchStub).toHaveBeenCalledTimes(2);
    expect(result).toEqual({ code: 0, msg: 'ok' });
  }, 20_000);

  it(`gives up after ${PATCH_MAX_RETRIES} retries and rethrows the last error`, async () => {
    patchStub.mockRejectedValue(socketClosedError());

    const connector = new FeishuConnector(config);
    const patch = getWrappedPatch(connector);

    await expect(patch(request)).rejects.toMatchObject({ code: 'ERR_SOCKET_CLOSED' });
    // 1 次原始尝试 + PATCH_MAX_RETRIES 次重试
    expect(patchStub).toHaveBeenCalledTimes(PATCH_MAX_RETRIES + 1);
  }, 20_000);

  it('retries 5xx but NOT 4xx business rejections', async () => {
    patchStub
      .mockRejectedValueOnce(Object.assign(new Error('bad gateway'), { response: { status: 502 } }))
      .mockResolvedValueOnce({ code: 0, msg: 'ok' });
    const connector = new FeishuConnector(config);
    await expect(getWrappedPatch(connector)(request)).resolves.toEqual({ code: 0, msg: 'ok' });
    expect(patchStub).toHaveBeenCalledTimes(2);

    patchStub.mockReset();
    const badRequest = Object.assign(new Error('bad request'), {
      response: { status: 400, data: { code: 230027 } },
    });
    patchStub.mockRejectedValue(badRequest);
    const connector2 = new FeishuConnector(config);
    await expect(getWrappedPatch(connector2)(request)).rejects.toBe(badRequest);
    // 4xx 重试没有意义：一次就放弃
    expect(patchStub).toHaveBeenCalledTimes(1);
  }, 20_000);

  it('does not retry a plain programming error', async () => {
    const bug = new TypeError('x is not a function');
    patchStub.mockRejectedValue(bug);

    const connector = new FeishuConnector(config);
    await expect(getWrappedPatch(connector)(request)).rejects.toBe(bug);
    expect(patchStub).toHaveBeenCalledTimes(1);
  }, 20_000);

  it('retries 230020 with second-level backoff and returns the eventual success', async () => {
    patchStub
      .mockRejectedValueOnce(messageUpdateTooFrequentError())
      .mockResolvedValueOnce({ code: 0, msg: 'ok' });

    vi.useFakeTimers();
    try {
      const connector = new FeishuConnector(config);
      const pending = getWrappedPatch(connector)(request);
      const expectation = expect(pending).resolves.toEqual({ code: 0, msg: 'ok' });
      await vi.advanceTimersByTimeAsync(1000);
      await expectation;
      expect(patchStub).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  }, 20_000);

  it(`gives up after ${PATCH_RATE_LIMIT_MAX_RETRIES} rate-limit retries`, async () => {
    const rateLimited = messageUpdateTooFrequentError();
    patchStub.mockRejectedValue(rateLimited);

    vi.useFakeTimers();
    try {
      const connector = new FeishuConnector(config);
      const pending = getWrappedPatch(connector)(request);
      const expectation = expect(pending).rejects.toBe(rateLimited);
      // 1s + 2s + 4s；推进到超过总退避时间，确保最后一次重试已经执行。
      await vi.advanceTimersByTimeAsync(7000);
      await expectation;
      expect(patchStub).toHaveBeenCalledTimes(PATCH_RATE_LIMIT_MAX_RETRIES + 1);
    } finally {
      vi.useRealTimers();
    }
  }, 20_000);

  it('still passes business-code responses through without retrying', async () => {
    patchStub.mockResolvedValue({ code: 11310, msg: 'too many tables' });

    const connector = new FeishuConnector(config);
    const result = await getWrappedPatch(connector)(request);

    expect(result).toEqual({ code: 11310, msg: 'too many tables' });
    expect(patchStub).toHaveBeenCalledTimes(1);
  }, 20_000);
});
