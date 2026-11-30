import type { WhatsappError } from 'src/core/errors/whatsapp/whatsapp.errors';
import { CloudApiWhatsappClient } from 'src/integrations/whatsapp/cloud-api-whatsapp.client';
import {
  FakeWhatsappClient,
  type WhatsappFailureKind,
} from 'src/integrations/whatsapp/fake-whatsapp.client';
import { describe, expect, it } from 'vitest';

const PHONE = '5586999991234';

const KINDS: WhatsappFailureKind[] = [
  'timeout',
  'network',
  'unauthorized',
  'rate_limited',
  'rejected',
  'server_error',
  'invalid_schema',
];

type Real = { status: number; body: unknown } | 'timeout' | 'network';

const REAL: Record<WhatsappFailureKind, Real> = {
  timeout: 'timeout',
  network: 'network',
  unauthorized: { status: 401, body: {} },
  rate_limited: { status: 429, body: {} },
  rejected: { status: 400, body: {} },
  server_error: { status: 503, body: {} },
  invalid_schema: { status: 200, body: { messages: [] } },
};

const shape = (error: unknown) => {
  const found = error as WhatsappError;
  return { name: found.name, kind: found.kind, status: found.status, code: found.code };
};

function realClient(kind: WhatsappFailureKind) {
  const response = REAL[kind];
  const fetchMock = async () => {
    if (response === 'timeout') throw Object.assign(new Error('timeout'), { name: 'TimeoutError' });
    if (response === 'network') throw new TypeError('fetch failed');
    return new Response(JSON.stringify(response.body), { status: response.status });
  };
  return new CloudApiWhatsappClient({
    baseUrl: 'https://graph.test',
    apiVersion: 'v23.0',
    phoneNumberId: '1',
    accessToken: 'token',
    timeoutMs: 1000,
    logger: { info: () => undefined, warn: () => undefined },
    fetch: fetchMock as unknown as typeof fetch,
  });
}

const catchError = async (work: () => Promise<unknown>) => {
  try {
    await work();
  } catch (error) {
    return error;
  }
  throw new Error('não falhou');
};

describe('FakeWhatsappClient', () => {
  it('failNext lança o erro real uma vez e volta a gravar o envio', async () => {
    const client = new FakeWhatsappClient();
    client.failNext('rate_limited');

    await expect(client.sendText({ to: PHONE, text: 'oi' })).rejects.toMatchObject({
      kind: 'rate_limited',
    });
    expect(client.sent).toHaveLength(0);
    await expect(client.sendText({ to: PHONE, text: 'oi' })).resolves.toEqual({
      id: 'wamid.fake.1',
    });
    expect(client.sent).toHaveLength(1);
  });

  it('failNext com times falha as próximas chamadas, de qualquer tipo de envio', async () => {
    const client = new FakeWhatsappClient();
    client.failNext('server_error', 2);

    await expect(
      client.sendButtons({ to: PHONE, body: 'Escolha', buttons: [{ id: 'a', title: 'A' }] }),
    ).rejects.toMatchObject({ kind: 'unavailable', status: 503 });
    await expect(client.markAsRead('wamid.1')).rejects.toMatchObject({ kind: 'unavailable' });
    await expect(client.markAsRead('wamid.1')).resolves.toBeUndefined();
  });

  it('clearFailures descarta as falhas pendentes e clear também', async () => {
    const client = new FakeWhatsappClient();
    client.failNext('timeout', 2);
    client.clearFailures();
    await expect(client.sendText({ to: PHONE, text: 'oi' })).resolves.toBeDefined();

    client.failNext('timeout');
    client.clear();
    await expect(client.sendText({ to: PHONE, text: 'oi' })).resolves.toBeDefined();
  });

  it.each(KINDS)('%s no envio lança o mesmo erro que o cliente real', async kind => {
    const fake = new FakeWhatsappClient();
    fake.failNext(kind);

    const thrown = await catchError(() => fake.sendText({ to: PHONE, text: 'oi' }));
    const real = await catchError(() => realClient(kind).sendText({ to: PHONE, text: 'oi' }));

    expect(shape(thrown)).toEqual(shape(real));
  });

  it.each(KINDS.filter(kind => kind !== 'invalid_schema'))(
    '%s ao marcar como lida lança o mesmo erro que o cliente real',
    async kind => {
      const fake = new FakeWhatsappClient();
      fake.failNext(kind);

      const thrown = await catchError(() => fake.markAsRead('wamid.1'));
      const real = await catchError(() => realClient(kind).markAsRead('wamid.1'));

      expect(shape(thrown)).toEqual(shape(real));
    },
  );
});
