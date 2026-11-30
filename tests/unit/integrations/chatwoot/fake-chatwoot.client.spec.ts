import { describe, expect, it } from 'vitest';
import { ChatwootError } from 'src/core/errors/chatwoot/chatwoot.errors';
import type { ChatwootFailureKind } from 'src/integrations/chatwoot/chatwoot-failure';
import { FakeChatwootClient } from 'src/integrations/chatwoot/fake-chatwoot.client';
import { HttpChatwootClient } from 'src/integrations/chatwoot/http-chatwoot.client';

describe('FakeChatwootClient', () => {
  it('cria contato, conversa pending, mensagens e muda o status', async () => {
    const client = new FakeChatwootClient();
    expect(await client.findContact('5586999991234')).toBeNull();

    const created = await client.createContact({
      name: 'Ana',
      identifier: '5586999991234',
      phoneNumber: '+5586999991234',
      sourceId: 'src-1',
    });
    const found = await client.findContact('5586999991234');
    expect(found?.id).toBe(created.contactId);

    const conversation = await client.createConversation({
      contactId: created.contactId,
      sourceId: created.sourceId,
      status: 'pending',
    });
    const message = await client.createMessage(conversation.id, {
      content: 'oi',
      type: 'incoming',
    });
    await client.setStatus(conversation.id, 'open');

    const stored = client.conversations.get(conversation.id);
    expect(stored?.status).toBe('open');
    expect(stored?.messages).toEqual([
      { id: message.id, content: 'oi', type: 'incoming', private: false },
    ]);
  });

  it('failNext afeta só a próxima chamada', async () => {
    const client = new FakeChatwootClient();
    client.failNext();
    await expect(client.findContact('1')).rejects.toBeInstanceOf(ChatwootError);
    await expect(client.findContact('1')).resolves.toBeNull();
  });

  it('clear limpa o estado', async () => {
    const client = new FakeChatwootClient();
    await client.createContact({ name: 'A', identifier: '1', phoneNumber: '+1', sourceId: 's' });
    client.clear();
    expect(client.contacts).toHaveLength(0);
  });

  it('usa o inboxId configurado como chave de sourceIds', async () => {
    const client = new FakeChatwootClient({ inboxId: 7 });
    await client.createContact({
      name: 'A',
      identifier: '5586999991234',
      phoneNumber: '+5586999991234',
      sourceId: 's1',
    });
    const contact = await client.findContact('5586999991234');
    expect(contact?.sourceIds).toEqual({ 7: 's1' });
    await client.createContactInbox(contact?.id as number, 's2');
    expect((await client.findContact('5586999991234'))?.sourceIds).toEqual({ 7: 's2' });
  });
});

describe('FakeChatwootClient com falha injetada', () => {
  type Real = { status: number; body: unknown } | 'timeout' | 'network';
  const REAL: Record<ChatwootFailureKind, Real> = {
    timeout: 'timeout',
    network: 'network',
    unauthorized: { status: 401, body: {} },
    not_found: { status: 404, body: {} },
    rejected: { status: 422, body: {} },
    server_error: { status: 503, body: {} },
    invalid_schema: { status: 200, body: { unexpected: true } },
  };
  const KINDS = Object.keys(REAL) as ChatwootFailureKind[];

  const realClient = (kind: ChatwootFailureKind) => {
    const response = REAL[kind];
    const fetchMock = async () => {
      if (response === 'timeout')
        throw Object.assign(new Error('timeout'), { name: 'TimeoutError' });
      if (response === 'network') throw new TypeError('fetch failed');
      return new Response(JSON.stringify(response.body), { status: response.status });
    };
    return new HttpChatwootClient({
      baseUrl: 'http://chat.test',
      accountId: 1,
      inboxId: 2,
      apiToken: 'api-token',
      botToken: 'bot-token',
      timeoutMs: 1000,
      logger: { info: () => undefined, warn: () => undefined },
      fetch: fetchMock as unknown as typeof fetch,
    });
  };

  const catchError = async (work: () => Promise<unknown>) => {
    try {
      await work();
    } catch (error) {
      return error as ChatwootError;
    }
    throw new Error('não falhou');
  };

  const shape = (error: ChatwootError) => ({
    name: error.name,
    kind: error.kind,
    status: error.status,
  });

  it.each(KINDS)('%s numa escrita lança o mesmo erro que o cliente real', async kind => {
    const fake = new FakeChatwootClient();
    fake.failNext(kind);

    const thrown = await catchError(() =>
      fake.createConversation({ contactId: 1, sourceId: 's', status: 'open' }),
    );
    const real = await catchError(() =>
      realClient(kind).createConversation({ contactId: 1, sourceId: 's', status: 'open' }),
    );

    expect(shape(thrown)).toEqual(shape(real));
  });

  it.each(KINDS.filter(kind => kind !== 'invalid_schema'))(
    '%s numa leitura lança o mesmo erro que o cliente real',
    async kind => {
      const fake = new FakeChatwootClient();
      fake.failNext(kind);

      const thrown = await catchError(() => fake.findContact('5586999991234'));
      const real = await catchError(() => realClient(kind).findContact('5586999991234'));

      expect(shape(thrown)).toEqual(shape(real));
    },
  );

  it('failNext com times e clearFailures', async () => {
    const client = new FakeChatwootClient();
    client.failNext('server_error', 2);
    await expect(client.findContact('1')).rejects.toBeInstanceOf(ChatwootError);
    await expect(client.findContact('1')).rejects.toBeInstanceOf(ChatwootError);
    await expect(client.findContact('1')).resolves.toBeNull();

    client.failNext('network', 2);
    client.clearFailures();
    await expect(client.findContact('1')).resolves.toBeNull();
  });
});
