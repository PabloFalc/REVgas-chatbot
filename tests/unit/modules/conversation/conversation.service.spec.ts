import type { PinoLogger } from 'nestjs-pino';
import { RevgasError } from 'src/core/errors/revgas/revgas.errors';
import {
  WhatsappRateLimitedError,
  WhatsappRejectedError,
  WhatsappUnavailableError,
  WhatsappUnknownOutcomeError,
} from 'src/core/errors/whatsapp/whatsapp.errors';
import { FakeWhatsappClient } from 'src/integrations/whatsapp/fake-whatsapp.client';
import { parseWebhook } from 'src/integrations/whatsapp/webhook/webhook.parser';
import type { SaleNotice } from 'src/modules/conversation/contracts/conversation.types';
import { ConversationService } from 'src/modules/conversation/conversation.service';
import { runFlow } from 'src/modules/conversation/flow/flow';
import { CPF_STEPS, type OrderState, ToolError } from 'src/modules/conversation/flow/flow.types';
import {
  QUEUE_LEAVE_CHOICE,
  queueNotice,
} from 'src/modules/conversation/flow/human-handoff/handoff';
import { msg } from 'src/modules/conversation/flow/messages/messages';
import { text } from 'src/modules/conversation/flow/messages/replies';
import type { FlowToolsService } from 'src/modules/conversation/flow-tools/flow-tools';
import { MessagingGateway } from 'src/modules/conversation/messaging.gateway';
import { replyText } from 'src/modules/conversation/reply-text';
import type {
  ConversationRepository,
  LockOutcome,
} from 'src/modules/conversation/state/conversation.repository';
import type {
  DeskMirrorService,
  ForwardResult,
} from 'src/modules/handoff/desk/desk-mirror.service';
import type { EmergencyResult, HandoffService } from 'src/modules/handoff/handoff.service';
import type { BotEventsRepository } from 'src/modules/metrics/bot-events.repository';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  textWebhook,
  webhookPayload,
} from '../../../support/integrations/whatsapp/testing/webhook.testing';
import { createFakeTools } from '../../../support/modules/conversation/flow/testing/fake-tools';
import { mockOf } from '../../../support/testing/mock-of';

vi.mock('src/modules/conversation/flow/flow', () => ({ runFlow: vi.fn() }));

const runFlowMock = vi.mocked(runFlow);

beforeEach(() => {
  runFlowMock.mockReset();
  runFlowMock.mockResolvedValue({
    state: { step: 'askName', customer: {} },
    replies: [text('olá')],
  });
});

function setup(whatsapp = new FakeWhatsappClient()) {
  const claimed = new Set<string>();
  const notices = new Map<string, SaleNotice>();
  const orders = new Map<string, OrderState>();
  const reminders = new Map<string, Date>();
  const repository = mockOf<ConversationRepository>()({
    claimMessage: vi.fn(async (id: string) => {
      if (claimed.has(id)) return false;
      claimed.add(id);
      return true;
    }),
    releaseMessage: vi.fn(async (id: string) => {
      claimed.delete(id);
    }),
    loadOrder: vi.fn(async () => null as OrderState | null),
    saveOrder: vi.fn(async (phone: string, state: OrderState) => {
      orders.set(phone, state);
    }),
    clearOrder: vi.fn(async (phone: string) => {
      orders.delete(phone);
    }),
    scheduleReminder: vi.fn(async (phone: string, at: Date) => {
      reminders.set(phone, at);
    }),
    cancelReminder: vi.fn(async (phone: string) => {
      reminders.delete(phone);
    }),
    saveSaleNotice: vi.fn(async (phone: string, notice: SaleNotice) => {
      notices.set(phone, notice);
    }),
    loadSaleNotice: vi.fn(async (phone: string) => notices.get(phone) ?? null),
    clearSaleNotice: vi.fn(async (phone: string) => {
      notices.delete(phone);
    }),
    markRecentSale: vi.fn(async (_phone: string) => undefined),
    hasRecentSale: vi.fn(async (_phone: string) => false),
    claimEmergencyNotice: vi.fn(async (_phone: string) => true),
    releaseEmergencyNotice: vi.fn(async (_phone: string) => undefined),
    withPhoneLock: vi.fn(
      async (_phone: string, work: () => Promise<unknown>): Promise<LockOutcome<never>> => ({
        ran: true,
        value: (await work()) as never,
      }),
    ),
  });
  const flowTools = mockOf<FlowToolsService>()({ forPhone: vi.fn(() => createFakeTools()) });
  const handoff = mockOf<HandoffService>()({
    routeFor: vi.fn(async () => 'bot' as 'bot' | 'queued' | 'agent'),
    flagEmergency: vi.fn(async () => 'delivered' as EmergencyResult),
    registerQueueReply: vi.fn(async () => 1),
    canLeaveQueue: vi.fn(async () => true),
    leaveQueue: vi.fn(async () => 'left' as 'left' | 'kept' | 'not_queued'),
    noteWindowClosedFor: vi.fn(async () => undefined),
    notePendingSale: vi.fn(async () => true),
  });
  const mirror = mockOf<DeskMirrorService>()({
    forwardToAgent: vi.fn(async () => 'delivered' as ForwardResult),
    recordTurn: vi.fn(async () => undefined),
    mirrorOutgoing: vi.fn(async () => undefined),
  });
  const events = mockOf<BotEventsRepository>()({ record: vi.fn() });
  const logger = mockOf<PinoLogger>()({
    setContext: vi.fn(),
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  });
  const service = new ConversationService(
    repository,
    new MessagingGateway(whatsapp),
    flowTools,
    handoff,
    mirror,
    logger,
    events,
  );
  return {
    events,
    service,
    repository,
    flowTools,
    whatsapp,
    logger,
    handoff,
    mirror,
    orders,
    reminders,
  };
}

describe('ConversationService.handle', () => {
  it('marca como lida e responde para quem mandou', async () => {
    const { service, whatsapp } = setup();

    await service.handle(parseWebhook(textWebhook('oi', 'wamid.A')));

    expect(whatsapp.read).toEqual(['wamid.A']);
    expect(whatsapp.sent).toHaveLength(1);
    expect(whatsapp.sent[0]).toMatchObject({ type: 'text', to: '5586999991234' });
  });

  it('roda o fluxo com o estado carregado, grava o novo e responde na ordem', async () => {
    const { service, repository, whatsapp, orders } = setup();
    const loaded: OrderState = { step: 'askCpf', customer: { name: 'Maria' } };
    const saved: OrderState = { step: 'chooseAddress', customer: { name: 'Maria' } };
    repository.loadOrder.mockResolvedValueOnce(loaded);
    runFlowMock.mockResolvedValueOnce({ state: saved, replies: [text('um'), text('dois')] });

    await service.handle(parseWebhook(textWebhook('123', 'wamid.S')));

    expect(runFlowMock).toHaveBeenCalledWith(
      loaded,
      { phone: '5586999991234', content: { type: 'text', text: '123' } },
      expect.anything(),
      expect.any(Function),
    );
    expect(orders.get('5586999991234')).toMatchObject(saved);
    expect(whatsapp.sent).toHaveLength(2);
    expect(JSON.stringify(whatsapp.sent[0].body)).toContain('um');
    expect(JSON.stringify(whatsapp.sent[1].body)).toContain('dois');
  });

  it('estado nulo apaga o pedido em andamento', async () => {
    const { service, orders } = setup();
    orders.set('5586999991234', { step: 'askCpf', customer: {} });
    runFlowMock.mockResolvedValueOnce({ state: null, replies: [text('cancelado')] });

    await service.handle(parseWebhook(textWebhook('cancelar', 'wamid.N')));

    expect(orders.has('5586999991234')).toBe(false);
  });

  it('processa sob o lock do telefone e o checkpoint grava o pedido', async () => {
    const { service, repository, flowTools, orders } = setup();

    await service.handle(parseWebhook(textWebhook('oi', 'wamid.LK')));

    expect(repository.withPhoneLock).toHaveBeenCalledWith('5586999991234', expect.any(Function));
    const [phone, save] = flowTools.forPhone.mock.calls[0] as unknown as [
      string,
      (state: OrderState) => Promise<void>,
    ];
    expect(phone).toBe('5586999991234');
    await save({ step: 'askName', customer: {} });
    expect(orders.get('5586999991234')).toEqual({
      cycleId: expect.any(String),
      step: 'askName',
      customer: {},
    });
  });

  it('lock ocupado não roda o fluxo e pede para reenviar a mensagem', async () => {
    const { service, repository, whatsapp, logger, handoff, orders } = setup();
    repository.withPhoneLock.mockResolvedValueOnce({ ran: false });

    await service.handle(parseWebhook(textWebhook('oi', 'wamid.BUSY')));

    expect(runFlowMock).not.toHaveBeenCalled();
    expect(handoff.routeFor).not.toHaveBeenCalled();
    expect(orders.size).toBe(0);
    expect(whatsapp.sent).toHaveLength(1);
    expect(JSON.stringify(whatsapp.sent[0].body)).toContain(msg.busy);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ messageId: 'wamid.BUSY', from: '*******1234' }),
      'Lock do telefone não liberou a tempo; mensagem não processada',
    );
  });

  it('libera o claim da mensagem quando o lock está ocupado', async () => {
    const { service, repository, whatsapp } = setup();
    repository.withPhoneLock.mockResolvedValueOnce({ ran: false });
    const events = parseWebhook(textWebhook('oi', 'wamid.REL1'));

    await service.handle(events);

    expect(repository.releaseMessage).toHaveBeenCalledWith('wamid.REL1');
    expect(runFlowMock).not.toHaveBeenCalled();
    expect(whatsapp.sent).toHaveLength(1);
    expect(JSON.stringify(whatsapp.sent[0].body)).toContain(msg.busy);

    await service.handle(events);

    expect(runFlowMock).toHaveBeenCalledOnce();
    expect(whatsapp.sent).toHaveLength(2);
    expect(JSON.stringify(whatsapp.sent[1].body)).toContain('olá');
  });

  it('libera o claim quando a aquisição do lock falha antes do processamento', async () => {
    const { service, repository, whatsapp } = setup();
    repository.withPhoneLock.mockRejectedValueOnce(new Error('ECONNREFUSED'));
    const events = parseWebhook(textWebhook('oi', 'wamid.REL2'));

    await service.handle(events);

    expect(repository.releaseMessage).toHaveBeenCalledWith('wamid.REL2');
    expect(runFlowMock).not.toHaveBeenCalled();
    expect(whatsapp.sent).toHaveLength(1);
    expect(JSON.stringify(whatsapp.sent[0].body)).toContain(msg.unavailable);

    await service.handle(events);

    expect(runFlowMock).toHaveBeenCalledOnce();
    expect(whatsapp.sent).toHaveLength(2);
    expect(JSON.stringify(whatsapp.sent[1].body)).toContain('olá');
  });

  it('mantém o claim quando o processamento já começou', async () => {
    const { service, repository, whatsapp } = setup();
    runFlowMock.mockRejectedValueOnce(new Error('bug'));
    const events = parseWebhook(textWebhook('oi', 'wamid.REL3'));

    await service.handle(events);
    await service.handle(events);

    expect(repository.releaseMessage).not.toHaveBeenCalled();
    expect(runFlowMock).toHaveBeenCalledOnce();
    expect(whatsapp.sent).toHaveLength(1);
  });

  it('falha ao obter o lock não roda o fluxo e avisa a instabilidade', async () => {
    const { service, repository, whatsapp, logger, handoff } = setup();
    repository.withPhoneLock.mockRejectedValueOnce(new Error('ECONNREFUSED'));

    await service.handle(parseWebhook(textWebhook('oi', 'wamid.LK')));

    expect(runFlowMock).not.toHaveBeenCalled();
    expect(handoff.routeFor).not.toHaveBeenCalled();
    expect(whatsapp.sent).toHaveLength(1);
    expect(JSON.stringify(whatsapp.sent[0].body)).toContain(msg.unavailable);
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ messageId: 'wamid.LK', from: '*******1234' }),
      'Falha ao obter o lock do telefone',
    );
    expect(JSON.stringify(logger.error.mock.calls)).not.toContain('5586999991234');
  });

  it('erro inesperado é logado sem a mensagem', async () => {
    const { service, repository, logger } = setup();
    repository.withPhoneLock.mockRejectedValueOnce(new Error('cpf 11144477735 rejeitado'));

    await service.handle(parseWebhook(textWebhook('oi', 'wamid.MSG')));

    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ error: { kind: 'unexpected', name: 'Error' } }),
      'Falha ao obter o lock do telefone',
    );
    expect(JSON.stringify(logger.error.mock.calls)).not.toContain('11144477735');
  });

  it('erro do RevGás é logado só com kind e status', async () => {
    const { service, repository, logger } = setup();
    repository.withPhoneLock.mockRejectedValueOnce(
      new RevgasError('response', 'cpf 11144477735 inválido', 422),
    );

    await service.handle(parseWebhook(textWebhook('oi', 'wamid.RV')));

    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ error: { kind: 'response', status: 422 } }),
      'Falha ao obter o lock do telefone',
    );
    expect(JSON.stringify(logger.error.mock.calls)).not.toContain('11144477735');
  });

  it('falha ao ler o pedido não trata a mensagem como conversa nova e avisa a instabilidade', async () => {
    const { service, repository, whatsapp, logger, orders, mirror } = setup();
    repository.loadOrder.mockRejectedValueOnce(new Error('ECONNREFUSED'));

    await service.handle(parseWebhook(textWebhook('oi', 'wamid.LO')));

    expect(runFlowMock).not.toHaveBeenCalled();
    expect(orders.size).toBe(0);
    expect(mirror.recordTurn).not.toHaveBeenCalled();
    expect(whatsapp.sent).toHaveLength(1);
    expect(JSON.stringify(whatsapp.sent[0].body)).toContain(msg.unavailable);
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ messageId: 'wamid.LO', from: '*******1234' }),
      'Falha ao ler o estado da conversa',
    );
  });

  it('falha ao consultar o handoff não devolve o cliente ao bot e avisa a instabilidade', async () => {
    const { service, repository, whatsapp, logger, handoff, mirror } = setup();
    handoff.routeFor.mockRejectedValueOnce(new Error('ECONNREFUSED'));

    await service.handle(parseWebhook(textWebhook('oi', 'wamid.RF')));

    expect(runFlowMock).not.toHaveBeenCalled();
    expect(repository.loadOrder).not.toHaveBeenCalled();
    expect(mirror.forwardToAgent).not.toHaveBeenCalled();
    expect(whatsapp.sent).toHaveLength(1);
    expect(JSON.stringify(whatsapp.sent[0].body)).toContain(msg.unavailable);
    expect(logger.error).toHaveBeenCalledOnce();
  });

  it('falha no envio do aviso de instabilidade só vai para o log', async () => {
    const whatsapp = new FakeWhatsappClient();
    vi.spyOn(whatsapp, 'sendText').mockRejectedValueOnce(new Error('rede'));
    const { service, repository, logger } = setup(whatsapp);
    repository.loadOrder.mockRejectedValueOnce(new Error('ECONNREFUSED'));

    await expect(
      service.handle(parseWebhook(textWebhook('oi', 'wamid.LO2'))),
    ).resolves.toBeUndefined();

    expect(logger.error).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(logger.error.mock.calls)).not.toContain('5586999991234');
  });

  it('erro inesperado do fluxo é logado sem texto do cliente e avisa a instabilidade uma vez', async () => {
    const { service, whatsapp, logger } = setup();
    runFlowMock.mockRejectedValueOnce(new Error('bug'));

    await service.handle(parseWebhook(textWebhook('meu cpf 12345678909', 'wamid.X')));

    expect(whatsapp.sent).toHaveLength(1);
    expect(JSON.stringify(whatsapp.sent[0].body)).toContain(msg.unavailable);
    expect(logger.error).toHaveBeenCalledOnce();
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ error: { kind: 'unexpected', name: 'Error' } }),
      'Falha ao processar evento do WhatsApp',
    );
    expect(JSON.stringify(logger.error.mock.calls)).not.toContain('12345678909');
  });

  it('falha do turno depois de ter respondido não manda o aviso de instabilidade', async () => {
    const { service, whatsapp, logger, events } = setup();
    events.record.mockImplementationOnce(() => {
      throw new Error('bug');
    });

    await service.handle(parseWebhook(textWebhook('oi', 'wamid.AFTER')));

    expect(whatsapp.sent).toHaveLength(1);
    expect(JSON.stringify(whatsapp.sent[0].body)).toContain('olá');
    expect(JSON.stringify(whatsapp.sent)).not.toContain(msg.unavailable);
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ error: { kind: 'unexpected', name: 'Error' } }),
      'Falha ao processar evento do WhatsApp',
    );
  });

  it('falha no envio do aviso de instabilidade do turno não mascara o erro original', async () => {
    const whatsapp = new FakeWhatsappClient();
    vi.spyOn(whatsapp, 'sendText').mockRejectedValue(new Error('rede'));
    const { service, logger } = setup(whatsapp);
    runFlowMock.mockRejectedValueOnce(new RevgasError('response', 'quebrou', 502));

    await expect(
      service.handle(parseWebhook(textWebhook('oi', 'wamid.NOTICE'))),
    ).resolves.toBeUndefined();

    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ error: { kind: 'response', status: 502 } }),
      'Falha ao processar evento do WhatsApp',
    );
  });

  it('não responde duas vezes a mesma mensagem reenviada pela Meta', async () => {
    const { service, whatsapp } = setup();
    const events = parseWebhook(textWebhook('oi', 'wamid.B'));

    await service.handle(events);
    await service.handle(events);

    expect(whatsapp.sent).toHaveLength(1);
  });

  it('falha no envio é logada sem derrubar o processamento dos outros eventos', async () => {
    const whatsapp = new FakeWhatsappClient();
    const send = vi
      .spyOn(whatsapp, 'sendText')
      .mockRejectedValueOnce(new WhatsappRejectedError('fora da janela', 400, 131047));
    const { service, logger } = setup(whatsapp);

    await service.handle([
      ...parseWebhook(textWebhook('oi', 'wamid.C')),
      ...parseWebhook(textWebhook('oi', 'wamid.D')),
    ]);

    expect(send).toHaveBeenCalledTimes(2);
    expect(logger.error).toHaveBeenCalledOnce();
    expect(logger.error.mock.calls[0][0]).toMatchObject({
      from: '*******1234',
      error: { kind: 'rejected', code: 131047 },
    });
  });

  it('falha ao marcar como lida não impede a resposta', async () => {
    const whatsapp = new FakeWhatsappClient();
    vi.spyOn(whatsapp, 'markAsRead').mockRejectedValueOnce(new Error('rede'));
    const { service } = setup(whatsapp);

    await service.handle(parseWebhook(textWebhook('oi', 'wamid.E')));

    expect(whatsapp.sent).toHaveLength(1);
  });

  it('loga status de falha de entrega e não responde a status', async () => {
    const { service, whatsapp, logger } = setup();

    await service.handle(
      parseWebhook(
        webhookPayload({
          statuses: [
            {
              id: 'wamid.OUT',
              status: 'failed',
              recipient_id: '5586999991234',
              errors: [{ code: 131047 }],
            },
          ],
        }),
      ),
    );

    expect(whatsapp.sent).toEqual([]);
    expect(logger.warn.mock.calls[0][0]).toMatchObject({
      errorCodes: [131047],
      recipient: '*******1234',
    });
  });

  it('status failed 131047 avisa o atendente da janela fechada', async () => {
    const { service, handoff } = setup();
    const failed = (code: number, recipient = '5586999991234') =>
      parseWebhook(
        webhookPayload({
          statuses: [
            { id: 'wamid.W', status: 'failed', recipient_id: recipient, errors: [{ code }] },
          ],
        }),
      );

    await service.handle(failed(131047));
    expect(handoff.noteWindowClosedFor).toHaveBeenCalledWith('5586999991234');

    handoff.noteWindowClosedFor.mockClear();
    await service.handle(failed(131026));
    expect(handoff.noteWindowClosedFor).not.toHaveBeenCalled();
  });

  it('noteWindowClosedFor rejeitando não lança', async () => {
    const { service, handoff, logger } = setup();
    handoff.noteWindowClosedFor.mockRejectedValueOnce(new Error('x'));
    await expect(
      service.handle(
        parseWebhook(
          webhookPayload({
            statuses: [
              {
                id: 'wamid.W2',
                status: 'failed',
                recipient_id: '5586999991234',
                errors: [{ code: 131047 }],
              },
            ],
          }),
        ),
      ),
    ).resolves.toBeUndefined();
    expect(logger.error).toHaveBeenCalled();
  });

  it('nunca rejeita: erro inesperado num evento é logado e os outros seguem', async () => {
    const { service, repository, whatsapp, logger } = setup();
    repository.claimMessage.mockRejectedValueOnce(new Error('bug'));

    await expect(
      service.handle([
        ...parseWebhook(textWebhook('oi', 'wamid.G')),
        ...parseWebhook(textWebhook('oi', 'wamid.H')),
      ]),
    ).resolves.toBeUndefined();

    expect(logger.error).toHaveBeenCalledOnce();
    expect(whatsapp.sent).toHaveLength(1);
  });

  it('falha de ferramenta é logada como aviso só com o nome da causa, sem mensagem nem telefone', async () => {
    const { service, logger } = setup();
    runFlowMock.mockImplementationOnce(async (_state, _input, _tools, onToolError) => {
      onToolError?.(new ToolError(new TypeError('cpf 12345678909 fora do ar')));
      return { state: null, replies: [text('indisponível')] };
    });

    await service.handle(parseWebhook(textWebhook('oi', 'wamid.G')));

    const call = logger.warn.mock.calls.find(
      ([, message]) => message === 'Falha em ferramenta do fluxo',
    );
    expect(call?.[0]).toMatchObject({
      component: 'conversation',
      messageId: 'wamid.G',
      from: expect.not.stringContaining('5586999991234'),
      cause: 'TypeError',
    });
    const logged = JSON.stringify(logger.warn.mock.calls);
    expect(logged).not.toContain('12345678909');
    expect(logged).not.toContain('fora do ar');
    expect(logged).not.toContain('5586999991234');
  });

  it('nunca loga o telefone cru', async () => {
    const { service, logger } = setup();
    await service.handle(parseWebhook(textWebhook('oi', 'wamid.F')));
    const logged = JSON.stringify(Object.values(logger).map(fn => fn.mock.calls));
    expect(logged).not.toContain('5586999991234');
  });
});

describe('ConversationService venda criada', () => {
  const saleResult = {
    state: null,
    replies: [text('Pedido nº 55 confirmado')],
    saleId: 55,
  };

  it('loga o id da venda antes de enviar as respostas', async () => {
    const { service, logger, whatsapp } = setup();
    const order: string[] = [];
    logger.info.mockImplementation((_obj: unknown, message?: string) => {
      if (message === 'Venda criada') order.push('log');
    });
    const send = whatsapp.sendText.bind(whatsapp);
    vi.spyOn(whatsapp, 'sendText').mockImplementation(async (...args) => {
      order.push('send');
      return send(...args);
    });
    runFlowMock.mockResolvedValueOnce(saleResult);

    await service.handle(parseWebhook(textWebhook('confirmar', 'wamid.V1')));

    expect(order).toEqual(['log', 'send']);
    expect(logger.info).toHaveBeenCalledWith(
      {
        component: 'conversation',
        phone: '*******1234',
        messageId: 'wamid.V1',
        saleId: 55,
      },
      'Venda criada',
    );
  });

  it('o id da venda já está no log quando o envio falha', async () => {
    const whatsapp = new FakeWhatsappClient();
    const { service, logger } = setup(whatsapp);
    vi.spyOn(whatsapp, 'sendText').mockRejectedValue(new Error('rede'));
    runFlowMock.mockResolvedValueOnce(saleResult);

    await service.handle(parseWebhook(textWebhook('confirmar', 'wamid.V2')));

    expect(logger.info).toHaveBeenCalledWith(
      expect.objectContaining({ saleId: 55 }),
      'Venda criada',
    );
    expect(logger.error).toHaveBeenCalled();
  });

  it('venda criada é confirmada ao cliente mesmo se cancelar o lembrete falhar', async () => {
    const { service, repository, whatsapp, logger, mirror } = setup();
    repository.cancelReminder.mockRejectedValueOnce(new Error('ECONNREFUSED'));
    runFlowMock.mockResolvedValueOnce(saleResult);

    await service.handle(parseWebhook(textWebhook('confirmar', 'wamid.V5')));

    expect(whatsapp.sent).toHaveLength(1);
    expect(JSON.stringify(whatsapp.sent[0].body)).toContain('Pedido nº 55 confirmado');
    expect(mirror.recordTurn).toHaveBeenCalledWith(expect.objectContaining({ saleId: 55 }));
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ messageId: 'wamid.V5', from: '*******1234' }),
      'Falha ao atualizar o lembrete',
    );
    expect(JSON.stringify(logger.error.mock.calls)).not.toContain('5586999991234');
  });

  it('falha ao gravar o pedido avisa a instabilidade e o turno seguinte parte do estado gravado', async () => {
    const { service, repository, whatsapp } = setup();
    let stored: OrderState | null = { step: 'askName', customer: {} };
    repository.loadOrder.mockImplementation(async () => stored);
    repository.saveOrder.mockImplementation(async (_phone: string, state: OrderState) => {
      stored = state;
    });
    repository.saveOrder.mockRejectedValueOnce(new Error('ECONNREFUSED'));
    const next: OrderState = { step: 'askCpf', customer: { name: 'Maria' } };
    runFlowMock.mockResolvedValue({ state: next, replies: [text('Qual é o seu CPF?')] });

    await service.handle(parseWebhook(textWebhook('Maria', 'wamid.V6')));

    expect(stored).toEqual({ step: 'askName', customer: {} });
    expect(whatsapp.sent).toHaveLength(1);
    expect(JSON.stringify(whatsapp.sent[0].body)).toContain(msg.unavailable);
    expect(JSON.stringify(whatsapp.sent[0].body)).not.toContain('Qual é o seu CPF?');

    await service.handle(parseWebhook(textWebhook('Maria', 'wamid.V7')));

    expect(runFlowMock).toHaveBeenLastCalledWith(
      { step: 'askName', customer: {} },
      expect.anything(),
      expect.anything(),
      expect.any(Function),
    );
    expect(stored).toMatchObject(next);
    expect(whatsapp.sent).toHaveLength(2);
    expect(JSON.stringify(whatsapp.sent[1].body)).toContain('Qual é o seu CPF?');
  });

  it('falha ao agendar o lembrete não muda a resposta do turno', async () => {
    const { service, repository, whatsapp, logger } = setup();
    repository.scheduleReminder.mockRejectedValueOnce(new Error('ECONNREFUSED'));
    runFlowMock.mockResolvedValueOnce({
      state: { step: 'askCpf', customer: { name: 'Maria' } },
      replies: [text('Qual é o seu CPF?')],
    });

    await service.handle(parseWebhook(textWebhook('Maria', 'wamid.V8')));

    expect(whatsapp.sent).toHaveLength(1);
    expect(JSON.stringify(whatsapp.sent[0].body)).toContain('Qual é o seu CPF?');
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ messageId: 'wamid.V8' }),
      'Falha ao atualizar o lembrete',
    );
  });

  it('venda criada é confirmada mesmo se apagar o pedido falhar', async () => {
    const { service, repository, whatsapp } = setup();
    repository.clearOrder.mockRejectedValueOnce(new Error('ECONNREFUSED'));
    runFlowMock.mockResolvedValueOnce(saleResult);

    await service.handle(parseWebhook(textWebhook('confirmar', 'wamid.V9')));

    expect(whatsapp.sent).toHaveLength(1);
    expect(JSON.stringify(whatsapp.sent[0].body)).toContain('Pedido nº 55 confirmado');
    expect(repository.cancelReminder).toHaveBeenCalledWith('5586999991234');
  });

  it('não loga telefone cru nem venda quando não há saleId', async () => {
    const { service, logger } = setup();
    runFlowMock.mockResolvedValueOnce(saleResult);
    await service.handle(parseWebhook(textWebhook('confirmar', 'wamid.V3')));
    const created = logger.info.mock.calls.filter(call => call[1] === 'Venda criada');
    expect(JSON.stringify(created)).not.toContain('5586999991234');

    const other = setup();
    await other.service.handle(parseWebhook(textWebhook('oi', 'wamid.V4')));
    expect(other.logger.info.mock.calls.some(call => call[1] === 'Venda criada')).toBe(false);
  });
});

describe('ConversationService lembrete', () => {
  const now = new Date('2026-10-21T12:00:00-03:00');

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(now);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('agenda o lembrete 10 min depois da mensagem', async () => {
    const { service, orders, reminders } = setup();
    const saved: OrderState = { step: 'chooseAddress', customer: { name: 'Maria' } };
    runFlowMock.mockResolvedValueOnce({ state: saved, replies: [text('um')] });

    await service.handle(parseWebhook(textWebhook('oi', 'wamid.R1')));

    expect(orders.get('5586999991234')).toEqual({
      ...saved,
      cycleId: expect.any(String),
      lastInboundAt: now.toISOString(),
    });
    expect(reminders.get('5586999991234')).toEqual(new Date(now.getTime() + 600_000));
  });

  it('modo dúvida agenda o aviso para 2 min 30 s', async () => {
    const { service, reminders } = setup();
    const saved: OrderState = {
      step: 'askAddressField',
      customer: { name: 'Maria' },
      questionModeSince: now.toISOString(),
    };
    runFlowMock.mockResolvedValueOnce({ state: saved, replies: [text('um')] });

    await service.handle(parseWebhook(textWebhook('quero tirar dúvidas', 'wamid.R3')));

    expect(reminders.get('5586999991234')).toEqual(new Date(now.getTime() + 150_000));
  });

  it('pedido encerrado cancela o lembrete', async () => {
    const { service, orders, reminders } = setup();
    orders.set('5586999991234', { step: 'askCpf', customer: {} });
    reminders.set('5586999991234', new Date(now.getTime() + 600_000));
    runFlowMock.mockResolvedValueOnce({ state: null, replies: [text('cancelado')] });

    await service.handle(parseWebhook(textWebhook('cancelar', 'wamid.R2')));

    expect(orders.has('5586999991234')).toBe(false);
    expect(reminders.has('5586999991234')).toBe(false);
  });
});

describe('ConversationService fila de atendimento', () => {
  it('não roteia para o fluxo comercial enquanto o handoff está na fila', async () => {
    const { service, repository, flowTools, handoff, orders, reminders, mirror } = setup();
    handoff.routeFor.mockResolvedValueOnce('queued');

    await service.handle(parseWebhook(textWebhook('quero 2 botijões', 'wamid.Q1')));

    expect(runFlowMock).not.toHaveBeenCalled();
    expect(flowTools.forPhone).not.toHaveBeenCalled();
    expect(repository.loadOrder).not.toHaveBeenCalled();
    expect(orders.size).toBe(0);
    expect(repository.clearOrder).not.toHaveBeenCalled();
    expect(reminders.size).toBe(0);
    expect(repository.cancelReminder).not.toHaveBeenCalled();
    expect(mirror.forwardToAgent).not.toHaveBeenCalled();
  });

  it('responde apenas a mensagem de espera durante handoff queued', async () => {
    const { service, whatsapp, handoff, mirror } = setup();
    handoff.routeFor.mockResolvedValueOnce('queued');

    await service.handle(parseWebhook(textWebhook('12345678909', 'wamid.Q2')));

    expect(whatsapp.sent).toHaveLength(1);
    expect(JSON.stringify(whatsapp.sent[0].body)).toContain(msg.handoffQueued);
    expect(mirror.recordTurn).toHaveBeenCalledExactlyOnceWith({
      phone: '5586999991234',
      name: 'Cliente Teste',
      inbound: { type: 'text', text: '12345678909' },
      sensitive: true,
      botMessages: [replyText(queueNotice(msg.handoffQueued))],
      newCycle: false,
      ended: false,
    });
  });

  it('a segunda mensagem na fila recebe um texto curto e diferente da primeira', async () => {
    const { service, whatsapp, handoff } = setup();
    handoff.routeFor.mockResolvedValue('queued');
    handoff.registerQueueReply.mockResolvedValueOnce(1).mockResolvedValueOnce(2);

    await service.handle(parseWebhook(textWebhook('oi tem alguém aí', 'wamid.Q6a')));
    await service.handle(parseWebhook(textWebhook('alô', 'wamid.Q6b')));

    expect(JSON.stringify(whatsapp.sent[0].body)).toContain(msg.handoffQueued);
    expect(JSON.stringify(whatsapp.sent[1].body)).toContain(msg.handoffQueuedAgain);
    expect(msg.handoffQueuedAgain).not.toBe(msg.handoffQueued);
  });

  it('falha ao contar respostas da fila cai no aviso completo', async () => {
    const { service, whatsapp, handoff } = setup();
    handoff.routeFor.mockResolvedValueOnce('queued');
    handoff.registerQueueReply.mockRejectedValueOnce(new Error('redis fora'));

    await service.handle(parseWebhook(textWebhook('oi', 'wamid.Q7')));

    expect(JSON.stringify(whatsapp.sent[0].body)).toContain(msg.handoffQueued);
  });

  it('pedir atendente de novo na fila responde que já está na fila', async () => {
    const { service, whatsapp, handoff } = setup();
    handoff.routeFor.mockResolvedValueOnce('queued');

    await service.handle(parseWebhook(textWebhook('quero falar com um atendente', 'wamid.Q3')));

    expect(whatsapp.sent).toHaveLength(1);
    expect(JSON.stringify(whatsapp.sent[0].body)).toContain(msg.handoffAlreadyQueued);
    expect(runFlowMock).not.toHaveBeenCalled();
  });

  it('emergência na fila responde a instrução de segurança, deixa a nota e não chama o fluxo', async () => {
    const { service, whatsapp, handoff } = setup();
    handoff.routeFor.mockResolvedValueOnce('queued');

    await service.handle(parseWebhook(textWebhook('tem cheiro de gás aqui', 'wamid.Q4')));

    expect(whatsapp.sent).toHaveLength(2);
    expect(JSON.stringify(whatsapp.sent[0].body)).toContain(msg.emergency);
    expect(JSON.stringify(whatsapp.sent[1].body)).toContain(msg.handoffAlreadyQueued);
    expect(handoff.flagEmergency).toHaveBeenCalledWith('5586999991234');
    expect(runFlowMock).not.toHaveBeenCalled();
  });

  it('emergência na fila não oferece o botão de sair da fila', async () => {
    const { service, whatsapp, handoff } = setup();
    handoff.routeFor.mockResolvedValueOnce('queued');
    handoff.canLeaveQueue.mockResolvedValue(true);

    await service.handle(parseWebhook(textWebhook('tem cheiro de gás aqui', 'wamid.Q4B')));

    expect(whatsapp.sent).toHaveLength(2);
    expect(whatsapp.sent[1]).toMatchObject({ type: 'text' });
    expect(JSON.stringify(whatsapp.sent)).not.toContain(QUEUE_LEAVE_CHOICE);
    expect(JSON.stringify(whatsapp.sent)).not.toContain(msg.queueExitHint);
  });

  it('botão e mensagem não suportada na fila recebem só a espera', async () => {
    const { service, whatsapp, handoff, flowTools, orders, reminders } = setup();
    handoff.routeFor.mockResolvedValue('queued');

    await service.handle(
      parseWebhook(
        webhookPayload({
          messages: [
            {
              from: '5586999991234',
              id: 'wamid.Q5',
              timestamp: '1760000000',
              type: 'image',
              image: { id: 'media-1' },
            },
          ],
        }),
      ),
    );

    expect(whatsapp.sent).toHaveLength(1);
    expect(JSON.stringify(whatsapp.sent[0].body)).toContain(msg.handoffQueued);
    expect(runFlowMock).not.toHaveBeenCalled();
    expect(flowTools.forPhone).not.toHaveBeenCalled();
    expect(orders.size).toBe(0);
    expect(reminders.size).toBe(0);
  });

  it('todo aviso de fila oferece o botão de voltar ao pedido', async () => {
    const { service, whatsapp, handoff } = setup();
    handoff.routeFor.mockResolvedValue('queued');
    handoff.registerQueueReply.mockResolvedValueOnce(1).mockResolvedValueOnce(2);

    await service.handle(parseWebhook(textWebhook('alô', 'wamid.QB1')));
    await service.handle(parseWebhook(textWebhook('alô de novo', 'wamid.QB2')));
    await service.handle(parseWebhook(textWebhook('quero um atendente', 'wamid.QB3')));

    expect(whatsapp.sent).toHaveLength(3);
    for (const [index, body] of [
      msg.handoffQueued,
      msg.handoffQueuedAgain,
      msg.handoffAlreadyQueued,
    ].entries()) {
      expect(whatsapp.sent[index].body).toMatchObject({
        type: 'interactive',
        interactive: {
          body: { text: `${body} ${msg.queueExitHint}` },
          action: {
            buttons: [{ reply: { id: QUEUE_LEAVE_CHOICE, title: 'Voltar ao pedido' } }],
          },
        },
      });
    }
  });

  it('fila que não pode ser deixada (venda incerta, cancelamento, emergência) responde só texto', async () => {
    const { service, whatsapp, handoff } = setup();
    handoff.routeFor.mockResolvedValue('queued');
    handoff.canLeaveQueue.mockResolvedValue(false);

    await service.handle(parseWebhook(textWebhook('alô', 'wamid.QB4')));

    expect(whatsapp.sent[0]).toMatchObject({ type: 'text' });
    expect(JSON.stringify(whatsapp.sent[0].body)).toContain(msg.handoffQueued);
    expect(JSON.stringify(whatsapp.sent[0].body)).not.toContain(msg.queueExitHint);
  });

  it('falha ao consultar se pode sair responde só texto e não derruba a fila', async () => {
    const { service, whatsapp, handoff, logger } = setup();
    handoff.routeFor.mockResolvedValue('queued');
    handoff.canLeaveQueue.mockRejectedValueOnce(new Error('redis fora'));

    await service.handle(parseWebhook(textWebhook('alô', 'wamid.QB5')));

    expect(whatsapp.sent[0]).toMatchObject({ type: 'text' });
    expect(logger.warn).toHaveBeenCalled();
  });

  it('botão de resposta na fila não chama fluxo, ferramentas nem pedido', async () => {
    const { service, whatsapp, handoff, repository, flowTools, orders, reminders, mirror } =
      setup();
    handoff.routeFor.mockResolvedValue('queued');

    await service.handle(
      parseWebhook(
        webhookPayload({
          messages: [
            {
              from: '5586999991234',
              id: 'wamid.Q6',
              timestamp: '1760000000',
              type: 'interactive',
              interactive: {
                type: 'button_reply',
                button_reply: { id: 'product:1', title: 'P13' },
              },
            },
          ],
        }),
      ),
    );

    expect(whatsapp.sent).toHaveLength(1);
    expect(JSON.stringify(whatsapp.sent[0].body)).toContain(msg.handoffQueued);
    expect(runFlowMock).not.toHaveBeenCalled();
    expect(flowTools.forPhone).not.toHaveBeenCalled();
    expect(repository.loadOrder).not.toHaveBeenCalled();
    expect(orders.size).toBe(0);
    expect(reminders.size).toBe(0);
    expect(mirror.forwardToAgent).not.toHaveBeenCalled();
  });
});

describe('ConversationService atendente', () => {
  it('rota agent: repassa ao atendente sem fluxo, pedido, lembrete nem resposta', async () => {
    const { service, repository, whatsapp, handoff, logger, orders, reminders, mirror } = setup();
    handoff.routeFor.mockResolvedValueOnce('agent');

    await service.handle(parseWebhook(textWebhook('preciso de ajuda', 'wamid.A1')));

    expect(whatsapp.read).toEqual(['wamid.A1']);
    expect(mirror.forwardToAgent).toHaveBeenCalledWith('5586999991234', {
      type: 'text',
      text: 'preciso de ajuda',
    });
    expect(runFlowMock).not.toHaveBeenCalled();
    expect(whatsapp.sent).toEqual([]);
    expect(orders.size).toBe(0);
    expect(repository.clearOrder).not.toHaveBeenCalled();
    expect(reminders.size).toBe(0);
    expect(mirror.recordTurn).not.toHaveBeenCalled();
    expect(JSON.stringify(logger.info.mock.calls)).not.toContain('preciso de ajuda');
  });

  it('rota agent com vazamento envia a instrução de segurança e marca urgente', async () => {
    const { service, whatsapp, handoff, repository, logger, mirror } = setup();
    handoff.routeFor.mockResolvedValueOnce('agent');

    await service.handle(parseWebhook(textWebhook('tem cheiro de gás aqui', 'wamid.E1')));

    expect(repository.claimEmergencyNotice).toHaveBeenCalledWith('5586999991234');
    expect(whatsapp.sent).toHaveLength(1);
    expect(whatsapp.sent[0]).toMatchObject({ type: 'text', to: '5586999991234' });
    expect(JSON.stringify(whatsapp.sent[0].body)).toContain(msg.emergency);
    expect(mirror.mirrorOutgoing).toHaveBeenCalledWith('5586999991234', [msg.emergency]);
    expect(mirror.forwardToAgent).toHaveBeenCalledWith('5586999991234', {
      type: 'text',
      text: 'tem cheiro de gás aqui',
    });
    expect(handoff.flagEmergency).toHaveBeenCalledWith('5586999991234');
    expect(mirror.recordTurn).not.toHaveBeenCalled();
    expect(runFlowMock).not.toHaveBeenCalled();
    expect(JSON.stringify(logger.info.mock.calls)).not.toContain('cheiro');
  });

  it('rota agent com vazamento repetido em 10 min não repete a instrução', async () => {
    const { service, whatsapp, handoff, repository, mirror } = setup();
    handoff.routeFor.mockResolvedValue('agent');
    repository.claimEmergencyNotice.mockResolvedValueOnce(true).mockResolvedValueOnce(false);

    await service.handle(parseWebhook(textWebhook('tem cheiro de gás aqui', 'wamid.E3')));
    await service.handle(parseWebhook(textWebhook('socorro, vazando gás', 'wamid.E4')));

    expect(whatsapp.sent).toHaveLength(1);
    expect(mirror.mirrorOutgoing).toHaveBeenCalledOnce();
    expect(mirror.forwardToAgent).toHaveBeenCalledTimes(2);
    expect(handoff.flagEmergency).toHaveBeenCalledTimes(2);
  });

  it('rota agent: falha do WhatsApp na instrução não impede repasse, nota e prioridade', async () => {
    const whatsapp = new FakeWhatsappClient();
    vi.spyOn(whatsapp, 'sendText').mockRejectedValue(new WhatsappRejectedError('recusado'));
    const { service, handoff, mirror } = setup(whatsapp);
    handoff.routeFor.mockResolvedValueOnce('agent');

    await service.handle(parseWebhook(textWebhook('tem cheiro de gás aqui', 'wamid.E5')));

    expect(mirror.forwardToAgent).toHaveBeenCalledOnce();
    expect(handoff.flagEmergency).toHaveBeenCalledOnce();
  });

  it('rota agent: envio da instrução falhando libera a chave, não espelha e segue o repasse', async () => {
    const whatsapp = new FakeWhatsappClient();
    vi.spyOn(whatsapp, 'sendText').mockRejectedValue(new WhatsappRejectedError('recusado'));
    const { service, handoff, repository, mirror } = setup(whatsapp);
    handoff.routeFor.mockResolvedValueOnce('agent');

    await service.handle(parseWebhook(textWebhook('tem cheiro de gás aqui', 'wamid.E8')));

    expect(repository.releaseEmergencyNotice).toHaveBeenCalledWith('5586999991234');
    expect(mirror.mirrorOutgoing).not.toHaveBeenCalled();
    expect(mirror.forwardToAgent).toHaveBeenCalledOnce();
    expect(handoff.flagEmergency).toHaveBeenCalledOnce();
  });

  it('rota agent: emergência seguinte após falha no envio tenta a instrução de novo', async () => {
    const whatsapp = new FakeWhatsappClient();
    const sendText = vi
      .spyOn(whatsapp, 'sendText')
      .mockRejectedValueOnce(new WhatsappRejectedError('recusado'));
    const { service, handoff, repository, mirror } = setup(whatsapp);
    const held = new Set<string>();
    repository.claimEmergencyNotice.mockImplementation(async (phone: string) => {
      if (held.has(phone)) return false;
      held.add(phone);
      return true;
    });
    repository.releaseEmergencyNotice.mockImplementation(async (phone: string) => {
      held.delete(phone);
    });
    handoff.routeFor.mockResolvedValue('agent');

    await service.handle(parseWebhook(textWebhook('tem cheiro de gás aqui', 'wamid.E9')));
    await service.handle(parseWebhook(textWebhook('socorro, vazando gás', 'wamid.E10')));

    expect(sendText).toHaveBeenCalledTimes(2);
    expect(whatsapp.sent).toHaveLength(1);
    expect(mirror.mirrorOutgoing).toHaveBeenCalledOnce();
  });

  it('rota agent: falha ao espelhar a instrução no ticket é logada e não impede o resto', async () => {
    const { service, handoff, logger, mirror } = setup();
    handoff.routeFor.mockResolvedValueOnce('agent');
    mirror.mirrorOutgoing.mockRejectedValueOnce(new Error('chatwoot fora'));

    await service.handle(parseWebhook(textWebhook('tem cheiro de gás aqui', 'wamid.E6')));

    expect(logger.warn).toHaveBeenCalled();
    expect(mirror.forwardToAgent).toHaveBeenCalledOnce();
    expect(handoff.flagEmergency).toHaveBeenCalledOnce();
  });

  it('rota agent com texto comum não deixa nota de emergência', async () => {
    const { service, handoff, mirror } = setup();
    handoff.routeFor.mockResolvedValueOnce('agent');

    await service.handle(parseWebhook(textWebhook('pode ser amanhã?', 'wamid.E2')));

    expect(mirror.forwardToAgent).toHaveBeenCalledOnce();
    expect(handoff.flagEmergency).not.toHaveBeenCalled();
  });

  it('rota agent sem emergência continua sem resposta do bot', async () => {
    const { service, whatsapp, handoff, repository, mirror } = setup();
    handoff.routeFor.mockResolvedValueOnce('agent');

    await service.handle(parseWebhook(textWebhook('pode ser amanhã?', 'wamid.E7')));

    expect(whatsapp.sent).toEqual([]);
    expect(repository.claimEmergencyNotice).not.toHaveBeenCalled();
    expect(mirror.mirrorOutgoing).not.toHaveBeenCalled();
  });

  it('flagEmergency rejeitando é logado e não lança', async () => {
    const { service, whatsapp, handoff, logger, mirror } = setup();
    handoff.routeFor.mockResolvedValueOnce('agent');
    handoff.flagEmergency.mockRejectedValueOnce(new Error('desk fora'));

    await expect(
      service.handle(parseWebhook(textWebhook('o botijão tá vazando', 'wamid.E3'))),
    ).resolves.toBeUndefined();

    expect(mirror.forwardToAgent).toHaveBeenCalledOnce();
    expect(whatsapp.sent).toHaveLength(1);
    expect(logger.warn).toHaveBeenCalled();
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('registra desk_forward_failed só quando o repasse da mensagem falha', async () => {
    const { service, handoff, mirror, events } = setup();
    handoff.routeFor.mockResolvedValue('agent');
    mirror.forwardToAgent.mockResolvedValueOnce('failed');
    mirror.forwardToAgent.mockResolvedValueOnce('delivered');
    mirror.forwardToAgent.mockResolvedValueOnce('no_active_conversation');
    mirror.forwardToAgent.mockResolvedValueOnce('desk_disabled');

    for (const id of ['F1', 'F2', 'F3', 'F4']) {
      await service.handle(parseWebhook(textWebhook('oi', `wamid.${id}`)));
    }

    const failed = events.record.mock.calls.filter(
      ([event]) => event.name === 'desk_forward_failed',
    );
    expect(failed).toEqual([[{ name: 'desk_forward_failed', reason: 'message' }]]);
  });

  it('registra desk_forward_failed quando o aviso de emergência falha', async () => {
    const { service, handoff, events } = setup();
    handoff.routeFor.mockResolvedValue('agent');
    handoff.flagEmergency.mockResolvedValueOnce('failed');
    handoff.flagEmergency.mockResolvedValueOnce('delivered');
    handoff.flagEmergency.mockResolvedValueOnce('no_active_conversation');
    handoff.flagEmergency.mockResolvedValueOnce('desk_disabled');

    for (const id of ['G1', 'G2', 'G3', 'G4']) {
      await service.handle(parseWebhook(textWebhook('tem cheiro de gás aqui', `wamid.${id}`)));
    }

    const failed = events.record.mock.calls.filter(
      ([event]) => event.name === 'desk_forward_failed',
    );
    expect(failed).toEqual([[{ name: 'desk_forward_failed', reason: 'emergency' }]]);
  });

  it('emergência avisada ao atendente loga o sucesso', async () => {
    const { service, handoff, logger } = setup();
    handoff.routeFor.mockResolvedValueOnce('agent');

    await service.handle(parseWebhook(textWebhook('tem cheiro de gás aqui', 'wamid.EA1')));

    expect(logger.info).toHaveBeenCalledWith(expect.anything(), 'Emergência avisada ao atendente');
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('emergência que não chegou ao atendente não loga sucesso e avisa a falha', async () => {
    const { service, whatsapp, handoff, logger } = setup();
    handoff.routeFor.mockResolvedValueOnce('agent');
    handoff.flagEmergency.mockResolvedValueOnce('failed');

    await service.handle(parseWebhook(textWebhook('tem cheiro de gás aqui', 'wamid.EA2')));

    expect(logger.info).not.toHaveBeenCalledWith(
      expect.anything(),
      'Emergência avisada ao atendente',
    );
    expect(logger.warn).toHaveBeenCalledWith(
      expect.anything(),
      'Emergência não chegou ao atendente',
    );
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('5586999991234');
    expect(whatsapp.sent).toHaveLength(1);
    expect(JSON.stringify(whatsapp.sent[0].body)).toContain(msg.emergency);
  });

  it('emergência sem conversa ativa ou com atendimento desligado não loga sucesso', async () => {
    const { service, handoff, logger } = setup();
    handoff.routeFor.mockResolvedValue('agent');
    handoff.flagEmergency.mockResolvedValueOnce('no_active_conversation');
    handoff.flagEmergency.mockResolvedValueOnce('desk_disabled');

    await service.handle(parseWebhook(textWebhook('tem cheiro de gás aqui', 'wamid.EA3')));
    await service.handle(parseWebhook(textWebhook('socorro, vazando gás', 'wamid.EA4')));

    expect(logger.info).not.toHaveBeenCalledWith(
      expect.anything(),
      'Emergência avisada ao atendente',
    );
    expect(logger.warn).toHaveBeenCalledWith(
      expect.anything(),
      'Emergência não avisada: sem conversa ativa no atendimento',
    );
    expect(logger.warn).toHaveBeenCalledWith(
      expect.anything(),
      'Emergência não avisada: atendimento desligado',
    );
  });

  it('emergência na fila com aviso falho ainda entrega a instrução de segurança ao cliente', async () => {
    const { service, whatsapp, handoff, logger } = setup();
    handoff.routeFor.mockResolvedValueOnce('queued');
    handoff.flagEmergency.mockResolvedValueOnce('failed');

    await service.handle(parseWebhook(textWebhook('tem cheiro de gás aqui', 'wamid.EA5')));

    expect(whatsapp.sent).toHaveLength(2);
    expect(JSON.stringify(whatsapp.sent[0].body)).toContain(msg.emergency);
    expect(logger.info).not.toHaveBeenCalledWith(
      expect.anything(),
      'Emergência avisada ao atendente',
    );
    expect(logger.warn).toHaveBeenCalledWith(
      expect.anything(),
      'Emergência não chegou ao atendente',
    );
  });

  it('repasse entregue loga o sucesso', async () => {
    const { service, handoff, logger } = setup();
    handoff.routeFor.mockResolvedValueOnce('agent');

    await service.handle(parseWebhook(textWebhook('oi', 'wamid.A3')));

    expect(logger.info).toHaveBeenCalledWith(expect.anything(), 'Mensagem repassada ao atendente');
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('repasse que falhou não loga sucesso e registra a falha', async () => {
    const { service, handoff, logger, mirror } = setup();
    handoff.routeFor.mockResolvedValueOnce('agent');
    mirror.forwardToAgent.mockResolvedValueOnce('failed');

    await service.handle(parseWebhook(textWebhook('oi', 'wamid.A4')));

    expect(logger.info).not.toHaveBeenCalledWith(
      expect.anything(),
      'Mensagem repassada ao atendente',
    );
    expect(logger.warn).toHaveBeenCalledWith(
      expect.anything(),
      'Mensagem do cliente não chegou ao atendente',
    );
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('5586999991234');
  });

  it('repasse sem conversa ativa ou com atendimento desligado não loga sucesso', async () => {
    const { service, handoff, logger, mirror } = setup();
    handoff.routeFor.mockResolvedValue('agent');
    mirror.forwardToAgent.mockResolvedValueOnce('no_active_conversation');
    mirror.forwardToAgent.mockResolvedValueOnce('desk_disabled');

    await service.handle(parseWebhook(textWebhook('oi', 'wamid.A5')));
    await service.handle(parseWebhook(textWebhook('oi', 'wamid.A6')));

    expect(logger.info).not.toHaveBeenCalledWith(
      expect.anything(),
      'Mensagem repassada ao atendente',
    );
    expect(logger.warn).toHaveBeenCalledWith(
      expect.anything(),
      'Mensagem do cliente não repassada: sem conversa ativa no atendimento',
    );
    expect(logger.warn).toHaveBeenCalledWith(
      expect.anything(),
      'Mensagem do cliente não repassada: atendimento desligado',
    );
  });

  it('forwardToAgent rejeitando é logado e não lança', async () => {
    const { service, handoff, logger, mirror } = setup();
    handoff.routeFor.mockResolvedValueOnce('agent');
    mirror.forwardToAgent.mockRejectedValueOnce(new Error('desk fora'));

    await expect(
      service.handle(parseWebhook(textWebhook('oi', 'wamid.A2'))),
    ).resolves.toBeUndefined();

    expect(logger.warn).toHaveBeenCalled();
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('turno normal: recordTurn roda depois do envio, com ciclo novo e respostas em texto', async () => {
    const { service, whatsapp, mirror } = setup();
    let sentWhenRecorded = -1;
    mirror.recordTurn.mockImplementationOnce(async () => {
      sentWhenRecorded = whatsapp.sent.length;
    });

    await service.handle(parseWebhook(textWebhook('oi', 'wamid.A3')));

    expect(sentWhenRecorded).toBe(1);
    expect(mirror.recordTurn).toHaveBeenCalledWith({
      phone: '5586999991234',
      name: expect.anything(),
      inbound: { type: 'text', text: 'oi' },
      sensitive: false,
      botMessages: ['olá'],
      newCycle: true,
      ended: false,
      saleId: undefined,
    });
  });

  it('pedido em askCpf marca o turno como sensível e não é ciclo novo', async () => {
    const { service, repository, mirror } = setup();
    repository.loadOrder.mockResolvedValueOnce({ step: 'askCpf', customer: {} });

    await service.handle(parseWebhook(textWebhook('12345678909', 'wamid.A4')));

    expect(mirror.recordTurn).toHaveBeenCalledWith(
      expect.objectContaining({ sensitive: true, newCycle: false }),
    );
  });

  it.each(CPF_STEPS)('pedido em %s marca o turno como sensível', async step => {
    const { service, repository, mirror } = setup();
    repository.loadOrder.mockResolvedValueOnce({ step, customer: {} } as OrderState);

    await service.handle(parseWebhook(textWebhook('123', 'wamid.CPF')));

    expect(mirror.recordTurn).toHaveBeenCalledWith(expect.objectContaining({ sensitive: true }));
  });

  it('nome digitado em askName é espelhado normalmente', async () => {
    const { service, repository, mirror } = setup();
    repository.loadOrder.mockResolvedValueOnce({ step: 'askName', customer: {} });
    runFlowMock.mockResolvedValueOnce({
      state: { step: 'askCpf', customer: { name: 'Joana Lima' } },
      replies: [text('Qual o seu CPF?')],
    });

    await service.handle(parseWebhook(textWebhook('Joana Lima', 'wamid.NAME')));

    expect(mirror.recordTurn).toHaveBeenCalledWith(
      expect.objectContaining({
        inbound: { type: 'text', text: 'Joana Lima' },
        sensitive: false,
      }),
    );
  });

  it.each(['123', '123.456.789-09'])(
    'só dígitos sem pedido em andamento marcam o turno como sensível (%s)',
    async digits => {
      const { service, mirror } = setup();

      await service.handle(parseWebhook(textWebhook(digits, `wamid.D${digits}`)));

      expect(mirror.recordTurn).toHaveBeenCalledWith(expect.objectContaining({ sensitive: true }));
    },
  );

  it('texto comum sem pedido em andamento não é sensível', async () => {
    const { service, mirror } = setup();

    await service.handle(parseWebhook(textWebhook('quero 2 botijões', 'wamid.D2')));

    expect(mirror.recordTurn).toHaveBeenCalledWith(expect.objectContaining({ sensitive: false }));
  });

  it('fim do pedido e venda seguem para o espelho', async () => {
    const { service, mirror } = setup();
    runFlowMock.mockResolvedValueOnce({ state: null, replies: [text('ok')], saleId: 9 });

    await service.handle(parseWebhook(textWebhook('confirmar', 'wamid.A5')));

    expect(mirror.recordTurn).toHaveBeenCalledWith(
      expect.objectContaining({ ended: true, saleId: 9 }),
    );
  });

  it('recordTurn rejeitando não impede o envio nem lança', async () => {
    const { service, whatsapp, logger, mirror } = setup();
    mirror.recordTurn.mockRejectedValueOnce(new Error('desk fora'));

    await expect(
      service.handle(parseWebhook(textWebhook('oi', 'wamid.A6'))),
    ).resolves.toBeUndefined();

    expect(whatsapp.sent).toHaveLength(1);
    expect(logger.warn).toHaveBeenCalled();
  });
});

describe('ConversationService métricas', () => {
  it('registra turno e mantém o ciclo entre mensagens', async () => {
    const { service, repository, events, orders } = setup();
    await service.handle(parseWebhook(textWebhook('oi', 'metric.1')));
    const state = orders.get('5586999991234') as OrderState;
    expect(state.cycleId).toMatch(/^[0-9a-f-]{36}$/);
    expect(events.record).toHaveBeenCalledWith({
      name: 'turn',
      cycleId: state.cycleId,
      prevStep: undefined,
      step: 'askName',
      durationMs: expect.any(Number),
    });
    repository.loadOrder.mockResolvedValueOnce(state);
    await service.handle(parseWebhook(textWebhook('oi', 'metric.2')));
    expect(events.record).toHaveBeenLastCalledWith(
      expect.objectContaining({ cycleId: state.cycleId, prevStep: 'askName', step: 'askName' }),
    );
    repository.loadOrder.mockResolvedValueOnce(null);
    await service.handle(parseWebhook(textWebhook('oi', 'metric.3')));
    expect(events.record.mock.calls[2][0].cycleId).not.toBe(state.cycleId);
  });

  it('registra emergência na rota humana', async () => {
    const { service, events, handoff } = setup();
    handoff.routeFor.mockResolvedValueOnce('agent');
    await service.handle(parseWebhook(textWebhook('está vazando gás', 'metric.emergency')));
    expect(events.record).toHaveBeenCalledWith({ name: 'emergency', reason: 'agent_route' });
  });
});

describe('ConversationService nova tentativa de envio', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function handleWithTimers(service: ConversationService, id: string, body = 'oi') {
    const done = service.handle(parseWebhook(textWebhook(body, id)));
    await vi.runAllTimersAsync();
    await done;
  }

  const replyFailed = (events: { record: ReturnType<typeof vi.fn> }) =>
    events.record.mock.calls.map(([event]) => event).filter(event => event.name === 'reply_failed');

  it.each([
    ['5xx', new WhatsappUnavailableError('instável', 503)],
    ['429', new WhatsappRateLimitedError('limite', 429)],
    ['timeout', new WhatsappUnknownOutcomeError('expirou')],
  ])('repete uma vez o envio que falha por erro transitório (%s)', async (_label, error) => {
    const whatsapp = new FakeWhatsappClient();
    const send = vi.spyOn(whatsapp, 'sendText').mockRejectedValueOnce(error);
    const { service, logger, events } = setup(whatsapp);

    await handleWithTimers(service, 'wamid.R1');

    expect(send).toHaveBeenCalledTimes(2);
    expect(whatsapp.sent).toHaveLength(1);
    expect(logger.error).not.toHaveBeenCalled();
    expect(replyFailed(events)).toEqual([]);
  });

  it('espera um intervalo curto antes de repetir', async () => {
    const whatsapp = new FakeWhatsappClient();
    const send = vi
      .spyOn(whatsapp, 'sendText')
      .mockRejectedValueOnce(new WhatsappUnavailableError('instável', 503));
    const { service } = setup(whatsapp);

    const done = service.handle(parseWebhook(textWebhook('oi', 'wamid.R2')));
    await vi.advanceTimersByTimeAsync(0);
    expect(send).toHaveBeenCalledTimes(1);
    await vi.runAllTimersAsync();
    await done;
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('segunda falha transitória registra reply_failed sem texto nem telefone', async () => {
    const whatsapp = new FakeWhatsappClient();
    const send = vi
      .spyOn(whatsapp, 'sendText')
      .mockRejectedValue(new WhatsappUnavailableError('instável', 503));
    const { service, logger, events, repository, orders } = setup(whatsapp);

    await handleWithTimers(service, 'wamid.R3');

    expect(send).toHaveBeenCalledTimes(2);
    const cycleId = orders.get('5586999991234')?.cycleId;
    expect(replyFailed(events)).toEqual([
      { name: 'reply_failed', cycleId, reason: 'unavailable', amount: 2 },
    ]);
    expect(JSON.stringify(events.record.mock.calls)).not.toContain('olá');
    expect(JSON.stringify(events.record.mock.calls)).not.toContain('5586999991234');
    expect(logger.error).toHaveBeenCalledOnce();
    expect(repository.saveSaleNotice).not.toHaveBeenCalled();
  });

  it('erro definitivo não repete o envio', async () => {
    const whatsapp = new FakeWhatsappClient();
    const send = vi
      .spyOn(whatsapp, 'sendText')
      .mockRejectedValue(new WhatsappRejectedError('fora da janela', 400, 131047));
    const { service, events } = setup(whatsapp);

    await handleWithTimers(service, 'wamid.R4');

    expect(send).toHaveBeenCalledOnce();
    expect(replyFailed(events)).toEqual([
      expect.objectContaining({ name: 'reply_failed', reason: 'rejected', amount: 1 }),
    ]);
  });

  it('para na resposta que falhou e não envia as seguintes', async () => {
    const whatsapp = new FakeWhatsappClient();
    const send = vi
      .spyOn(whatsapp, 'sendText')
      .mockRejectedValue(new WhatsappRejectedError('inválida', 400, 100));
    const { service } = setup(whatsapp);
    runFlowMock.mockResolvedValueOnce({
      state: { step: 'askName', customer: {} },
      replies: [text('um'), text('dois')],
    });

    await handleWithTimers(service, 'wamid.R5');

    expect(send).toHaveBeenCalledOnce();
  });

  it('venda criada com envio perdido entrega o número na próxima mensagem', async () => {
    const whatsapp = new FakeWhatsappClient();
    const sendText = whatsapp.sendText.bind(whatsapp);
    vi.spyOn(whatsapp, 'sendText')
      .mockRejectedValueOnce(new WhatsappUnavailableError('instável', 503))
      .mockRejectedValueOnce(new WhatsappUnavailableError('instável', 503))
      .mockImplementation(sendText);
    const { service, repository, events } = setup(whatsapp);
    const sale = { state: null, replies: [text('Pedido nº 55 confirmado')], saleId: 55 };
    runFlowMock.mockResolvedValueOnce(sale);

    await handleWithTimers(service, 'wamid.V10', 'confirmar');

    expect(whatsapp.sent).toEqual([]);
    expect(repository.saveSaleNotice).toHaveBeenCalledWith('5586999991234', {
      saleId: 55,
      replies: sale.replies,
    });
    expect(replyFailed(events)).toEqual([
      expect.objectContaining({ reason: 'unavailable', amount: 2 }),
    ]);

    await handleWithTimers(service, 'wamid.V11', 'oi');

    expect(whatsapp.sent.map(message => JSON.stringify(message.body))).toEqual([
      expect.stringContaining('Pedido nº 55 confirmado'),
      expect.stringContaining('olá'),
    ]);
    expect(repository.clearSaleNotice).toHaveBeenCalledWith('5586999991234');

    await handleWithTimers(service, 'wamid.V12', 'oi');

    expect(whatsapp.sent).toHaveLength(3);
    expect(JSON.stringify(whatsapp.sent[2].body)).toContain('olá');
  });

  it('aviso pendente que falha de novo continua guardado', async () => {
    const whatsapp = new FakeWhatsappClient();
    const sendText = whatsapp.sendText.bind(whatsapp);
    const send = vi
      .spyOn(whatsapp, 'sendText')
      .mockRejectedValueOnce(new WhatsappRejectedError('fora da janela', 400, 131047))
      .mockRejectedValueOnce(new WhatsappRejectedError('fora da janela', 400, 131047))
      .mockImplementation(sendText);
    const { service, repository } = setup(whatsapp);
    runFlowMock.mockResolvedValueOnce({
      state: null,
      replies: [text('Pedido nº 56 confirmado')],
      saleId: 56,
    });

    await handleWithTimers(service, 'wamid.V20', 'confirmar');
    await handleWithTimers(service, 'wamid.V21', 'oi');

    expect(send).toHaveBeenCalledTimes(3);
    expect(repository.clearSaleNotice).not.toHaveBeenCalled();
    expect(repository.saveSaleNotice).toHaveBeenCalledOnce();

    await handleWithTimers(service, 'wamid.V22', 'oi');

    expect(JSON.stringify(whatsapp.sent[0].body)).toContain('olá');
    expect(JSON.stringify(whatsapp.sent[1].body)).toContain('Pedido nº 56 confirmado');
    expect(repository.clearSaleNotice).toHaveBeenCalledOnce();
  });

  it('erro definitivo que não é a janela de 24 h não guarda o aviso da venda', async () => {
    const whatsapp = new FakeWhatsappClient();
    vi.spyOn(whatsapp, 'sendText').mockRejectedValue(
      new WhatsappRejectedError('inválida', 400, 100),
    );
    const { service, repository } = setup(whatsapp);
    runFlowMock.mockResolvedValueOnce({
      state: null,
      replies: [text('Pedido nº 57 confirmado')],
      saleId: 57,
    });

    await handleWithTimers(service, 'wamid.V40', 'confirmar');

    expect(await repository.loadSaleNotice('5586999991234')).toBeNull();
  });

  it('aviso pendente entregue vai para o espelho do Chatwoot junto com o turno', async () => {
    const { service, repository, whatsapp, mirror } = setup();
    await repository.saveSaleNotice('5586999991234', {
      saleId: 58,
      replies: [text('Pedido nº 58 confirmado')],
    });

    await handleWithTimers(service, 'wamid.V41', 'oi');

    expect(JSON.stringify(whatsapp.sent[0].body)).toContain('Pedido nº 58 confirmado');
    expect(mirror.mirrorOutgoing).not.toHaveBeenCalled();
    expect(mirror.recordTurn).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        newCycle: true,
        botMessages: ['Pedido nº 58 confirmado', 'olá'],
      }),
    );
  });

  it('aviso pendente entregue no aceno depois da venda abre o espelho com o aviso', async () => {
    const { service, repository, whatsapp, mirror } = setup();
    repository.hasRecentSale.mockResolvedValueOnce(true);
    await repository.saveSaleNotice('5586999991234', {
      saleId: 63,
      replies: [text('Pedido nº 63 confirmado')],
    });

    await handleWithTimers(service, 'wamid.V44', 'ok');

    expect(whatsapp.sent.map(message => JSON.stringify(message.body))).toEqual([
      expect.stringContaining('Pedido nº 63 confirmado'),
      expect.stringContaining(msg.saleAck),
    ]);
    expect(mirror.mirrorOutgoing).not.toHaveBeenCalled();
    expect(mirror.recordTurn).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        newCycle: true,
        ended: true,
        botMessages: ['Pedido nº 63 confirmado', msg.saleAck],
      }),
    );
    expect(await repository.loadSaleNotice('5586999991234')).toBeNull();
  });

  it('aviso pendente que não sai não vai para o espelho', async () => {
    const whatsapp = new FakeWhatsappClient();
    const sendText = whatsapp.sendText.bind(whatsapp);
    vi.spyOn(whatsapp, 'sendText')
      .mockRejectedValueOnce(new WhatsappRejectedError('fora da janela', 400, 131047))
      .mockImplementation(sendText);
    const { service, repository, mirror } = setup(whatsapp);
    await repository.saveSaleNotice('5586999991234', {
      saleId: 64,
      replies: [text('Pedido nº 64 confirmado')],
    });

    await handleWithTimers(service, 'wamid.V45', 'oi');

    expect(mirror.recordTurn).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ botMessages: ['olá'] }),
    );
    expect(await repository.loadSaleNotice('5586999991234')).toMatchObject({ saleId: 64 });
  });

  it('rota queued: entrega o aviso ao cliente antes da espera, espelha e não grava nota', async () => {
    const { service, repository, whatsapp, handoff, mirror } = setup();
    handoff.routeFor.mockResolvedValue('queued');
    await repository.saveSaleNotice('5586999991234', {
      saleId: 59,
      replies: [text('Pedido nº 59 confirmado')],
    });

    await handleWithTimers(service, 'wamid.V42', 'oi');

    expect(whatsapp.sent.map(message => JSON.stringify(message.body))).toEqual([
      expect.stringContaining('Pedido nº 59 confirmado'),
      expect.stringContaining(msg.handoffQueued),
    ]);
    expect(handoff.notePendingSale).not.toHaveBeenCalled();
    expect(runFlowMock).not.toHaveBeenCalled();
    expect(mirror.mirrorOutgoing).not.toHaveBeenCalled();
    expect(mirror.recordTurn).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        botMessages: ['Pedido nº 59 confirmado', replyText(queueNotice(msg.handoffQueued))],
      }),
    );
    expect(await repository.loadSaleNotice('5586999991234')).toBeNull();

    await handleWithTimers(service, 'wamid.V46', 'oi');

    expect(JSON.stringify(whatsapp.sent.slice(2))).not.toContain('Pedido nº 59');
  });

  it('rota queued: aviso que não sai continua guardado e não vira nota', async () => {
    const whatsapp = new FakeWhatsappClient();
    const sendText = whatsapp.sendText.bind(whatsapp);
    vi.spyOn(whatsapp, 'sendText')
      .mockRejectedValueOnce(new WhatsappRejectedError('fora da janela', 400, 131047))
      .mockImplementation(sendText);
    const { service, repository, handoff } = setup(whatsapp);
    handoff.routeFor.mockResolvedValue('queued');
    await repository.saveSaleNotice('5586999991234', {
      saleId: 65,
      replies: [text('Pedido nº 65 confirmado')],
    });

    await handleWithTimers(service, 'wamid.V47', 'oi');

    expect(handoff.notePendingSale).not.toHaveBeenCalled();
    expect(await repository.loadSaleNotice('5586999991234')).toMatchObject({ saleId: 65 });
  });

  it('rota queued saindo da fila: aviso, confirmação e fluxo no mesmo espelho', async () => {
    const { service, repository, whatsapp, handoff, mirror } = setup();
    handoff.routeFor.mockResolvedValueOnce('queued');
    runFlowMock.mockResolvedValueOnce({ state: null, replies: [text('menu inicial')] });
    await repository.saveSaleNotice('5586999991234', {
      saleId: 66,
      replies: [text('Pedido nº 66 confirmado')],
    });

    await handleWithTimers(service, 'wamid.V48', 'sair da fila');

    expect(whatsapp.sent.map(message => JSON.stringify(message.body))).toEqual([
      expect.stringContaining('Pedido nº 66 confirmado'),
      expect.stringContaining(msg.leftQueue),
      expect.stringContaining('menu inicial'),
    ]);
    expect(mirror.recordTurn).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        botMessages: ['Pedido nº 66 confirmado', msg.leftQueue, 'menu inicial'],
      }),
    );
    expect(await repository.loadSaleNotice('5586999991234')).toBeNull();
  });

  it('rota queued com emergência: instrução de segurança sai antes do aviso de venda', async () => {
    const { service, repository, whatsapp, handoff, mirror } = setup();
    handoff.routeFor.mockResolvedValue('queued');
    await repository.saveSaleNotice('5586999991234', {
      saleId: 70,
      replies: [text('Pedido nº 70 confirmado')],
    });

    await handleWithTimers(service, 'wamid.V52', 'tem cheiro de gás aqui');

    const sent = whatsapp.sent.map(message => JSON.stringify(message.body));
    expect(sent[0]).toContain(msg.emergency);
    expect(sent.at(-1)).toContain('Pedido nº 70 confirmado');
    expect(handoff.notePendingSale).not.toHaveBeenCalled();
    expect(mirror.recordTurn).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        botMessages: expect.arrayContaining([msg.emergency, 'Pedido nº 70 confirmado']),
      }),
    );
    expect(await repository.loadSaleNotice('5586999991234')).toBeNull();
  });

  it('rota bot com emergência: instrução de segurança sai antes do aviso de venda', async () => {
    const { service, repository, whatsapp, mirror } = setup();
    runFlowMock.mockResolvedValueOnce({ state: null, replies: [text(msg.emergency)] });
    await repository.saveSaleNotice('5586999991234', {
      saleId: 71,
      replies: [text('Pedido nº 71 confirmado')],
    });

    await handleWithTimers(service, 'wamid.V53', 'tem cheiro de gás aqui');

    expect(whatsapp.sent.map(message => JSON.stringify(message.body))).toEqual([
      expect.stringContaining(msg.emergency),
      expect.stringContaining('Pedido nº 71 confirmado'),
    ]);
    expect(mirror.recordTurn).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ botMessages: [msg.emergency, 'Pedido nº 71 confirmado'] }),
    );
    expect(await repository.loadSaleNotice('5586999991234')).toBeNull();
  });

  it('rota agent: aviso pendente não sai e vira nota para o atendente', async () => {
    const { service, repository, whatsapp, handoff, mirror } = setup();
    handoff.routeFor.mockResolvedValue('agent');
    await repository.saveSaleNotice('5586999991234', {
      saleId: 67,
      replies: [text('Pedido nº 67 confirmado')],
    });

    await handleWithTimers(service, 'wamid.V49', 'oi');

    expect(whatsapp.sent).toEqual([]);
    expect(handoff.notePendingSale).toHaveBeenCalledExactlyOnceWith('5586999991234', 67);
    expect(mirror.mirrorOutgoing).not.toHaveBeenCalled();
    expect(mirror.recordTurn).not.toHaveBeenCalled();
    expect(await repository.loadSaleNotice('5586999991234')).toBeNull();
  });

  it('aviso pendente continua guardado se a nota ao atendente não foi gravada', async () => {
    const { service, repository, handoff } = setup();
    handoff.routeFor.mockResolvedValue('agent');
    handoff.notePendingSale.mockResolvedValueOnce(false);
    await repository.saveSaleNotice('5586999991234', {
      saleId: 60,
      replies: [text('Pedido nº 60 confirmado')],
    });

    await handleWithTimers(service, 'wamid.V43', 'oi');

    expect(await repository.loadSaleNotice('5586999991234')).toMatchObject({ saleId: 60 });
  });

  it('falha ao ler o aviso pendente não impede o turno', async () => {
    const { service, repository, whatsapp, logger } = setup();
    repository.loadSaleNotice.mockRejectedValueOnce(new Error('ECONNREFUSED'));

    await handleWithTimers(service, 'wamid.V30');

    expect(whatsapp.sent).toHaveLength(1);
    expect(JSON.stringify(whatsapp.sent[0].body)).toContain('olá');
    expect(logger.warn).toHaveBeenCalled();
  });
});

describe('ConversationService sair da fila', () => {
  const leaveButton = (id: string) =>
    webhookPayload({
      messages: [
        {
          from: '5586999991234',
          id,
          timestamp: '1760000000',
          type: 'interactive',
          interactive: {
            type: 'button_reply',
            button_reply: { id: QUEUE_LEAVE_CHOICE, title: 'Voltar ao pedido' },
          },
        },
      ],
    });

  it('o botão tira da fila, confirma e deixa o bot recomeçar no mesmo turno', async () => {
    const { service, whatsapp, handoff, repository } = setup();
    handoff.routeFor.mockResolvedValueOnce('queued');
    runFlowMock.mockResolvedValueOnce({ state: null, replies: [text('menu inicial')] });

    await service.handle(parseWebhook(leaveButton('wamid.L1')));

    expect(handoff.leaveQueue).toHaveBeenCalledExactlyOnceWith('5586999991234');
    expect(runFlowMock).toHaveBeenCalledWith(
      null,
      { phone: '5586999991234', content: { type: 'choice', id: 'order:start' } },
      expect.anything(),
      expect.any(Function),
    );
    expect(whatsapp.sent).toHaveLength(2);
    expect(JSON.stringify(whatsapp.sent[0].body)).toContain(msg.leftQueue);
    expect(JSON.stringify(whatsapp.sent[1].body)).toContain('menu inicial');
    expect(handoff.registerQueueReply).not.toHaveBeenCalled();
    expect(repository.loadOrder).toHaveBeenCalledWith('5586999991234');
  });

  it.each(['voltar', 'Voltar ao pedido', 'sair da fila', 'cancelar atendimento', 'quero pedir'])(
    'a frase "%s" também tira da fila',
    async phrase => {
      const { service, handoff, whatsapp } = setup();
      handoff.routeFor.mockResolvedValueOnce('queued');

      await service.handle(parseWebhook(textWebhook(phrase, 'wamid.L2')));

      expect(handoff.leaveQueue).toHaveBeenCalledOnce();
      expect(JSON.stringify(whatsapp.sent[0].body)).toContain(msg.leftQueue);
      expect(runFlowMock).toHaveBeenCalledOnce();
    },
  );

  it('mantém o pedido em andamento válido: o fluxo recebe o estado salvo', async () => {
    const { service, handoff, repository } = setup();
    handoff.routeFor.mockResolvedValueOnce('queued');
    const held: OrderState = { step: 'choosePayment', customer: { id: 1 }, cycleId: 'c-1' };
    repository.loadOrder.mockResolvedValueOnce(held);

    await service.handle(parseWebhook(leaveButton('wamid.L3')));

    expect(runFlowMock).toHaveBeenCalledWith(
      held,
      expect.objectContaining({ content: { type: 'choice', id: 'order:start' } }),
      expect.anything(),
      expect.any(Function),
    );
  });

  it('espelha a mensagem real do cliente no desk, não a escolha interna', async () => {
    const { service, handoff, mirror } = setup();
    handoff.routeFor.mockResolvedValueOnce('queued');

    await service.handle(parseWebhook(textWebhook('sair da fila', 'wamid.L4')));

    expect(mirror.recordTurn).toHaveBeenCalledWith(
      expect.objectContaining({
        inbound: { type: 'text', text: 'sair da fila' },
        newCycle: true,
        botMessages: expect.arrayContaining([msg.leftQueue]),
      }),
    );
  });

  it.each(['kept', 'not_queued'] as const)(
    'leaveQueue %s mantém o comportamento de espera de hoje',
    async outcome => {
      const { service, handoff, whatsapp } = setup();
      handoff.routeFor.mockResolvedValueOnce('queued');
      handoff.leaveQueue.mockResolvedValueOnce(outcome);

      await service.handle(parseWebhook(textWebhook('sair da fila', 'wamid.L5')));

      expect(whatsapp.sent).toHaveLength(1);
      expect(JSON.stringify(whatsapp.sent[0].body)).toContain(msg.handoffQueued);
      expect(JSON.stringify(whatsapp.sent[0].body)).not.toContain(msg.leftQueue);
      expect(runFlowMock).not.toHaveBeenCalled();
    },
  );

  it('falha ao sair da fila não confirma nada: segue como espera e vai para o log', async () => {
    const { service, handoff, whatsapp, logger } = setup();
    handoff.routeFor.mockResolvedValueOnce('queued');
    handoff.leaveQueue.mockRejectedValueOnce(new Error('redis fora'));

    await service.handle(parseWebhook(textWebhook('sair da fila', 'wamid.L6')));

    expect(JSON.stringify(whatsapp.sent[0].body)).not.toContain(msg.leftQueue);
    expect(JSON.stringify(whatsapp.sent[0].body)).toContain(msg.handoffQueued);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ error: expect.anything() }),
      'Falha ao tirar o cliente da fila',
    );
  });

  it('falha ao ler o pedido depois de sair avisa a instabilidade e não roda o fluxo', async () => {
    const { service, handoff, whatsapp, repository } = setup();
    handoff.routeFor.mockResolvedValueOnce('queued');
    repository.loadOrder.mockRejectedValueOnce(new Error('redis fora'));

    await service.handle(parseWebhook(leaveButton('wamid.L7')));

    expect(runFlowMock).not.toHaveBeenCalled();
    expect(JSON.stringify(whatsapp.sent.at(-1)?.body)).toContain(msg.unavailable);
  });

  it('com atendente ativo a frase segue para o atendente e não sai', async () => {
    const { service, handoff, whatsapp, mirror } = setup();
    handoff.routeFor.mockResolvedValueOnce('agent');

    await service.handle(parseWebhook(textWebhook('sair da fila', 'wamid.L8')));

    expect(handoff.leaveQueue).not.toHaveBeenCalled();
    expect(mirror.forwardToAgent).toHaveBeenCalledOnce();
    expect(whatsapp.sent).toHaveLength(0);
  });

  it('emergência na fila continua com prioridade e não sai da fila', async () => {
    const { service, handoff, whatsapp } = setup();
    handoff.routeFor.mockResolvedValueOnce('queued');

    await service.handle(parseWebhook(textWebhook('tem cheiro de gás aqui', 'wamid.L9')));

    expect(handoff.leaveQueue).not.toHaveBeenCalled();
    expect(JSON.stringify(whatsapp.sent[0].body)).toContain(msg.emergency);
    expect(handoff.flagEmergency).toHaveBeenCalledOnce();
  });
});

describe('ConversationService aceno depois da venda', () => {
  const mediaWebhook = (id: string, type: string, extra: object = {}) =>
    webhookPayload({
      messages: [{ from: '5586999991234', id, timestamp: '1760000000', type, ...extra }],
    });

  it('marca a venda recém-criada para a janela de aceno', async () => {
    const { service, repository } = setup();
    runFlowMock.mockResolvedValueOnce({ state: null, replies: [text('feito')], saleId: 9 });

    await service.handle(parseWebhook(textWebhook('confirmar', 'wamid.R1')));

    expect(repository.markRecentSale).toHaveBeenCalledExactlyOnceWith('5586999991234');
  });

  it('sem venda no turno não marca a janela', async () => {
    const { service, repository } = setup();

    await service.handle(parseWebhook(textWebhook('oi', 'wamid.R2')));

    expect(repository.markRecentSale).not.toHaveBeenCalled();
  });

  it('falha ao marcar a janela não derruba a resposta da venda e vai para o log', async () => {
    const { service, repository, whatsapp, logger } = setup();
    repository.markRecentSale.mockRejectedValueOnce(new Error('redis fora'));
    runFlowMock.mockResolvedValueOnce({ state: null, replies: [text('feito')], saleId: 9 });

    await service.handle(parseWebhook(textWebhook('confirmar', 'wamid.R3')));

    expect(whatsapp.sent).toHaveLength(1);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ error: expect.anything() }),
      'Falha ao marcar a venda recente',
    );
  });

  it.each(['ok', 'blz', 'beleza', 'certo', 'show', 'perfeito', 'top', 'fechou', '👍', '🙏'])(
    '"%s" dentro da janela responde o encerramento e não abre pedido',
    async word => {
      const { service, repository, whatsapp, events, mirror } = setup();
      repository.hasRecentSale.mockResolvedValueOnce(true);

      await service.handle(parseWebhook(textWebhook(word, 'wamid.R4')));

      expect(runFlowMock).not.toHaveBeenCalled();
      expect(repository.saveOrder).not.toHaveBeenCalled();
      expect(repository.scheduleReminder).not.toHaveBeenCalled();
      expect(mirror.recordTurn).toHaveBeenCalledExactlyOnceWith({
        phone: '5586999991234',
        name: expect.anything(),
        inbound: { type: 'text', text: word },
        sensitive: false,
        botMessages: [msg.saleAck],
        newCycle: true,
        ended: true,
        saleId: undefined,
      });
      expect(events.record).toHaveBeenCalledExactlyOnceWith({
        name: 'turn',
        durationMs: expect.any(Number),
      });
      expect(whatsapp.sent).toHaveLength(1);
      expect(whatsapp.sent[0]).toMatchObject({ type: 'text' });
      expect(JSON.stringify(whatsapp.sent[0].body)).toContain(msg.saleAck);
    },
  );

  it.each([
    ['figurinha', 'sticker', { sticker: { id: 'm-1' } }],
    ['reação', 'reaction', { reaction: { message_id: 'wamid.X', emoji: '👍' } }],
  ])(
    '%s dentro da janela responde o encerramento e não abre pedido',
    async (_name, type, extra) => {
      const { service, repository, whatsapp } = setup();
      repository.hasRecentSale.mockResolvedValueOnce(true);

      await service.handle(parseWebhook(mediaWebhook('wamid.R5', type, extra)));

      expect(runFlowMock).not.toHaveBeenCalled();
      expect(JSON.stringify(whatsapp.sent[0].body)).toContain(msg.saleAck);
    },
  );

  it('fora da janela "ok" segue o fluxo de hoje', async () => {
    const { service, repository } = setup();

    await service.handle(parseWebhook(textWebhook('ok', 'wamid.R6')));

    expect(repository.hasRecentSale).toHaveBeenCalledOnce();
    expect(runFlowMock).toHaveBeenCalledOnce();
  });

  it.each(['quero mais um', 'oi quero gás', 'e o preço do gás?', 'ok quero mais um'])(
    '"%s" dentro da janela segue o fluxo normal',
    async word => {
      const { service, repository } = setup();
      repository.hasRecentSale.mockResolvedValue(true);

      await service.handle(parseWebhook(textWebhook(word, 'wamid.R7')));

      expect(runFlowMock).toHaveBeenCalledOnce();
    },
  );

  it('áudio e imagem dentro da janela seguem o fluxo de hoje', async () => {
    const { service, repository } = setup();
    repository.hasRecentSale.mockResolvedValue(true);

    await service.handle(parseWebhook(mediaWebhook('wamid.R8', 'audio', { audio: { id: 'a' } })));

    expect(runFlowMock).toHaveBeenCalledOnce();
  });

  it('no meio de um pedido em andamento "ok" continua indo para o fluxo', async () => {
    const { service, repository } = setup();
    repository.hasRecentSale.mockResolvedValue(true);
    repository.loadOrder.mockResolvedValueOnce({ step: 'askCpf', customer: {} });

    await service.handle(parseWebhook(textWebhook('ok', 'wamid.R9')));

    expect(runFlowMock).toHaveBeenCalledOnce();
    expect(repository.hasRecentSale).not.toHaveBeenCalled();
  });

  it('falha ao ler o marcador cai no fluxo de hoje e vai para o log', async () => {
    const { service, repository, logger } = setup();
    repository.hasRecentSale.mockRejectedValueOnce(new Error('redis fora'));

    await service.handle(parseWebhook(textWebhook('ok', 'wamid.R10')));

    expect(runFlowMock).toHaveBeenCalledOnce();
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ error: expect.anything() }),
      'Falha ao ler a venda recente',
    );
  });

  it('na fila ou com atendente o aceno não é interceptado', async () => {
    const { service, repository, handoff, mirror } = setup();
    repository.hasRecentSale.mockResolvedValue(true);
    handoff.routeFor.mockResolvedValueOnce('agent');

    await service.handle(parseWebhook(textWebhook('ok', 'wamid.R11')));

    expect(mirror.forwardToAgent).toHaveBeenCalledOnce();
    expect(repository.hasRecentSale).not.toHaveBeenCalled();
  });
});

describe('ConversationService pedido expirado', () => {
  const choiceHook = (id: string, choice: string) =>
    webhookPayload({
      messages: [
        {
          from: '5586999991234',
          id,
          timestamp: '1760000000',
          type: 'interactive',
          interactive: { type: 'button_reply', button_reply: { id: choice, title: 'x' } },
        },
      ],
    });

  it.each(['pay:MONEY', 'qty:2', 'summary:confirm:2', 'address:ok', 'change:yes', 'fix:product'])(
    'botão órfão "%s" sem pedido avisa que o anterior expirou e segue o início normal',
    async choice => {
      const { service, whatsapp } = setup();
      runFlowMock.mockResolvedValueOnce({ state: null, replies: [text('menu inicial')] });

      await service.handle(parseWebhook(choiceHook('wamid.X1', choice)));

      expect(whatsapp.sent).toHaveLength(2);
      expect(JSON.stringify(whatsapp.sent[0].body)).toContain(msg.orderExpired);
      expect(JSON.stringify(whatsapp.sent[1].body)).toContain('menu inicial');
    },
  );

  it('botão órfão logo depois de uma venda não diz que expirou', async () => {
    const { service, repository, whatsapp } = setup();
    repository.hasRecentSale.mockResolvedValueOnce(true);
    runFlowMock.mockResolvedValueOnce({ state: null, replies: [text('menu inicial')] });

    await service.handle(parseWebhook(choiceHook('wamid.X2', 'summary:confirm:2')));

    expect(whatsapp.sent).toHaveLength(1);
    expect(JSON.stringify(whatsapp.sent[0].body)).not.toContain(msg.orderExpired);
  });

  it.each(['order:start', 'handoff:request', 'summary:cancel'])(
    'botão global "%s" não ganha o aviso de expirado',
    async choice => {
      const { service, whatsapp } = setup();
      runFlowMock.mockResolvedValueOnce({ state: null, replies: [text('resposta')] });

      await service.handle(parseWebhook(choiceHook('wamid.X3', choice)));

      expect(JSON.stringify(whatsapp.sent.map(sent => sent.body))).not.toContain(msg.orderExpired);
    },
  );

  it('botão com pedido em andamento não ganha o aviso', async () => {
    const { service, repository, whatsapp } = setup();
    repository.loadOrder.mockResolvedValueOnce({ step: 'choosePayment', customer: {} });
    runFlowMock.mockResolvedValueOnce({ state: null, replies: [text('ok')] });

    await service.handle(parseWebhook(choiceHook('wamid.X4', 'pay:PIX')));

    expect(JSON.stringify(whatsapp.sent.map(sent => sent.body))).not.toContain(msg.orderExpired);
  });

  it('texto solto sem pedido não ganha o aviso', async () => {
    const { service, whatsapp } = setup();

    await service.handle(parseWebhook(textWebhook('sim', 'wamid.X5')));

    expect(JSON.stringify(whatsapp.sent.map(sent => sent.body))).not.toContain(msg.orderExpired);
  });
});
