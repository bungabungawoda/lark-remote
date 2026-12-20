export const SEND_CONTEXT_ENV = 'LARK_REMOTE_SEND_CONTEXT';

export type SendContext = { endpoint: string; capabilityId: string; token: string };

export type SendResponse = { ok: true } | { ok: false; message: string; unknown?: true };

export const isHexId = (value: unknown, length: number): value is string =>
  typeof value === 'string' && value.length === length && /^[0-9a-f]+$/.test(value);

export function parseSendContext(raw: string | undefined): SendContext | undefined {
  if (!raw) return;
  try {
    const value = JSON.parse(raw) as Partial<SendContext>;
    return typeof value.endpoint === 'string' &&
      isHexId(value.capabilityId, 32) &&
      isHexId(value.token, 64)
      ? (value as SendContext)
      : undefined;
  } catch {}
}
