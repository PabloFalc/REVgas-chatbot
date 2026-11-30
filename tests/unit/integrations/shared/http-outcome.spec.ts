import { sendWithTimeout } from 'src/integrations/shared/http-outcome';
import { describe, expect, it, vi } from 'vitest';

describe('sendWithTimeout', () => {
  it('devolve response com corpo lido como JSON', async () => {
    const fetchFn = vi.fn(async () => new Response('{"a":1}', { status: 201 }));
    expect(await sendWithTimeout(fetchFn, 'https://x.test', { method: 'POST' }, 1000)).toEqual({
      kind: 'response',
      ok: true,
      status: 201,
      body: { a: 1 },
    });
    expect(fetchFn).toHaveBeenCalledWith(
      'https://x.test',
      expect.objectContaining({ method: 'POST', signal: expect.any(AbortSignal) }),
    );
  });

  it('devolve response com corpo lido como texto quando não é JSON', async () => {
    const fetchFn = vi.fn(async () => new Response('erro', { status: 502 }));
    expect(await sendWithTimeout(fetchFn, 'https://x.test', {}, 1000)).toEqual({
      kind: 'response',
      ok: false,
      status: 502,
      body: 'erro',
    });
  });

  it('devolve failure com timedOut quando o fetch estoura o tempo', async () => {
    const fetchFn = vi.fn(
      (_url: unknown, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
        }),
    ) as unknown as typeof fetch;
    expect(await sendWithTimeout(fetchFn, 'https://x.test', {}, 5)).toEqual({
      kind: 'failure',
      timedOut: true,
    });
  });

  it('devolve failure sem timedOut em erro de rede', async () => {
    const fetchFn = vi.fn(async () => {
      throw new TypeError('fetch failed');
    });
    expect(await sendWithTimeout(fetchFn, 'https://x.test', {}, 1000)).toEqual({
      kind: 'failure',
      timedOut: false,
    });
  });
});
