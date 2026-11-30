import { ChatwootError } from 'src/core/errors/chatwoot/chatwoot.errors';
import { describe, expect, it, vi } from 'vitest';
import {
  allMessages,
  CPF_DIGITS,
  NOW,
  PHONE,
  setup,
  turn,
} from '../../../../support/modules/handoff/testing/handoff-fixtures';

describe('DeskMirrorService', () => {
  it('etapa sensível posta [CPF ocultado]', async () => {
    const { mirror, client } = setup();
    await mirror.recordTurn(
      turn({ inbound: { type: 'text', text: '12345678909' }, sensitive: true }),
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
    const { mirror, threads, warnings } = setup();
    threads.set(PHONE, { conversationId: 99 });
    const run = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new ChatwootError('not_found', 'sumiu'))
      .mockResolvedValueOnce('ok');
    await expect(mirror.retryIfGone(PHONE, run)).resolves.toBe('ok');
    expect(run).toHaveBeenCalledTimes(2);
    expect(threads.has(PHONE)).toBe(false);
    expect(JSON.stringify(warnings)).not.toContain(PHONE);
  });

  it('retryIfGone repassa erros que não são conversa apagada', async () => {
    const { mirror } = setup();
    const run = vi.fn().mockRejectedValue(new ChatwootError('unavailable', 'fora'));
    await expect(mirror.retryIfGone(PHONE, run)).rejects.toThrow('fora');
    expect(run).toHaveBeenCalledOnce();
  });

  describe('mirrorOutgoing', () => {
    it('espelha só quando já existe conversa e não cria conversa', async () => {
      const { mirror, client, threads } = setup();
      await mirror.mirrorOutgoing(PHONE, ['lembrete']);
      expect(client.conversations.size).toBe(0);
      const { id } = await client.createConversation({
        contactId: 1,
        sourceId: 's',
        status: 'pending',
      });
      threads.set(PHONE, { conversationId: id });
      await mirror.mirrorOutgoing(PHONE, ['a', 'b']);
      const messages = client.conversations.get(id)?.messages ?? [];
      expect(messages.map(m => m.content)).toEqual(['a', 'b']);
      expect(messages.every(m => m.type === 'outgoing' && !m.private)).toBe(true);
    });

    it('não faz nada com o desk desativado e não lança em falha', async () => {
      const off = setup({ disabled: true });
      off.threads.set(PHONE, { conversationId: 1 });
      await expect(off.mirror.mirrorOutgoing(PHONE, ['x'])).resolves.toBeUndefined();
      const { mirror, client, threads } = setup();
      threads.set(PHONE, { conversationId: 1 });
      client.failNext();
      await expect(mirror.mirrorOutgoing(PHONE, ['x'])).resolves.toBeUndefined();
    });
  });

  describe('recordTurn', () => {
    it('cria conversa pending e espelha entrada e respostas', async () => {
      const { mirror, client, threads, contacts } = setup();
      await mirror.recordTurn(turn({ botMessages: ['Olá!', 'Qual produto?'] }));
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
      const { mirror, client } = setup();
      await mirror.recordTurn(turn());
      await mirror.recordTurn(turn({ inbound: { type: 'choice', title: 'P13' } }));
      expect(client.conversations.size).toBe(1);
      const [conversation] = [...client.conversations.values()];
      expect(conversation.messages.map(message => message.content)).toContain('P13');
    });

    it('etapa sensível posta [CPF ocultado]', async () => {
      const { mirror, client } = setup();
      await mirror.recordTurn(
        turn({ inbound: { type: 'text', text: '12345678909' }, sensitive: true }),
      );
      expect(allMessages(client)[0].content).toBe('[CPF ocultado]');
    });

    it('oculta CPF no texto livre e em títulos', async () => {
      const { mirror, client } = setup();
      await mirror.recordTurn(
        turn({ inbound: { type: 'text', text: 'meu cpf é 123.456.789-09' } }),
      );
      await mirror.recordTurn(turn({ inbound: { type: 'choice', title: 'CPF 12345678909' } }));
      expect(allMessages(client)[0].content).toBe('meu cpf é [CPF ocultado]');
      for (const message of allMessages(client)) {
        expect(message.content).not.toMatch(CPF_DIGITS);
      }
    });

    it('falha do Chatwoot não lança', async () => {
      const { mirror, client, warnings } = setup();
      client.failNext();
      await expect(mirror.recordTurn(turn())).resolves.toBeUndefined();
      expect(warnings).not.toEqual([]);
    });

    it('desligado não faz nada', async () => {
      const { mirror, threads } = setup({ disabled: true });
      await expect(mirror.recordTurn(turn())).resolves.toBeUndefined();
      expect(threads.size).toBe(0);
    });

    it('venda concluída pelo bot não resolve nem apaga o handoff na fila', async () => {
      const { mirror, service, client, states, threads } = setup();
      await service.requestHandoff({ phone: PHONE, reason: 'customer_request', summary: null });
      await mirror.recordTurn(turn({ botMessages: ['Pedido criado'], ended: true, saleId: 4521 }));
      const [conversation] = [...client.conversations.values()];
      expect(conversation.messages.some(message => message.content.includes('#4521'))).toBe(false);
      expect(conversation.status).toBe('open');
      expect(states.get(PHONE)?.status).toBe('queued');
      expect(threads.size).toBe(1);
    });

    it('ended sem handoff resolve e esquece a thread', async () => {
      const { mirror, client, threads } = setup();
      await mirror.recordTurn(turn({ ended: true }));
      const [conversation] = [...client.conversations.values()];
      expect(conversation.status).toBe('resolved');
      expect(threads.size).toBe(0);
    });

    it('ended com handoff na fila mantém a conversa', async () => {
      const { mirror, service, client, states, threads } = setup();
      await service.requestHandoff({ phone: PHONE, reason: 'customer_request', summary: null });
      await mirror.recordTurn(turn({ ended: true }));
      const [conversation] = [...client.conversations.values()];
      expect(conversation.status).toBe('open');
      expect(states.get(PHONE)?.status).toBe('queued');
      expect(threads.size).toBe(1);
    });

    it('newCycle com thread antiga resolve a antiga e cria outra pending', async () => {
      const { mirror, client, threads } = setup();
      await mirror.recordTurn(turn());
      const oldId = threads.get(PHONE)?.conversationId as number;
      await mirror.recordTurn(turn({ newCycle: true }));
      const newId = threads.get(PHONE)?.conversationId as number;
      expect(newId).not.toBe(oldId);
      expect(client.conversations.get(oldId)?.status).toBe('resolved');
      expect(client.conversations.get(newId)?.status).toBe('pending');
      expect(client.conversations.get(newId)?.messages[0].content).toBe('oi');
    });

    it('newCycle na fila não troca a conversa', async () => {
      const { mirror, service, client } = setup();
      await service.requestHandoff({ phone: PHONE, reason: 'customer_request', summary: null });
      await mirror.recordTurn(turn({ newCycle: true }));
      expect(client.conversations.size).toBe(1);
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
      const { mirror, client, id } = await activeSetup();
      await mirror.forwardToAgent(PHONE, { type: 'unsupported', originalType: 'audio' });
      await mirror.forwardToAgent(PHONE, { type: 'unsupported', originalType: 'contacts' });
      await mirror.forwardToAgent(PHONE, { type: 'unsupported' });
      expect(client.conversations.get(id)?.messages.map(m => [m.content, m.type])).toEqual([
        ['[cliente enviou áudio]', 'incoming'],
        ['[cliente enviou mensagem não suportada]', 'incoming'],
        ['[cliente enviou mensagem não suportada]', 'incoming'],
      ]);
    });

    it('texto com CPF é ocultado e falha não lança', async () => {
      const { mirror, client, id } = await activeSetup();
      await mirror.forwardToAgent(PHONE, { type: 'text', text: 'cpf 12345678909' });
      expect(client.conversations.get(id)?.messages[0].content).toBe('cpf [CPF ocultado]');
      client.failNext();
      await expect(mirror.forwardToAgent(PHONE, { type: 'text', text: 'oi' })).resolves.toBe(
        'failed',
      );
    });

    it('devolve delivered quando a mensagem foi postada', async () => {
      const { mirror } = await activeSetup();
      await expect(mirror.forwardToAgent(PHONE, { type: 'text', text: 'oi' })).resolves.toBe(
        'delivered',
      );
    });

    it('devolve no_active_conversation sem estado ativo', async () => {
      const { mirror, client } = setup();
      await expect(mirror.forwardToAgent(PHONE, { type: 'text', text: 'oi' })).resolves.toBe(
        'no_active_conversation',
      );
      expect(client.conversations.size).toBe(0);
    });

    it('devolve desk_disabled com o atendimento desligado', async () => {
      const off = setup({ disabled: true });
      await expect(off.mirror.forwardToAgent(PHONE, { type: 'text', text: 'oi' })).resolves.toBe(
        'desk_disabled',
      );
    });
  });

  describe('conversa apagada no Chatwoot', () => {
    it('recordTurn abre outra conversa e espelha nela', async () => {
      const { mirror, client, threads, warnings } = setup();
      await mirror.recordTurn(turn());
      const old = threads.get(PHONE)?.conversationId as number;
      client.conversations.delete(old);

      await mirror.recordTurn(turn({ inbound: { type: 'text', text: 'de novo' } }));

      const current = threads.get(PHONE)?.conversationId;
      expect(current).toBeDefined();
      expect(current).not.toBe(old);
      expect(client.conversations.get(current as number)?.messages.map(m => m.content)).toEqual([
        'de novo',
        'Olá!',
      ]);
      expect(warnings).toContainEqual({
        fields: expect.objectContaining({ error: 'not_found' }),
        message: 'Conversa não existe mais no Chatwoot; abrindo outra',
      });
    });

    it('recordTurn descarta a fila que apontava para a conversa apagada', async () => {
      const { mirror, service, client, states, threads } = setup();
      await service.requestHandoff({ phone: PHONE, reason: 'customer_request', summary: null });
      const old = states.get(PHONE)?.conversationId as number;
      client.conversations.delete(old);

      await mirror.recordTurn(turn());

      expect(states.get(PHONE)).toBeUndefined();
      expect(threads.get(PHONE)?.conversationId).not.toBe(old);
      expect(client.conversations.size).toBe(1);
    });

    it('forwardToAgent devolve o cliente ao bot quando a conversa sumiu', async () => {
      const { mirror, service, client, states, threads } = setup();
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

      await expect(mirror.forwardToAgent(PHONE, { type: 'text', text: 'oi' })).resolves.toBe(
        'failed',
      );

      expect(states.get(PHONE)).toBeUndefined();
      expect(threads.get(PHONE)).toBeUndefined();
      await expect(service.routeFor(PHONE)).resolves.toBe('bot');
    });

    it('outras falhas não descartam a conversa', async () => {
      const { mirror, client, threads } = setup();
      await mirror.recordTurn(turn());
      const id = threads.get(PHONE)?.conversationId;
      client.failNext();

      await mirror.recordTurn(turn());

      expect(threads.get(PHONE)?.conversationId).toBe(id);
      expect(client.conversations.size).toBe(1);
    });
  });
});
