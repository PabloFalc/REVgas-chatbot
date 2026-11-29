import type { PinoLogger } from 'nestjs-pino';
import { ChatwootError } from 'src/core/erros/chatwoot/chatwoot.errors';
import { FakeChatwootClient } from 'src/integrations/chatwoot/fake-chatwoot.client';
import type { BotEventsRepository } from 'src/modules/metrics/bot-events.repository';
import { parseServiceHours, type ServiceWindow } from 'src/utils/service-hours';
import { describe, expect, it, vi } from 'vitest';
import type { DeskContact, DeskThread, HandoffState } from './contracts/handoff.types';
import { EMERGENCY_NOTE, EXPIRED_NOTE, LEFT_NOTE } from './contracts/handoff-note';
import { DeskGateway } from './desk.gateway';
import { DeskMirrorService } from './desk-mirror.service';
import type { HandoffRepository } from './handoff.repository';
import { HandoffService, type TurnRecord } from './handoff.service';

const PHONE = '5585999990000';
const NOW = new Date('2026-11-09T10:00:00-03:00');
const CPF_DIGITS = /\d{11}|\d{3}\.\d{3}\.\d{3}-\d{2}/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CYCLE_ID = '0b6f6c1e-2d1c-4e53-9a43-5b1f1f3e7a10';

function memoryRepository() {
  const states = new Map<string, HandoffState>();
  const threads = new Map<string, DeskThread>();
  const contacts = new Map<string, DeskContact>();
  const claimed = new Set<number>();
  const repo = {
    getState: async (phone: string) => states.get(phone) ?? null,
    saveState: async (phone: string, state: HandoffState) => {
      states.set(phone, state);
    },
    clearState: async (phone: string) => {
      states.delete(phone);
    },
    listStates: async () => [...states.values()],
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
    claimDeskMessage: async (id: number) => {
      if (claimed.has(id)) return false;
      claimed.add(id);
      return true;
    },
  };
  return { repo: repo as unknown as HandoffRepository, states, threads, contacts };
}

function setup(options: { now?: Date; hours?: ServiceWindow[]; disabled?: boolean } = {}) {
  const client = new FakeChatwootClient({ inboxId: 1 });
  const desk = new DeskGateway(options.disabled ? null : client, {
    mode: options.disabled ? 'off' : 'fake',
    baseUrl: '',
    timeoutMs: 1,
    inboxId: 1,
  });
  const memory = memoryRepository();
  const logger = {
    setContext: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    debug: vi.fn(),
  };
  let current = options.now ?? NOW;
  const clock = { now: () => current };
  const events = { record: vi.fn() };
  const service = new HandoffService(
    memory.repo,
    desk,
    new DeskMirrorService(memory.repo, desk, logger as unknown as PinoLogger),
    logger as unknown as PinoLogger,
    clock,
    options.hours ?? [],
    events as unknown as BotEventsRepository,
  );
  const advance = (ms: number) => {
    current = new Date(current.getTime() + ms);
  };
  return { service, client, logger, events, advance, ...memory };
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

function allMessages(client: FakeChatwootClient) {
  return [...client.conversations.values()].flatMap(conversation => conversation.messages);
}

function minutesAgo(minutes: number): string {
  return new Date(NOW.getTime() - minutes * 60_000).toISOString();
}

describe('HandoffService', () => {
  describe('requestHandoff', () => {
    it('entra na fila com nota, conversa open e estado queued', async () => {
      const { service, client, states } = setup();
      const outcome = await service.requestHandoff({
        phone: PHONE,
        reason: 'customer_request',
        summary: null,
      });
      expect(outcome).toEqual({ status: 'queued', open: true, nextOpening: null });
      const [conversation] = [...client.conversations.values()];
      expect(conversation.status).toBe('open');
      const note = conversation.messages.find(message => message.private);
      expect(note?.content).toContain('Cliente pediu atendente');
      expect(states.get(PHONE)).toEqual({
        status: 'queued',
        conversationId: conversation.id,
        reason: 'customer_request',
        since: NOW.toISOString(),
        requestedAt: NOW.toISOString(),
        handoffId: expect.stringMatching(UUID),
      });
    });

    it('mantém o handoff local quando Chatwoot falha', async () => {
      const { service, client, states, threads, logger } = setup();
      vi.spyOn(client, 'createMessage').mockRejectedValueOnce(
        new ChatwootError('unavailable', 'Chatwoot fora do ar'),
      );
      const outcome = await service.requestHandoff({
        phone: PHONE,
        reason: 'customer_request',
        summary: null,
      });
      expect(outcome.status).toBe('queued');
      const [conversation] = [...client.conversations.values()];
      expect(states.get(PHONE)).toMatchObject({
        status: 'queued',
        conversationId: conversation.id,
      });
      expect(threads.get(PHONE)).toEqual({ conversationId: conversation.id });
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ component: 'handoff', error: 'unavailable' }),
        expect.any(String),
      );
      expect(JSON.stringify(logger.warn.mock.calls)).not.toContain(PHONE);
      expect(
        (await service.requestHandoff({ phone: PHONE, reason: 'customer_request', summary: null }))
          .status,
      ).toBe('alreadyQueued');
    });

    it('marca handoff com etiqueta e prioridade configuradas', async () => {
      const cases = [
        { reason: 'emergency', labels: ['emergency'], priority: 'urgent' },
        { reason: 'sale_failed', labels: ['sale-failure'], priority: 'high' },
        { reason: 'sale_cancellation', labels: ['sale-cancellation'], priority: 'high' },
        { reason: 'quantity_limit', labels: ['needs-review'], priority: null },
        { reason: 'customer_request', labels: ['customer-request'], priority: null },
      ] as const;
      for (const { reason, labels, priority } of cases) {
        const { service, client } = setup();
        await service.requestHandoff({ phone: PHONE, reason, summary: null });
        const [conversation] = [...client.conversations.values()];
        expect(conversation.labels).toEqual(labels);
        expect(conversation.priority).toBe(priority);
        expect(conversation.status).toBe('open');
      }
    });

    it('mantém o handoff na fila quando etiqueta e prioridade são recusadas', async () => {
      const { service, client, states, logger } = setup();
      vi.spyOn(client, 'setLabels').mockRejectedValueOnce(
        new ChatwootError('rejected', 'Etiqueta recusada', 422),
      );
      vi.spyOn(client, 'setPriority').mockRejectedValueOnce(
        new ChatwootError('rejected', 'Prioridade recusada', 422),
      );
      const outcome = await service.requestHandoff({
        phone: PHONE,
        reason: 'emergency',
        summary: null,
      });
      expect(outcome.status).toBe('queued');
      const [conversation] = [...client.conversations.values()];
      expect(conversation.status).toBe('open');
      expect(states.get(PHONE)).toMatchObject({ status: 'queued', reason: 'emergency' });
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ component: 'handoff', error: 'rejected' }),
        expect.any(String),
      );
      expect(JSON.stringify(logger.warn.mock.calls)).not.toContain(PHONE);
    });

    it('falha da etiqueta não impede a prioridade', async () => {
      const { service, client } = setup();
      vi.spyOn(client, 'setLabels').mockRejectedValueOnce(
        new ChatwootError('unavailable', 'Chatwoot fora do ar'),
      );
      await service.requestHandoff({ phone: PHONE, reason: 'emergency', summary: null });
      const [conversation] = [...client.conversations.values()];
      expect(conversation.priority).toBe('urgent');
    });

    it('não anota nem afirma ticket quando a conversa não abre', async () => {
      const { service, client, states } = setup();
      const setLabels = vi.spyOn(client, 'setLabels');
      const setPriority = vi.spyOn(client, 'setPriority');
      client.failNext();
      const outcome = await service.requestHandoff({
        phone: PHONE,
        reason: 'emergency',
        summary: null,
      });
      expect(outcome.status).toBe('unavailable');
      expect(states.size).toBe(0);
      expect(setLabels).not.toHaveBeenCalled();
      expect(setPriority).not.toHaveBeenCalled();
    });

    it('persiste queued antes de postar a nota e abrir a conversa', async () => {
      const { service, client, states } = setup();
      const seen: Array<string | undefined> = [];
      const postNote = client.createMessage.bind(client);
      vi.spyOn(client, 'createMessage').mockImplementation(async (id, input) => {
        seen.push(states.get(PHONE)?.status);
        return postNote(id, input);
      });
      const setStatus = client.setStatus.bind(client);
      vi.spyOn(client, 'setStatus').mockImplementation(async (id, status) => {
        seen.push(states.get(PHONE)?.status);
        return setStatus(id, status);
      });
      await service.requestHandoff({ phone: PHONE, reason: 'customer_request', summary: null });
      expect(seen).toEqual(['queued', 'queued']);
    });

    it('segunda chamada devolve alreadyQueued sem nota nova', async () => {
      const { service, client } = setup();
      const request = { phone: PHONE, reason: 'customer_request' as const, summary: null };
      await service.requestHandoff(request);
      const before = allMessages(client).length;
      const outcome = await service.requestHandoff(request);
      expect(outcome.status).toBe('alreadyQueued');
      expect(allMessages(client)).toHaveLength(before);
    });

    it('não abre ticket duplicado quando o pedido já está na fila', async () => {
      const { service, client } = setup();
      const request = { phone: PHONE, reason: 'customer_request' as const, summary: null };
      await service.requestHandoff(request);
      const outcome = await service.requestHandoff({ ...request, reason: 'quantity_limit' });
      expect(outcome.status).toBe('alreadyQueued');
      expect(client.conversations.size).toBe(1);
      expect(allMessages(client).filter(message => message.private)).toHaveLength(1);
    });

    it('emergência já na fila deixa a nota de emergência e devolve alreadyQueued', async () => {
      const { service, client } = setup();
      await service.requestHandoff({ phone: PHONE, reason: 'customer_request', summary: null });
      const before = allMessages(client).length;
      const outcome = await service.requestHandoff({
        phone: PHONE,
        reason: 'emergency',
        summary: null,
      });
      expect(outcome.status).toBe('alreadyQueued');
      const messages = allMessages(client);
      expect(messages).toHaveLength(before + 1);
      expect(messages.at(-1)).toMatchObject({ content: EMERGENCY_NOTE, private: true });
    });

    it('emergência na fila com o Chatwoot fora avisa e ainda devolve alreadyQueued', async () => {
      const { service, client, logger } = setup();
      await service.requestHandoff({ phone: PHONE, reason: 'customer_request', summary: null });
      client.failNext();
      const outcome = await service.requestHandoff({
        phone: PHONE,
        reason: 'emergency',
        summary: null,
      });
      expect(outcome.status).toBe('alreadyQueued');
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ component: 'handoff', error: 'unavailable' }),
        expect.any(String),
      );
      expect(JSON.stringify(logger.warn.mock.calls)).not.toContain(PHONE);
    });

    it('estado active devolve active', async () => {
      const { service, states } = setup();
      states.set(PHONE, {
        status: 'active',
        conversationId: 9,
        reason: 'agent',
        since: minutesAgo(10),
        lastAgentAt: minutesAgo(5),
      });
      const outcome = await service.requestHandoff({
        phone: PHONE,
        reason: 'customer_request',
        summary: null,
      });
      expect(outcome.status).toBe('active');
    });

    it('reaproveita a conversa do ciclo atual', async () => {
      const { service, client, threads } = setup();
      await service.recordTurn(turn());
      const threadId = threads.get(PHONE)?.conversationId;
      await service.requestHandoff({ phone: PHONE, reason: 'sale_failed', summary: null });
      expect(client.conversations.size).toBe(1);
      expect(client.conversations.get(threadId as number)?.status).toBe('open');
    });

    it('fora do horário informa a próxima abertura', async () => {
      const { service } = setup({
        now: new Date('2026-11-08T10:00:00-03:00'),
        hours: parseServiceHours('seg-sex 08:00-18:00'),
      });
      const outcome = await service.requestHandoff({
        phone: PHONE,
        reason: 'customer_request',
        summary: null,
      });
      expect(outcome).toEqual({
        status: 'queued',
        open: false,
        nextOpening: { weekday: 1, time: '08:00', inDays: 1 },
      });
    });

    it('preserva quantidade acima do limite na nota do atendente', async () => {
      const { service, client } = setup();
      await service.requestHandoff({
        phone: PHONE,
        reason: 'quantity_limit',
        summary: {
          stepLabel: 'Escolha da quantidade',
          identityConfirmed: true,
          newCustomer: false,
          product: 'Botijão P13',
          quantity: 15,
        },
      });
      const note = allMessages(client).find(message => message.private)?.content;
      expect(note).toContain('Motivo: Quantidade acima do limite do bot');
      expect(note).toContain('Produto: 15× Botijão P13');
    });

    it('falha do Chatwoot devolve unavailable e não salva estado', async () => {
      const { service, client, states, logger } = setup();
      client.failNext();
      const outcome = await service.requestHandoff({
        phone: PHONE,
        reason: 'customer_request',
        summary: null,
      });
      expect(outcome.status).toBe('unavailable');
      expect(states.size).toBe(0);
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ component: 'handoff', error: 'unavailable' }),
        expect.any(String),
      );
      expect(JSON.stringify(logger.warn.mock.calls)).not.toContain(PHONE);
    });

    it('desligado devolve unavailable', async () => {
      const { service, states } = setup({ disabled: true });
      const outcome = await service.requestHandoff({
        phone: PHONE,
        reason: 'customer_request',
        summary: null,
      });
      expect(outcome).toEqual({ status: 'unavailable', open: true, nextOpening: null });
      expect(states.size).toBe(0);
    });
  });

  describe('requestHandoff com CPF nos dados', () => {
    it('oculta CPF no nome e no endereço da nota', async () => {
      const { service, client } = setup();
      await service.requestHandoff({
        phone: PHONE,
        reason: 'customer_request',
        summary: {
          stepLabel: 'Endereço',
          identityConfirmed: true,
          newCustomer: false,
          customerName: 'Maria 123.456.789-09',
          address: 'Rua A 12345678909',
        },
      });
      const content = [...client.conversations.values()][0].messages[0].content;
      expect(content).toContain('[CPF ocultado]');
      expect(content).not.toMatch(CPF_DIGITS);
    });
  });

  describe('mirrorOutgoing', () => {
    it('espelha só quando já existe conversa e não cria conversa', async () => {
      const { service, client, threads } = setup();
      await service.mirrorOutgoing(PHONE, ['lembrete']);
      expect(client.conversations.size).toBe(0);
      const { id } = await client.createConversation({
        contactId: 1,
        sourceId: 's',
        status: 'pending',
      });
      threads.set(PHONE, { conversationId: id });
      await service.mirrorOutgoing(PHONE, ['a', 'b']);
      const messages = client.conversations.get(id)?.messages ?? [];
      expect(messages.map(m => m.content)).toEqual(['a', 'b']);
      expect(messages.every(m => m.type === 'outgoing' && !m.private)).toBe(true);
    });

    it('não faz nada com o desk desativado e não lança em falha', async () => {
      const off = setup({ disabled: true });
      off.threads.set(PHONE, { conversationId: 1 });
      await expect(off.service.mirrorOutgoing(PHONE, ['x'])).resolves.toBeUndefined();
      const { service, client, threads } = setup();
      threads.set(PHONE, { conversationId: 1 });
      client.failNext();
      await expect(service.mirrorOutgoing(PHONE, ['x'])).resolves.toBeUndefined();
    });
  });

  describe('serviceHours', () => {
    it('sem horário é sempre aberto', () => {
      expect(setup().service.serviceHours()).toEqual({
        open: true,
        nextOpening: null,
        windows: [],
      });
    });

    it('com horário calcula aberto e próxima abertura', () => {
      const hours = parseServiceHours('seg-sex 08:00-18:00');
      const { service } = setup({ now: new Date('2026-11-08T10:00:00-03:00'), hours });
      expect(service.serviceHours()).toEqual({
        open: false,
        nextOpening: { weekday: 1, time: '08:00', inDays: 1 },
        windows: hours,
      });
    });
  });

  describe('recordTurn', () => {
    it('cria conversa pending e espelha entrada e respostas', async () => {
      const { service, client, threads, contacts } = setup();
      await service.recordTurn(turn({ botMessages: ['Olá!', 'Qual produto?'] }));
      const [conversation] = [...client.conversations.values()];
      expect(conversation.status).toBe('pending');
      expect(conversation.messages.map(message => [message.content, message.type])).toEqual([
        ['oi', 'incoming'],
        ['Olá!', 'outgoing'],
        ['Qual produto?', 'outgoing'],
      ]);
      expect(threads.get(PHONE)).toEqual({ conversationId: conversation.id });
      expect(contacts.get(PHONE)).toBeDefined();
    });

    it('reaproveita a thread nos turnos seguintes', async () => {
      const { service, client } = setup();
      await service.recordTurn(turn());
      await service.recordTurn(turn({ inbound: { type: 'choice', title: 'P13' } }));
      expect(client.conversations.size).toBe(1);
      const [conversation] = [...client.conversations.values()];
      expect(conversation.messages.map(message => message.content)).toContain('P13');
    });

    it('etapa sensível posta [CPF ocultado]', async () => {
      const { service, client } = setup();
      await service.recordTurn(
        turn({ inbound: { type: 'text', text: '12345678909' }, sensitive: true }),
      );
      expect(allMessages(client)[0].content).toBe('[CPF ocultado]');
    });

    it('oculta CPF no texto livre e em títulos', async () => {
      const { service, client } = setup();
      await service.recordTurn(
        turn({ inbound: { type: 'text', text: 'meu cpf é 123.456.789-09' } }),
      );
      await service.recordTurn(turn({ inbound: { type: 'choice', title: 'CPF 12345678909' } }));
      expect(allMessages(client)[0].content).toBe('meu cpf é [CPF ocultado]');
      for (const message of allMessages(client)) {
        expect(message.content).not.toMatch(CPF_DIGITS);
      }
    });

    it('falha do Chatwoot não lança', async () => {
      const { service, client, logger } = setup();
      client.failNext();
      await expect(service.recordTurn(turn())).resolves.toBeUndefined();
      expect(logger.warn).toHaveBeenCalled();
    });

    it('desligado não faz nada', async () => {
      const { service, threads } = setup({ disabled: true });
      await expect(service.recordTurn(turn())).resolves.toBeUndefined();
      expect(threads.size).toBe(0);
    });

    it('venda concluída pelo bot não resolve nem apaga o handoff na fila', async () => {
      const { service, client, states, threads } = setup();
      await service.requestHandoff({ phone: PHONE, reason: 'customer_request', summary: null });
      await service.recordTurn(turn({ botMessages: ['Pedido criado'], ended: true, saleId: 4521 }));
      const [conversation] = [...client.conversations.values()];
      expect(conversation.messages.some(message => message.content.includes('#4521'))).toBe(false);
      expect(conversation.status).toBe('open');
      expect(states.get(PHONE)?.status).toBe('queued');
      expect(threads.size).toBe(1);
    });

    it('ended sem handoff resolve e esquece a thread', async () => {
      const { service, client, threads } = setup();
      await service.recordTurn(turn({ ended: true }));
      const [conversation] = [...client.conversations.values()];
      expect(conversation.status).toBe('resolved');
      expect(threads.size).toBe(0);
    });

    it('ended com handoff na fila mantém a conversa', async () => {
      const { service, client, states, threads } = setup();
      await service.requestHandoff({ phone: PHONE, reason: 'customer_request', summary: null });
      await service.recordTurn(turn({ ended: true }));
      const [conversation] = [...client.conversations.values()];
      expect(conversation.status).toBe('open');
      expect(states.get(PHONE)?.status).toBe('queued');
      expect(threads.size).toBe(1);
    });

    it('newCycle com thread antiga resolve a antiga e cria outra pending', async () => {
      const { service, client, threads } = setup();
      await service.recordTurn(turn());
      const oldId = threads.get(PHONE)?.conversationId as number;
      await service.recordTurn(turn({ newCycle: true }));
      const newId = threads.get(PHONE)?.conversationId as number;
      expect(newId).not.toBe(oldId);
      expect(client.conversations.get(oldId)?.status).toBe('resolved');
      expect(client.conversations.get(newId)?.status).toBe('pending');
      expect(client.conversations.get(newId)?.messages[0].content).toBe('oi');
    });

    it('newCycle na fila não troca a conversa', async () => {
      const { service, client } = setup();
      await service.requestHandoff({ phone: PHONE, reason: 'customer_request', summary: null });
      await service.recordTurn(turn({ newCycle: true }));
      expect(client.conversations.size).toBe(1);
    });
  });

  describe('markAgentMessage e routeFor', () => {
    it('routeFor propaga a falha ao ler o estado em vez de devolver o cliente ao bot', async () => {
      const { service, repo } = setup();
      repo.getState = async () => {
        throw new Error('ECONNREFUSED');
      };

      await expect(service.routeFor(PHONE)).rejects.toThrow('ECONNREFUSED');
    });

    it('de queued vira active uma vez e passa a rotear para o atendente', async () => {
      const { service, states } = setup();
      await service.requestHandoff({ phone: PHONE, reason: 'customer_request', summary: null });
      const conversationId = states.get(PHONE)?.conversationId as number;
      expect(await service.routeFor(PHONE)).toBe('queued');
      await expect(service.markAgentMessage(PHONE, conversationId)).resolves.toEqual({
        accepted: true,
        becameActive: true,
      });
      await expect(service.markAgentMessage(PHONE, conversationId)).resolves.toEqual({
        accepted: true,
        becameActive: false,
      });
      expect(await service.routeFor(PHONE)).toBe('agent');
      expect(states.get(PHONE)).toEqual({
        status: 'active',
        conversationId,
        reason: 'customer_request',
        since: NOW.toISOString(),
        requestedAt: NOW.toISOString(),
        assumedAt: NOW.toISOString(),
        handoffId: expect.stringMatching(UUID),
        lastAgentAt: NOW.toISOString(),
      });
    });

    it('calcula duração da fila ao assumir', async () => {
      const { service, states, events, advance } = setup();
      await service.requestHandoff({
        phone: PHONE,
        reason: 'customer_request',
        summary: null,
        cycleId: CYCLE_ID,
      });
      const queued = states.get(PHONE) as HandoffState;
      advance(90_000);
      await service.markAgentMessage(PHONE, queued.conversationId);
      const assumedAt = new Date(NOW.getTime() + 90_000).toISOString();
      expect(states.get(PHONE)).toMatchObject({
        status: 'active',
        requestedAt: NOW.toISOString(),
        assumedAt,
        lastAgentAt: assumedAt,
        handoffId: queued.handoffId,
        cycleId: CYCLE_ID,
      });
      expect(events.record).toHaveBeenCalledExactlyOnceWith({
        name: 'handoff_assumed',
        cycleId: CYCLE_ID,
        handoffId: queued.handoffId,
        durationMs: 90_000,
      });
      advance(120_000);
      await service.markAgentMessage(PHONE, queued.conversationId);
      expect(states.get(PHONE)?.assumedAt).toBe(assumedAt);
      expect(states.get(PHONE)?.lastAgentAt).toBe(new Date(NOW.getTime() + 210_000).toISOString());
      expect(events.record).toHaveBeenCalledOnce();
    });

    it('estado antigo só com since usa since como início da fila', async () => {
      const { service, states, events } = setup();
      states.set(PHONE, {
        status: 'queued',
        conversationId: 7,
        reason: 'customer_request',
        since: minutesAgo(5),
      });
      await service.markAgentMessage(PHONE, 7);
      expect(events.record).toHaveBeenCalledExactlyOnceWith({
        name: 'handoff_assumed',
        cycleId: undefined,
        handoffId: expect.stringMatching(UUID),
        durationMs: 300_000,
      });
    });

    it('sem estado ignora a mensagem do agente e não grava nada', async () => {
      const { service, states, threads, events } = setup();
      await expect(service.markAgentMessage(PHONE, 42)).resolves.toEqual({
        accepted: false,
        becameActive: false,
      });
      expect(states.size).toBe(0);
      expect(threads.size).toBe(0);
      expect(events.record).not.toHaveBeenCalled();
      expect(await service.routeFor(PHONE)).toBe('bot');
    });

    it('com o desk desativado não grava nada', async () => {
      const { service, states, threads } = setup({ disabled: true });
      await expect(service.markAgentMessage(PHONE, 42)).resolves.toEqual({
        accepted: false,
        becameActive: false,
      });
      expect(states.size).toBe(0);
      expect(threads.size).toBe(0);
    });

    it('ignora mensagem de agente em conversa diferente da do handoff', async () => {
      const { service, states, threads, events } = setup();
      await service.requestHandoff({ phone: PHONE, reason: 'customer_request', summary: null });
      const queued = states.get(PHONE) as HandoffState;
      const other = queued.conversationId + 100;

      await expect(service.markAgentMessage(PHONE, other)).resolves.toEqual({
        accepted: false,
        becameActive: false,
      });
      expect(states.get(PHONE)).toEqual(queued);
      expect(threads.get(PHONE)).toEqual({ conversationId: queued.conversationId });
      expect(events.record).not.toHaveBeenCalled();

      await service.markAgentMessage(PHONE, queued.conversationId);
      const active = states.get(PHONE) as HandoffState;
      await expect(service.markAgentMessage(PHONE, other)).resolves.toEqual({
        accepted: false,
        becameActive: false,
      });
      expect(states.get(PHONE)).toEqual(active);
      expect(threads.get(PHONE)).toEqual({ conversationId: queued.conversationId });

      await expect(service.endFromDesk(PHONE, queued.conversationId)).resolves.toBe(true);
      expect(states.has(PHONE)).toBe(false);
      expect(threads.has(PHONE)).toBe(false);
      expect(await service.routeFor(PHONE)).toBe('bot');
    });

    it('mantém o since de um active anterior', async () => {
      const { service, states } = setup();
      states.set(PHONE, {
        status: 'active',
        conversationId: 7,
        reason: 'agent',
        since: minutesAgo(60),
        lastAgentAt: minutesAgo(30),
      });
      await service.markAgentMessage(PHONE, 7);
      expect(states.get(PHONE)?.since).toBe(minutesAgo(60));
      expect(states.get(PHONE)?.lastAgentAt).toBe(NOW.toISOString());
    });
  });

  describe('expiração', () => {
    async function expiredSetup(state: Omit<HandoffState, 'conversationId'>) {
      const context = setup();
      const id = await context.client
        .createConversation({ contactId: 1, sourceId: 's', status: 'open' })
        .then(result => result.id);
      context.states.set(PHONE, { ...state, conversationId: id });
      context.threads.set(PHONE, { conversationId: id });
      return { ...context, id };
    }

    it('active há 24 h + 1 min volta ao bot, com nota e conversa resolvida', async () => {
      const { service, client, states, threads, id } = await expiredSetup({
        status: 'active',
        reason: 'agent',
        since: minutesAgo(48 * 60),
        lastAgentAt: minutesAgo(24 * 60 + 1),
      });
      expect(await service.routeFor(PHONE)).toBe('bot');
      const conversation = client.conversations.get(id);
      expect(conversation?.messages.at(-1)).toMatchObject({ content: EXPIRED_NOTE, private: true });
      expect(conversation?.status).toBe('resolved');
      expect(states.size).toBe(0);
      expect(threads.size).toBe(0);
    });

    it('active com 23 h continua com o atendente', async () => {
      const { service } = await expiredSetup({
        status: 'active',
        reason: 'agent',
        since: minutesAgo(48 * 60),
        lastAgentAt: minutesAgo(23 * 60),
      });
      expect(await service.routeFor(PHONE)).toBe('agent');
    });

    it('queued há 72 h + 1 min expira igual', async () => {
      const { service, client, states, id } = await expiredSetup({
        status: 'queued',
        reason: 'customer_request',
        since: minutesAgo(72 * 60 + 1),
      });
      const outcome = await service.requestHandoff({
        phone: PHONE,
        reason: 'customer_request',
        summary: null,
      });
      expect(client.conversations.get(id)?.messages[0].content).toBe(EXPIRED_NOTE);
      expect(client.conversations.get(id)?.status).toBe('resolved');
      expect(outcome.status).toBe('queued');
      expect(states.get(PHONE)?.conversationId).not.toBe(id);
    });

    it('falha ao resolver no Chatwoot ainda apaga o estado', async () => {
      const { service, client, states } = await expiredSetup({
        status: 'queued',
        reason: 'customer_request',
        since: minutesAgo(72 * 60 + 1),
      });
      client.failNext();
      expect(await service.routeFor(PHONE)).toBe('bot');
      expect(states.size).toBe(0);
    });

    it('registra a expiração e limpa o estado mesmo com o Chatwoot indisponível', async () => {
      const { service, client, states, threads, events } = await expiredSetup({
        status: 'queued',
        reason: 'customer_request',
        since: minutesAgo(72 * 60 + 1),
        requestedAt: minutesAgo(72 * 60 + 1),
        handoffId: CYCLE_ID,
        cycleId: CYCLE_ID,
      });
      let stateAtEmit: HandoffState | undefined;
      events.record.mockImplementation(() => {
        stateAtEmit = states.get(PHONE);
      });
      client.failNext();
      expect(await service.routeFor(PHONE)).toBe('bot');
      expect(events.record).toHaveBeenCalledTimes(2);
      expect(events.record).toHaveBeenNthCalledWith(1, {
        name: 'handoff_expired',
        cycleId: CYCLE_ID,
        handoffId: CYCLE_ID,
        durationMs: (72 * 60 + 1) * 60_000,
      });
      expect(events.record).toHaveBeenNthCalledWith(2, {
        name: 'conversation_resolved',
        cycleId: CYCLE_ID,
        outcome: 'handoff_expired',
      });
      expect(stateAtEmit).toBeDefined();
      expect(states.size).toBe(0);
      expect(threads.size).toBe(0);
    });

    it('mensagem do atendente em active vencido não expira o próprio handoff', async () => {
      const { service, client, states, threads, id } = await expiredSetup({
        status: 'active',
        reason: 'agent',
        since: minutesAgo(48 * 60),
        lastAgentAt: minutesAgo(24 * 60 + 1),
      });
      await expect(service.markAgentMessage(PHONE, id)).resolves.toEqual({
        accepted: true,
        becameActive: false,
      });
      const conversation = client.conversations.get(id);
      expect(conversation?.messages.some(message => message.content === EXPIRED_NOTE)).toBe(false);
      expect(conversation?.status).toBe('open');
      expect(states.get(PHONE)).toEqual({
        status: 'active',
        conversationId: id,
        reason: 'agent',
        since: minutesAgo(48 * 60),
        lastAgentAt: NOW.toISOString(),
      });
      expect(threads.get(PHONE)).toEqual({ conversationId: id });
    });

    it('mensagem do atendente em queued vencido vira active sem nota de expiração', async () => {
      const { service, client, states, id } = await expiredSetup({
        status: 'queued',
        reason: 'customer_request',
        since: minutesAgo(72 * 60 + 1),
      });
      await expect(service.markAgentMessage(PHONE, id)).resolves.toEqual({
        accepted: true,
        becameActive: true,
      });
      const conversation = client.conversations.get(id);
      expect(conversation?.messages.some(message => message.content === EXPIRED_NOTE)).toBe(false);
      expect(conversation?.status).toBe('open');
      expect(states.get(PHONE)).toMatchObject({
        status: 'active',
        conversationId: id,
        reason: 'customer_request',
        lastAgentAt: NOW.toISOString(),
      });
    });
  });

  describe('registerQueueReply', () => {
    it('conta as respostas dadas na fila e zera junto com o handoff', async () => {
      const { service, states } = setup();
      await service.requestHandoff({
        phone: PHONE,
        reason: 'customer_request',
        summary: null,
        cycleId: CYCLE_ID,
      });
      await expect(service.registerQueueReply(PHONE)).resolves.toBe(1);
      await expect(service.registerQueueReply(PHONE)).resolves.toBe(2);
      expect((states.get(PHONE) as HandoffState).queueReplies).toBe(2);
    });

    it('sem handoff na fila devolve 1 e não cria estado', async () => {
      const { service, states } = setup();
      await expect(service.registerQueueReply(PHONE)).resolves.toBe(1);
      expect(states.has(PHONE)).toBe(false);
    });
  });

  describe('endFromDesk', () => {
    it('calcula duração do atendimento ao resolver', async () => {
      const { service, states, events, advance } = setup();
      await service.requestHandoff({
        phone: PHONE,
        reason: 'customer_request',
        summary: null,
        cycleId: CYCLE_ID,
      });
      const queued = states.get(PHONE) as HandoffState;
      advance(60_000);
      await service.markAgentMessage(PHONE, queued.conversationId);
      advance(600_000);
      let stateAtEmit: HandoffState | undefined;
      events.record.mockImplementation(() => {
        stateAtEmit = states.get(PHONE);
      });

      await expect(service.endFromDesk(PHONE, queued.conversationId + 1)).resolves.toBe(false);
      expect(events.record).toHaveBeenCalledOnce();
      expect(states.has(PHONE)).toBe(true);

      await service.endFromDesk(PHONE, queued.conversationId);
      expect(events.record).toHaveBeenCalledWith({
        name: 'handoff_resolved',
        cycleId: CYCLE_ID,
        handoffId: queued.handoffId,
        durationMs: 600_000,
      });
      expect(events.record).toHaveBeenLastCalledWith({
        name: 'conversation_resolved',
        cycleId: CYCLE_ID,
        outcome: 'human_resolved',
      });
      expect(stateAtEmit?.conversationId).toBe(queued.conversationId);
      expect(states.has(PHONE)).toBe(false);
    });

    it('resolver conversa ainda na fila limpa o estado sem evento de atendimento', async () => {
      const { service, states, events } = setup();
      await service.requestHandoff({ phone: PHONE, reason: 'customer_request', summary: null });
      await service.endFromDesk(PHONE, (states.get(PHONE) as HandoffState).conversationId);
      expect(states.has(PHONE)).toBe(false);
      expect(events.record).not.toHaveBeenCalled();
    });

    it('id antigo não apaga o estado atual; id certo apaga', async () => {
      const { service, states, threads } = setup();
      states.set(PHONE, {
        status: 'active',
        conversationId: 20,
        reason: 'agent',
        since: NOW.toISOString(),
        lastAgentAt: NOW.toISOString(),
      });
      threads.set(PHONE, { conversationId: 20 });
      await service.endFromDesk(PHONE, 19);
      expect(states.size).toBe(1);
      expect(threads.size).toBe(1);
      await service.endFromDesk(PHONE, 20);
      expect(states.size).toBe(0);
      expect(threads.size).toBe(0);
    });
  });

  describe('queueStats', () => {
    it('conta só quem está na fila e informa a idade do mais antigo', async () => {
      const { service, states } = setup();
      const base = { conversationId: 1, since: minutesAgo(0) };
      states.set('a', { ...base, status: 'queued', requestedAt: minutesAgo(10) } as HandoffState);
      states.set('b', { ...base, status: 'queued', requestedAt: minutesAgo(30) } as HandoffState);
      states.set('c', { ...base, status: 'active', requestedAt: minutesAgo(90) } as HandoffState);
      states.set('d', {
        conversationId: 2,
        since: minutesAgo(73 * 60),
        status: 'queued',
        requestedAt: minutesAgo(73 * 60),
      } as HandoffState);
      await expect(service.queueStats()).resolves.toEqual({ size: 2, oldestAgeMs: 30 * 60_000 });
    });

    it('fila vazia devolve zero e idade nula', async () => {
      const { service } = setup();
      await expect(service.queueStats()).resolves.toEqual({ size: 0, oldestAgeMs: null });
    });
  });

  describe('conversation_resolved', () => {
    it('resolver a conversa ativa emite o desfecho human_resolved uma vez', async () => {
      const { service, states, events } = setup();
      await service.requestHandoff({
        phone: PHONE,
        reason: 'customer_request',
        summary: null,
        cycleId: CYCLE_ID,
      });
      const { conversationId } = states.get(PHONE) as HandoffState;
      await service.endFromDesk(PHONE, conversationId);
      const resolved = events.record.mock.calls.filter(([e]) => e.name === 'conversation_resolved');
      expect(resolved).toEqual([
        [{ name: 'conversation_resolved', cycleId: CYCLE_ID, outcome: 'human_resolved' }],
      ]);
    });

    it('sem cycleId no estado não emite conversation_resolved', async () => {
      const { service, states, events } = setup();
      await service.requestHandoff({ phone: PHONE, reason: 'customer_request', summary: null });
      await service.endFromDesk(PHONE, (states.get(PHONE) as HandoffState).conversationId);
      expect(events.record).not.toHaveBeenCalledWith(
        expect.objectContaining({ name: 'conversation_resolved' }),
      );
    });
  });

  describe('privacidade dos eventos', () => {
    it('não envia evento com telefone, CPF ou conteúdo da mensagem', async () => {
      const { service, states, events, advance } = setup();
      await service.requestHandoff({
        phone: PHONE,
        reason: 'identity_failure',
        summary: {
          stepLabel: 'CPF',
          identityConfirmed: false,
          newCustomer: false,
          customerName: 'Maria Silva 123.456.789-09',
          address: 'Rua das Flores, 10',
        },
        cycleId: CYCLE_ID,
      });
      await service.recordTurn(
        turn({
          inbound: { type: 'text', text: 'meu cpf é 12345678909' },
          botMessages: ['segredo'],
        }),
      );
      const { conversationId } = states.get(PHONE) as HandoffState;
      advance(1000);
      await service.markAgentMessage(PHONE, conversationId);
      advance(1000);
      await service.endFromDesk(PHONE, conversationId);

      expect(events.record).toHaveBeenCalledTimes(3);
      const allowed = [
        ['cycleId', 'durationMs', 'handoffId', 'name'],
        ['cycleId', 'name', 'outcome'],
      ];
      for (const [event] of events.record.mock.calls) {
        expect(allowed).toContainEqual(Object.keys(event).sort());
      }
      const sent = JSON.stringify(events.record.mock.calls);
      expect(sent).not.toContain(PHONE);
      expect(sent).not.toMatch(CPF_DIGITS);
      expect(sent).not.toContain('meu cpf');
      expect(sent).not.toContain('segredo');
      expect(sent).not.toContain('Rua das Flores');
      expect(sent).not.toContain('conversationId');
    });
  });

  describe('forwardToAgent', () => {
    async function activeSetup() {
      const context = setup();
      const { id } = await context.client.createConversation({
        contactId: 1,
        sourceId: 's',
        status: 'open',
      });
      context.states.set(PHONE, {
        status: 'queued',
        conversationId: id,
        reason: 'customer_request',
        since: NOW.toISOString(),
      });
      await context.service.markAgentMessage(PHONE, id);
      return { ...context, id };
    }

    it('mensagem não suportada vira o tipo em texto', async () => {
      const { service, client, id } = await activeSetup();
      await service.forwardToAgent(PHONE, { type: 'unsupported', originalType: 'audio' });
      await service.forwardToAgent(PHONE, { type: 'unsupported', originalType: 'contacts' });
      await service.forwardToAgent(PHONE, { type: 'unsupported' });
      expect(client.conversations.get(id)?.messages.map(m => [m.content, m.type])).toEqual([
        ['[cliente enviou áudio]', 'incoming'],
        ['[cliente enviou mensagem não suportada]', 'incoming'],
        ['[cliente enviou mensagem não suportada]', 'incoming'],
      ]);
    });

    it('texto com CPF é ocultado e falha não lança', async () => {
      const { service, client, id } = await activeSetup();
      await service.forwardToAgent(PHONE, { type: 'text', text: 'cpf 12345678909' });
      expect(client.conversations.get(id)?.messages[0].content).toBe('cpf [CPF ocultado]');
      client.failNext();
      await expect(
        service.forwardToAgent(PHONE, { type: 'text', text: 'oi' }),
      ).resolves.toBeUndefined();
    });
  });

  describe('flagEmergency', () => {
    it('deixa a nota interna de emergência na conversa do atendimento', async () => {
      const { service, client, states } = setup();
      const { id } = await client.createConversation({
        contactId: 1,
        sourceId: 's',
        status: 'open',
      });
      states.set(PHONE, {
        status: 'active',
        conversationId: id,
        reason: 'agent',
        since: minutesAgo(10),
        lastAgentAt: minutesAgo(5),
      });
      await service.flagEmergency(PHONE);
      const messages = client.conversations.get(id)?.messages ?? [];
      expect(messages).toHaveLength(1);
      expect(messages[0]).toMatchObject({
        content: 'Emergência: cliente relatou possível vazamento de gás',
        private: true,
      });
    });

    it('flagEmergency aplica prioridade urgente e tolera falha da API', async () => {
      const { service, client, states, logger } = setup();
      const { id } = await client.createConversation({
        contactId: 1,
        sourceId: 's',
        status: 'open',
      });
      states.set(PHONE, {
        status: 'active',
        conversationId: id,
        reason: 'customer_request',
        since: minutesAgo(10),
        lastAgentAt: minutesAgo(5),
      });
      await service.flagEmergency(PHONE);
      expect(client.conversations.get(id)?.priority).toBe('urgent');

      const failing = setup();
      const created = await failing.client.createConversation({
        contactId: 1,
        sourceId: 's',
        status: 'open',
      });
      failing.states.set(PHONE, {
        status: 'active',
        conversationId: created.id,
        reason: 'customer_request',
        since: minutesAgo(10),
        lastAgentAt: minutesAgo(5),
      });
      vi.spyOn(failing.client, 'setPriority').mockRejectedValueOnce(
        new ChatwootError('rejected', 'Prioridade recusada', 422),
      );
      await expect(failing.service.flagEmergency(PHONE)).resolves.toBeUndefined();
      expect(failing.client.conversations.get(created.id)?.messages).toHaveLength(1);
      expect(failing.logger.warn).toHaveBeenCalledOnce();
      expect(JSON.stringify(failing.logger.warn.mock.calls)).not.toContain(PHONE);
      expect(logger.warn).not.toHaveBeenCalled();
    });

    it('sem handoff ou com o desk desativado não faz nada', async () => {
      const { service, client } = setup();
      const spy = vi.spyOn(client, 'createMessage');
      await service.flagEmergency(PHONE);
      expect(spy).not.toHaveBeenCalled();
      const off = setup({ disabled: true });
      off.states.set(PHONE, {
        status: 'active',
        conversationId: 1,
        reason: 'agent',
        since: minutesAgo(5),
      });
      await expect(off.service.flagEmergency(PHONE)).resolves.toBeUndefined();
    });

    it('falha do Chatwoot avisa sem o telefone e não lança', async () => {
      const { service, client, states, logger } = setup();
      const { id } = await client.createConversation({
        contactId: 1,
        sourceId: 's',
        status: 'open',
      });
      states.set(PHONE, {
        status: 'active',
        conversationId: id,
        reason: 'agent',
        since: minutesAgo(5),
        lastAgentAt: minutesAgo(1),
      });
      client.failNext();
      await expect(service.flagEmergency(PHONE)).resolves.toBeUndefined();
      expect(logger.warn).toHaveBeenCalledOnce();
      expect(JSON.stringify(logger.warn.mock.calls)).not.toContain(PHONE);
    });
  });

  describe('noteWindowClosed e claimDeskMessage', () => {
    it('posta a nota da janela e não lança em falha', async () => {
      const { service, client } = setup();
      const { id } = await client.createConversation({
        contactId: 1,
        sourceId: 's',
        status: 'open',
      });
      await service.noteWindowClosed(id);
      expect(client.conversations.get(id)?.messages[0].private).toBe(true);
      client.failNext();
      await expect(service.noteWindowClosed(id)).resolves.toBeUndefined();
    });

    it('noteWindowClosedFor posta a nota na conversa do handoff ativo ou na fila', async () => {
      const { service, client, states } = setup();
      const { id } = await client.createConversation({
        contactId: 1,
        sourceId: 's',
        status: 'open',
      });
      states.set(PHONE, {
        status: 'queued',
        conversationId: id,
        reason: 'customer_request',
        since: minutesAgo(5),
      });
      await service.noteWindowClosedFor(PHONE);
      expect(client.conversations.get(id)?.messages).toHaveLength(1);
      expect(client.conversations.get(id)?.messages[0].private).toBe(true);
      states.set(PHONE, { ...(states.get(PHONE) as HandoffState), status: 'active' });
      await service.noteWindowClosedFor(PHONE);
      expect(client.conversations.get(id)?.messages).toHaveLength(2);
    });

    it('noteWindowClosedFor não faz nada sem handoff nem com o desk desativado', async () => {
      const { service, client } = setup();
      const spy = vi.spyOn(client, 'createMessage');
      await service.noteWindowClosedFor(PHONE);
      expect(spy).not.toHaveBeenCalled();
      const off = setup({ disabled: true });
      off.states.set(PHONE, {
        status: 'active',
        conversationId: 1,
        reason: 'agent',
        since: minutesAgo(5),
      });
      await expect(off.service.noteWindowClosedFor(PHONE)).resolves.toBeUndefined();
    });

    it('noteWindowClosedFor não lança quando o Chatwoot falha', async () => {
      const { service, client, states } = setup();
      states.set(PHONE, {
        status: 'active',
        conversationId: 1,
        reason: 'agent',
        since: minutesAgo(5),
      });
      client.failNext();
      await expect(service.noteWindowClosedFor(PHONE)).resolves.toBeUndefined();
    });

    it('notePendingSale posta nota privada com o número da venda e confirma', async () => {
      const { service, client, states } = setup();
      const { id } = await client.createConversation({
        contactId: 1,
        sourceId: 's',
        status: 'open',
      });
      states.set(PHONE, {
        status: 'active',
        conversationId: id,
        reason: 'customer_request',
        since: minutesAgo(5),
      });

      expect(await service.notePendingSale(PHONE, 61)).toBe(true);

      const [note] = client.conversations.get(id)?.messages ?? [];
      expect(note?.private).toBe(true);
      expect(note?.content).toContain('61');
    });

    it('notePendingSale devolve false sem handoff, com o desk desativado ou com falha', async () => {
      const { service, client, states } = setup();
      expect(await service.notePendingSale(PHONE, 62)).toBe(false);
      states.set(PHONE, {
        status: 'queued',
        conversationId: 1,
        reason: 'customer_request',
        since: minutesAgo(5),
      });
      client.failNext();
      expect(await service.notePendingSale(PHONE, 62)).toBe(false);
      const off = setup({ disabled: true });
      expect(await off.service.notePendingSale(PHONE, 62)).toBe(false);
    });

    it('claimDeskMessage delega ao repositório', async () => {
      const { service } = setup();
      expect(await service.claimDeskMessage(1)).toBe(true);
      expect(await service.claimDeskMessage(1)).toBe(false);
    });
  });

  describe('conversa apagada no Chatwoot', () => {
    it('recordTurn abre outra conversa e espelha nela', async () => {
      const { service, client, threads, logger } = setup();
      await service.recordTurn(turn());
      const old = threads.get(PHONE)?.conversationId as number;
      client.conversations.delete(old);

      await service.recordTurn(turn({ inbound: { type: 'text', text: 'de novo' } }));

      const current = threads.get(PHONE)?.conversationId;
      expect(current).toBeDefined();
      expect(current).not.toBe(old);
      expect(client.conversations.get(current as number)?.messages.map(m => m.content)).toEqual([
        'de novo',
        'Olá!',
      ]);
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ error: 'not_found' }),
        'Conversa não existe mais no Chatwoot; abrindo outra',
      );
    });

    it('recordTurn descarta a fila que apontava para a conversa apagada', async () => {
      const { service, client, states, threads } = setup();
      await service.requestHandoff({ phone: PHONE, reason: 'customer_request', summary: null });
      const old = states.get(PHONE)?.conversationId as number;
      client.conversations.delete(old);

      await service.recordTurn(turn());

      expect(states.get(PHONE)).toBeUndefined();
      expect(threads.get(PHONE)?.conversationId).not.toBe(old);
      expect(client.conversations.size).toBe(1);
    });

    it('requestHandoff entra na fila numa conversa nova', async () => {
      const { service, client, states, threads } = setup();
      await service.recordTurn(turn());
      const old = threads.get(PHONE)?.conversationId as number;
      client.conversations.delete(old);

      const outcome = await service.requestHandoff({
        phone: PHONE,
        reason: 'customer_request',
        summary: null,
      });

      expect(outcome.status).toBe('queued');
      const current = states.get(PHONE)?.conversationId as number;
      expect(current).not.toBe(old);
      expect(client.conversations.get(current)?.status).toBe('open');
    });

    it('forwardToAgent devolve o cliente ao bot quando a conversa sumiu', async () => {
      const { service, client, states, threads } = setup();
      const { id } = await client.createConversation({
        contactId: 1,
        sourceId: 's',
        status: 'open',
      });
      states.set(PHONE, {
        status: 'queued',
        conversationId: id,
        reason: 'customer_request',
        since: NOW.toISOString(),
      });
      await service.markAgentMessage(PHONE, id);
      expect(states.get(PHONE)?.status).toBe('active');
      client.conversations.delete(id);

      await expect(
        service.forwardToAgent(PHONE, { type: 'text', text: 'oi' }),
      ).resolves.toBeUndefined();

      expect(states.get(PHONE)).toBeUndefined();
      expect(threads.get(PHONE)).toBeUndefined();
      await expect(service.routeFor(PHONE)).resolves.toBe('bot');
    });

    it('falha ao limpar o estado da conversa apagada é logada sem mudar o retorno', async () => {
      const { service, client, states, repo, logger } = setup();
      const { id } = await client.createConversation({
        contactId: 1,
        sourceId: 's',
        status: 'open',
      });
      states.set(PHONE, {
        status: 'queued',
        conversationId: id,
        reason: 'customer_request',
        since: NOW.toISOString(),
      });
      client.conversations.delete(id);
      vi.spyOn(repo, 'clearState').mockRejectedValueOnce(new TypeError('redis fora'));

      await expect(service.notePendingSale(PHONE, 7)).resolves.toBe(false);

      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ component: 'handoff', error: 'TypeError' }),
        'Falha ao limpar o estado do Chatwoot de uma conversa removida',
      );
    });

    it('outras falhas não descartam a conversa', async () => {
      const { service, client, threads } = setup();
      await service.recordTurn(turn());
      const id = threads.get(PHONE)?.conversationId;
      client.failNext();

      await service.recordTurn(turn());

      expect(threads.get(PHONE)?.conversationId).toBe(id);
      expect(client.conversations.size).toBe(1);
    });
  });
});

describe('HandoffService fila: sair e voltar ao bot', () => {
  async function queuedSetup(
    reason: HandoffState['reason'] = 'customer_request',
    status: HandoffState['status'] = 'queued',
  ) {
    const context = setup();
    const id = await context.client
      .createConversation({ contactId: 1, sourceId: 's', status: 'open' })
      .then(result => result.id);
    context.states.set(PHONE, {
      status,
      conversationId: id,
      reason,
      since: minutesAgo(30),
      requestedAt: minutesAgo(30),
      handoffId: CYCLE_ID,
      cycleId: CYCLE_ID,
    });
    context.threads.set(PHONE, { conversationId: id });
    return { ...context, id };
  }

  it('sai da fila: nota privada, conversa resolvida, estado e thread limpos, evento próprio', async () => {
    const { service, client, states, threads, events, id } = await queuedSetup();

    expect(await service.leaveQueue(PHONE)).toBe('left');

    const conversation = client.conversations.get(id);
    expect(conversation?.messages.at(-1)).toMatchObject({ content: LEFT_NOTE, private: true });
    expect(conversation?.status).toBe('resolved');
    expect(states.size).toBe(0);
    expect(threads.size).toBe(0);
    expect(events.record).toHaveBeenCalledExactlyOnceWith({
      name: 'handoff_left',
      cycleId: CYCLE_ID,
      handoffId: CYCLE_ID,
      durationMs: 30 * 60_000,
    });
  });

  it('com o Chatwoot fora, o cliente sai mesmo assim e a falha vai para o log', async () => {
    const { service, client, states, threads, logger } = await queuedSetup();
    client.failNext();

    expect(await service.leaveQueue(PHONE)).toBe('left');

    expect(states.size).toBe(0);
    expect(threads.size).toBe(0);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ component: 'handoff' }),
      'Falha ao resolver o ticket de quem saiu da fila',
    );
  });

  it('atendente já assumiu: não sai e não mexe no ticket', async () => {
    const { service, client, states, events, id } = await queuedSetup('agent', 'active');

    expect(await service.leaveQueue(PHONE)).toBe('not_queued');

    expect(states.get(PHONE)?.status).toBe('active');
    expect(client.conversations.get(id)?.status).toBe('open');
    expect(events.record).not.toHaveBeenCalled();
  });

  it('sem estado não faz nada', async () => {
    const { service, events } = setup();
    expect(await service.leaveQueue(PHONE)).toBe('not_queued');
    expect(events.record).not.toHaveBeenCalled();
  });

  it.each([
    'emergency',
    'sale_uncertain',
    'sale_cancellation',
    'sale_rejected',
    'identity_failure',
  ] as const)('motivo %s segue na fila para um atendente ver', async reason => {
    const { service, client, states, events, id } = await queuedSetup(reason);

    expect(await service.leaveQueue(PHONE)).toBe('kept');
    expect(await service.canLeaveQueue(PHONE)).toBe(false);

    expect(states.get(PHONE)?.status).toBe('queued');
    expect(client.conversations.get(id)?.status).toBe('open');
    expect(events.record).not.toHaveBeenCalled();
  });

  it.each(['customer_request', 'quantity_limit', 'sale_failed'] as const)(
    'motivo %s pode sair',
    async reason => {
      const { service } = await queuedSetup(reason);
      expect(await service.canLeaveQueue(PHONE)).toBe(true);
    },
  );

  it('emergência avisada na fila passa a proteger o ticket contra a saída', async () => {
    const { service, states } = await queuedSetup('customer_request');

    await service.flagEmergency(PHONE);

    expect(states.get(PHONE)).toMatchObject({ reason: 'customer_request', emergency: true });
    expect(await service.leaveQueue(PHONE)).toBe('kept');
  });

  it('pedido de emergência com cliente já na fila também protege o ticket', async () => {
    const { service, states } = await queuedSetup('customer_request');

    await service.requestHandoff({ phone: PHONE, reason: 'emergency', summary: null });

    expect(states.get(PHONE)).toMatchObject({ reason: 'customer_request', emergency: true });
    expect(await service.canLeaveQueue(PHONE)).toBe(false);
  });

  it('falha ao limpar o estado não conta saída da fila', async () => {
    const { service, repo, events } = await queuedSetup();
    vi.spyOn(repo, 'clearState').mockRejectedValueOnce(new Error('redis fora'));

    await expect(service.leaveQueue(PHONE)).rejects.toThrow('redis fora');

    expect(events.record).not.toHaveBeenCalled();
  });

  it('handoff expirado não conta como fila', async () => {
    const { service, states } = setup();
    const id = 1;
    states.set(PHONE, {
      status: 'queued',
      conversationId: id,
      reason: 'customer_request',
      since: minutesAgo(72 * 60 + 1),
    });
    expect(await service.leaveQueue(PHONE)).toBe('not_queued');
  });
});
