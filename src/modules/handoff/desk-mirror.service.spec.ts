import type { PinoLogger } from 'nestjs-pino';
import { ChatwootError } from 'src/core/erros/chatwoot/chatwoot.errors';
import { FakeChatwootClient } from 'src/integrations/chatwoot/fake-chatwoot.client';
import { describe, expect, it, vi } from 'vitest';
import type { DeskContact, DeskThread } from './contracts/handoff.types';
import { DeskGateway } from './desk.gateway';
import { DeskMirrorService, type TurnRecord } from './desk-mirror.service';
import type { HandoffRepository } from './handoff.repository';

const PHONE = '5585999990000';

function setup() {
  const client = new FakeChatwootClient({ inboxId: 1 });
  const desk = new DeskGateway(client, { mode: 'fake', baseUrl: '', timeoutMs: 1, inboxId: 1 });
  const threads = new Map<string, DeskThread>();
  const contacts = new Map<string, DeskContact>();
  const repo = {
    getThread: async (phone: string) => threads.get(phone) ?? null,
    saveThread: async (phone: string, thread: DeskThread) => {
      threads.set(phone, thread);
    },
    clearThread: async (phone: string) => {
      threads.delete(phone);
    },
    getContact: async (phone: string) => contacts.get(phone) ?? null,
    saveContact: async (phone: string, contact: DeskContact) => {
      contacts.set(phone, contact);
    },
    clearContact: async (phone: string) => {
      contacts.delete(phone);
    },
    clearState: async () => undefined,
  } as unknown as HandoffRepository;
  const logger = { setContext: vi.fn(), warn: vi.fn() };
  const mirror = new DeskMirrorService(repo, desk, logger as unknown as PinoLogger);
  return { mirror, client, threads, contacts, logger };
}

function turn(overrides: Partial<TurnRecord> = {}): TurnRecord {
  return {
    phone: PHONE,
    name: 'Maria',
    inbound: { type: 'text', text: 'oi' },
    sensitive: false,
    botMessages: ['Olá!'],
    newCycle: false,
    ended: false,
    ...overrides,
  };
}

const noState = async () => null;

describe('DeskMirrorService', () => {
  it('etapa sensível posta [CPF ocultado]', async () => {
    const { mirror, client } = setup();
    await mirror.recordTurn(
      turn({ inbound: { type: 'text', text: '12345678909' }, sensitive: true }),
      noState,
    );
    const [conversation] = [...client.conversations.values()];
    expect(conversation.messages[0].content).toBe('[CPF ocultado]');
  });

  it('reaproveita a thread existente em ensureThread', async () => {
    const { mirror, client } = setup();
    const first = await mirror.ensureThread(PHONE, 'Maria');
    expect(await mirror.ensureThread(PHONE)).toBe(first);
    expect(client.conversations.size).toBe(1);
  });

  it('retryIfGone limpa o cache e repete uma vez quando a conversa sumiu', async () => {
    const { mirror, threads, logger } = setup();
    threads.set(PHONE, { conversationId: 99 });
    const run = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new ChatwootError('not_found', 'sumiu'))
      .mockResolvedValueOnce('ok');
    await expect(mirror.retryIfGone(PHONE, run)).resolves.toBe('ok');
    expect(run).toHaveBeenCalledTimes(2);
    expect(threads.has(PHONE)).toBe(false);
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain(PHONE);
  });

  it('retryIfGone repassa erros que não são conversa apagada', async () => {
    const { mirror } = setup();
    const run = vi.fn().mockRejectedValue(new ChatwootError('unavailable', 'fora'));
    await expect(mirror.retryIfGone(PHONE, run)).rejects.toThrow('fora');
    expect(run).toHaveBeenCalledOnce();
  });
});
