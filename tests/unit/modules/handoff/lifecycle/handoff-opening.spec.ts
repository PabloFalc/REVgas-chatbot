import { ChatwootError } from 'src/core/errors/chatwoot/chatwoot.errors';
import { REASON_LABELS } from 'src/modules/handoff/contracts/handoff-note';
import { describe, expect, it, vi } from 'vitest';
import { PHONE, setup } from '../../../../support/modules/handoff/testing/handoff-fixtures';

const request = { phone: PHONE, reason: 'customer_request' as const, summary: null };

function lostAfterApplying(client: ReturnType<typeof setup>['client']) {
  const setStatus = client.setStatus.bind(client);
  return vi.spyOn(client, 'setStatus').mockImplementationOnce(async (id, status) => {
    await setStatus(id, status);
    throw new ChatwootError('unknown_outcome', 'Chamada ao Chatwoot expirou');
  });
}

describe('abertura do ticket de handoff', () => {
  describe('resposta perdida nas duas tentativas', () => {
    it('mantém a tentativa, não afirma fila e continua com o bot', async () => {
      const { service, client, states, recorded } = setup();
      lostAfterApplying(client).mockRejectedValueOnce(
        new ChatwootError('unknown_outcome', 'Chamada ao Chatwoot expirou'),
      );
      const outcome = await service.requestHandoff(request);
      const [conversation] = [...client.conversations.values()];
      expect(outcome.status).toBe('unavailable');
      expect(conversation.status).toBe('open');
      expect(states.get(PHONE)).toMatchObject({
        status: 'opening',
        conversationId: conversation.id,
      });
      expect(await service.routeFor(PHONE)).toBe('bot');
      expect(recorded).toContainEqual({ name: 'desk_forward_failed', reason: 'handoff_uncertain' });
    });

    it('aceita a mensagem do atendente e segue para atendimento ativo', async () => {
      const { service, client, states } = setup();
      lostAfterApplying(client).mockRejectedValueOnce(
        new ChatwootError('unknown_outcome', 'Chamada ao Chatwoot expirou'),
      );
      await service.requestHandoff(request);
      const [conversation] = [...client.conversations.values()];
      const result = await service.markAgentMessage(PHONE, conversation.id);
      expect(result).toEqual({ accepted: true, becameActive: true });
      expect(states.get(PHONE)).toMatchObject({ status: 'active' });
      expect(await service.routeFor(PHONE)).toBe('agent');
    });

    it('segunda falha com recusa também mantém a tentativa', async () => {
      const { service, client, states } = setup();
      lostAfterApplying(client).mockRejectedValueOnce(
        new ChatwootError('unavailable', 'Chatwoot fora do ar'),
      );
      const outcome = await service.requestHandoff(request);
      expect(outcome.status).toBe('unavailable');
      expect(states.get(PHONE)).toMatchObject({ status: 'opening' });
    });

    it('nova solicitação reabre o mesmo ticket e só então confirma a fila', async () => {
      const { service, client, states } = setup();
      lostAfterApplying(client).mockRejectedValueOnce(
        new ChatwootError('unknown_outcome', 'Chamada ao Chatwoot expirou'),
      );
      await service.requestHandoff(request);
      const before = states.get(PHONE);
      const outcome = await service.requestHandoff(request);
      expect(outcome.status).toBe('queued');
      expect(client.conversations.size).toBe(1);
      expect(states.get(PHONE)).toMatchObject({
        status: 'queued',
        conversationId: before?.conversationId,
        handoffId: before?.handoffId,
      });
    });
  });

  describe('recusa comprovada com falha ao limpar o estado', () => {
    it('deixa opening, nunca queued', async () => {
      const { service, client, repo, states } = setup();
      vi.spyOn(client, 'setStatus').mockRejectedValueOnce(
        new ChatwootError('unavailable', 'Chatwoot fora do ar'),
      );
      vi.spyOn(repo, 'clearState').mockRejectedValueOnce(new Error('redis fora'));
      const outcome = await service.requestHandoff(request);
      expect(outcome.status).toBe('unavailable');
      expect(states.get(PHONE)).toMatchObject({ status: 'opening' });
      expect(await service.routeFor(PHONE)).toBe('bot');
    });

    it('segunda solicitação tenta abrir de novo em vez de devolver alreadyQueued', async () => {
      const { service, client, repo, states } = setup();
      vi.spyOn(client, 'setStatus').mockRejectedValueOnce(
        new ChatwootError('unavailable', 'Chatwoot fora do ar'),
      );
      vi.spyOn(repo, 'clearState').mockRejectedValueOnce(new Error('redis fora'));
      await service.requestHandoff(request);
      const outcome = await service.requestHandoff(request);
      const [conversation] = [...client.conversations.values()];
      expect(outcome.status).toBe('queued');
      expect(conversation.status).toBe('open');
      expect(states.get(PHONE)).toMatchObject({ status: 'queued' });
    });

    it('segunda solicitação que também é recusada não afirma fila', async () => {
      const { service, client, repo } = setup();
      vi.spyOn(client, 'setStatus').mockRejectedValue(
        new ChatwootError('unavailable', 'Chatwoot fora do ar'),
      );
      vi.spyOn(repo, 'clearState').mockRejectedValueOnce(new Error('redis fora'));
      await service.requestHandoff(request);
      const outcome = await service.requestHandoff(request);
      expect(outcome.status).toBe('unavailable');
    });
  });

  describe('tentativa anterior de resultado incerto', () => {
    const uncertain = (client: ReturnType<typeof setup>['client']) =>
      lostAfterApplying(client).mockRejectedValueOnce(
        new ChatwootError('unknown_outcome', 'Chamada ao Chatwoot expirou'),
      );

    it('recusa na solicitação seguinte mantém opening e aceita a mensagem do atendente', async () => {
      const { service, client, states, warnings, recorded } = setup();
      uncertain(client);
      await service.requestHandoff(request);
      const [conversation] = [...client.conversations.values()];
      const before = states.get(PHONE);
      vi.spyOn(client, 'setStatus').mockRejectedValueOnce(
        new ChatwootError('unavailable', 'Chatwoot fora do ar'),
      );
      const outcome = await service.requestHandoff(request);
      expect(outcome.status).toBe('unavailable');
      expect(conversation.status).toBe('open');
      expect(states.get(PHONE)).toEqual(before);
      expect(states.get(PHONE)).toMatchObject({ status: 'opening' });
      expect(await service.routeFor(PHONE)).toBe('bot');
      expect(recorded).toContainEqual({ name: 'desk_forward_failed', reason: 'handoff' });
      expect(warnings.map(item => item.message).join(' ')).not.toMatch(/não foi aberto/);
      const result = await service.markAgentMessage(PHONE, conversation.id);
      expect(result).toEqual({ accepted: true, becameActive: true });
      expect(states.get(PHONE)).toMatchObject({ status: 'active' });
    });

    it('nova incerteza na tentativa reaproveitada mantém opening', async () => {
      const { service, client, states, recorded } = setup();
      uncertain(client);
      await service.requestHandoff(request);
      const before = states.get(PHONE);
      vi.spyOn(client, 'setStatus').mockRejectedValue(
        new ChatwootError('unknown_outcome', 'Chamada ao Chatwoot expirou'),
      );
      const outcome = await service.requestHandoff(request);
      expect(outcome.status).toBe('unavailable');
      expect(states.get(PHONE)).toEqual(before);
      expect(
        recorded.filter(
          event => event.name === 'desk_forward_failed' && event.reason === 'handoff_uncertain',
        ),
      ).toHaveLength(2);
    });

    it('recusa em tentativa criada na mesma solicitação continua apagando o estado', async () => {
      const { service, client, states, warnings } = setup();
      vi.spyOn(client, 'setStatus').mockRejectedValueOnce(
        new ChatwootError('unavailable', 'Chatwoot fora do ar'),
      );
      const outcome = await service.requestHandoff(request);
      expect(outcome.status).toBe('unavailable');
      expect(states.get(PHONE)).toBeUndefined();
      expect(warnings.map(item => item.message).join(' ')).toMatch(/não foi aberto/);
    });

    it('emergência após opening comum termina protegida contra a saída da fila', async () => {
      const { service, client, states } = setup();
      uncertain(client);
      await service.requestHandoff(request);
      const before = states.get(PHONE);
      const outcome = await service.requestHandoff({ ...request, reason: 'emergency' });
      expect(outcome.status).toBe('queued');
      expect(states.get(PHONE)).toMatchObject({
        status: 'queued',
        reason: 'emergency',
        conversationId: before?.conversationId,
        handoffId: before?.handoffId,
      });
      expect(await service.canLeaveQueue(PHONE)).toBe(false);
      expect(await service.leaveQueue(PHONE)).toBe('kept');
    });

    it('emergência reaproveitada e recusada mantém opening e grava o motivo emergency', async () => {
      const { service, client, states } = setup();
      uncertain(client);
      await service.requestHandoff(request);
      const before = states.get(PHONE);
      vi.spyOn(client, 'setStatus').mockRejectedValueOnce(
        new ChatwootError('unavailable', 'Chatwoot fora do ar'),
      );
      const outcome = await service.requestHandoff({ ...request, reason: 'emergency' });
      expect(outcome.status).toBe('unavailable');
      expect(states.get(PHONE)).toEqual({ ...before, reason: 'emergency' });
    });

    it('opening de emergência não perde o motivo quando a solicitação seguinte é comum', async () => {
      const { service, client, states } = setup();
      uncertain(client);
      await service.requestHandoff({ ...request, reason: 'emergency' });
      await service.requestHandoff(request);
      expect(states.get(PHONE)).toMatchObject({ status: 'queued', reason: 'emergency' });
      expect(await service.canLeaveQueue(PHONE)).toBe(false);
    });
  });

  it('opening de emergência seguido de solicitação comum mantém nota, etiqueta e prioridade de emergência', async () => {
    const { service, client } = setup();
    lostAfterApplying(client).mockRejectedValueOnce(
      new ChatwootError('unknown_outcome', 'Chamada ao Chatwoot expirou'),
    );
    await service.requestHandoff({ ...request, reason: 'emergency' });
    const outcome = await service.requestHandoff(request);
    const [conversation] = [...client.conversations.values()];
    const notes = conversation.messages.map(message => message.content).join('\n');
    expect(outcome.status).toBe('queued');
    expect(conversation.priority).toBe('urgent');
    expect(conversation.labels).toEqual(['emergency']);
    expect(notes).toContain(`Motivo: ${REASON_LABELS.emergency}`);
    expect(notes).not.toContain(`Motivo: ${REASON_LABELS.customer_request}`);
  });

  describe('emergência recebida durante opening comum que não abriu', () => {
    const refused = () => new ChatwootError('unavailable', 'Chatwoot fora do ar');
    const uncertainTwice = () =>
      new ChatwootError('unknown_outcome', 'Chamada ao Chatwoot expirou');

    it.each([
      ['recusada', refused],
      ['incerta', uncertainTwice],
    ])(
      'emergência %s não perde a proteção na solicitação comum seguinte',
      async (_label, failure) => {
        const { service, client, states } = setup();
        lostAfterApplying(client).mockRejectedValueOnce(uncertainTwice());
        await service.requestHandoff(request);
        const setStatus = vi.spyOn(client, 'setStatus').mockRejectedValue(failure());
        const emergency = await service.requestHandoff({ ...request, reason: 'emergency' });
        expect(emergency.status).toBe('unavailable');
        setStatus.mockRestore();
        const outcome = await service.requestHandoff(request);
        const [conversation] = [...client.conversations.values()];
        const notes = conversation.messages.map(message => message.content).join('\n');
        expect(outcome.status).toBe('queued');
        expect(states.get(PHONE)).toMatchObject({ status: 'queued', reason: 'emergency' });
        expect(conversation.priority).toBe('urgent');
        expect(conversation.labels).toEqual(['emergency']);
        expect(notes).toContain(`Motivo: ${REASON_LABELS.emergency}`);
        expect(await service.canLeaveQueue(PHONE)).toBe(false);
        expect(await service.leaveQueue(PHONE)).toBe('kept');
      },
    );
  });

  it('estado opening não conta na fila nem permite sair dela', async () => {
    const { service, states } = setup();
    states.set(PHONE, {
      status: 'opening',
      conversationId: 1,
      reason: 'customer_request',
      since: new Date().toISOString(),
    });
    expect(await service.queueStats()).toEqual({ size: 0, oldestAgeMs: null });
    expect(await service.leaveQueue(PHONE)).toBe('not_queued');
  });
});
