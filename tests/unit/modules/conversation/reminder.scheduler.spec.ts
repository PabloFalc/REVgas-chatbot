import type { PinoLogger } from 'nestjs-pino';
import { env } from 'src/config/env';
import type { RedisService } from 'src/infra/cache/redis.service';
import type { OrderState } from 'src/modules/conversation/flow/flow.types';
import type { FlowToolsService } from 'src/modules/conversation/flow-tools/flow-tools';
import type { MessagingGateway } from 'src/modules/conversation/messaging.gateway';
import { ReminderScheduler } from 'src/modules/conversation/reminder.scheduler';
import {
  ConversationRepository,
  ORDER_PREFIX,
} from 'src/modules/conversation/state/conversation.repository';
import type { DeskMirrorService } from 'src/modules/handoff/desk/desk-mirror.service';
import type { HandoffService } from 'src/modules/handoff/handoff.service';
import type { BotEventsRepository } from 'src/modules/metrics/bot-events.repository';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createFakeCache } from '../../../support/infra/cache/testing/fake-cache';
import {
  createFakeTools,
  FAKE_NOW,
} from '../../../support/modules/conversation/flow/testing/fake-tools';

const PHONE = '5586999991234';
const OTHER = '5586999995678';

function idleState(): OrderState {
  return {
    step: 'choosePayment',
    customer: { id: 1, name: 'Maria' },
    lastInboundAt: new Date(FAKE_NOW.getTime() - 11 * 60_000).toISOString(),
  };
}

function setup(phones = [PHONE], conversations?: ConversationRepository) {
  const repository = {
    dueReminders: vi.fn(async () => phones.map((phone, index) => ({ phone, at: 1000 + index }))),
    claimReminder: vi.fn(async () => true),
    tryPhoneLock: vi.fn(async (_phone: string, work: () => Promise<unknown>) => ({
      ran: true as const,
      value: await work(),
    })),
    loadOrder: vi.fn(async () => idleState() as OrderState | null),
    saveOrder: vi.fn(async () => undefined),
    saveOrderKeepingTtl: vi.fn(async (_phone: string, _state: OrderState) => undefined),
    scheduleReminder: vi.fn(async (_phone: string, _at: Date) => undefined),
  };
  const messaging = { send: vi.fn(async (_to: string, _reply: unknown) => undefined) };
  const flowTools = { forPhone: vi.fn(() => createFakeTools()) };
  const handoff = {
    routeFor: vi.fn(async () => 'bot' as 'bot' | 'queued' | 'agent'),
  };
  const mirror = { mirrorOutgoing: vi.fn(async () => undefined) };
  const events = { record: vi.fn() };
  const logger = {
    setContext: vi.fn(),
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  };
  const scheduler = new ReminderScheduler(
    conversations ?? (repository as unknown as ConversationRepository),
    messaging as unknown as MessagingGateway,
    flowTools as unknown as FlowToolsService,
    handoff as unknown as HandoffService,
    mirror as unknown as DeskMirrorService,
    logger as unknown as PinoLogger,
    events as unknown as BotEventsRepository,
  );
  return { events, scheduler, repository, messaging, flowTools, handoff, mirror, logger };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('ReminderScheduler.tick', () => {
  it('envia e salva mantendo o TTL', async () => {
    const { scheduler, repository, messaging, flowTools, logger } = setup();

    await scheduler.tick();

    expect(repository.claimReminder).toHaveBeenCalledWith(PHONE, 1000);
    expect(repository.tryPhoneLock).toHaveBeenCalledWith(PHONE, expect.any(Function));
    expect(messaging.send).toHaveBeenCalledTimes(2);
    expect(messaging.send.mock.calls[0]).toEqual([
      PHONE,
      { type: 'text', text: 'Ainda está aí? Seu pedido fica guardado por mais 5 minutos.' },
    ]);
    expect(repository.saveOrderKeepingTtl).toHaveBeenCalledWith(
      PHONE,
      expect.objectContaining({ step: 'choosePayment', remindedFor: idleState().lastInboundAt }),
    );
    expect(repository.saveOrder).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledWith(
      { component: 'reminder', from: '*******1234', step: 'choosePayment' },
      'Lembrete enviado',
    );

    const [forPhone, save] = flowTools.forPhone.mock.calls[0] as unknown as [
      string,
      (state: OrderState) => Promise<void>,
    ];
    expect(forPhone).toBe(PHONE);
    await save({ step: 'choosePayment', customer: {} });
    expect(repository.saveOrderKeepingTtl).toHaveBeenLastCalledWith(PHONE, {
      cycleId: expect.any(String),
      step: 'choosePayment',
      customer: {},
    });
    expect(repository.saveOrder).not.toHaveBeenCalled();
  });

  it('espelha o texto do lembrete no atendimento depois de enviar', async () => {
    const { scheduler, messaging, mirror } = setup();
    let sentWhenMirrored = -1;
    mirror.mirrorOutgoing.mockImplementationOnce(async () => {
      sentWhenMirrored = messaging.send.mock.calls.length;
    });

    await scheduler.tick();

    expect(sentWhenMirrored).toBe(2);
    expect(mirror.mirrorOutgoing).toHaveBeenCalledWith(PHONE, [
      'Ainda está aí? Seu pedido fica guardado por mais 5 minutos.',
      expect.any(String),
    ]);
  });

  it('claim falso não faz nada', async () => {
    const { scheduler, repository, messaging } = setup();
    repository.claimReminder.mockResolvedValueOnce(false);

    await scheduler.tick();

    expect(repository.tryPhoneLock).not.toHaveBeenCalled();
    expect(messaging.send).not.toHaveBeenCalled();
  });

  it('lock ocupado não envia', async () => {
    const { scheduler, repository, messaging, logger } = setup();
    repository.tryPhoneLock.mockResolvedValueOnce({ ran: false } as never);

    await scheduler.tick();

    expect(repository.loadOrder).not.toHaveBeenCalled();
    expect(messaging.send).not.toHaveBeenCalled();
    expect(logger.debug).toHaveBeenCalledWith(
      expect.objectContaining({ from: '*******1234', reason: 'busy' }),
      'Lembrete ignorado',
    );
  });

  it('pedido expirado não envia', async () => {
    const { scheduler, repository, messaging, logger } = setup();
    repository.loadOrder.mockResolvedValueOnce(null);

    await scheduler.tick();

    expect(messaging.send).not.toHaveBeenCalled();
    expect(repository.saveOrderKeepingTtl).not.toHaveBeenCalled();
    expect(logger.debug).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'expired' }),
      'Lembrete ignorado',
    );
  });

  it('cliente respondeu depois: não envia', async () => {
    const { scheduler, repository, messaging, logger } = setup();
    repository.loadOrder.mockResolvedValueOnce({
      ...idleState(),
      lastInboundAt: FAKE_NOW.toISOString(),
    });

    await scheduler.tick();

    expect(messaging.send).not.toHaveBeenCalled();
    expect(logger.debug).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'answered' }),
      'Lembrete ignorado',
    );
  });

  it('em creatingSale não envia', async () => {
    const { scheduler, repository, messaging, logger } = setup();
    repository.loadOrder.mockResolvedValueOnce({ ...idleState(), step: 'creatingSale' });

    await scheduler.tick();

    expect(messaging.send).not.toHaveBeenCalled();
    expect(logger.debug).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'creatingSale' }),
      'Lembrete ignorado',
    );
  });

  it.each(['queued', 'agent'] as const)(
    'não envia lembrete quando existe handoff aberto (%s)',
    async route => {
      const { scheduler, repository, messaging, handoff, events, logger, mirror } = setup();
      handoff.routeFor.mockResolvedValueOnce(route);

      await scheduler.tick();

      expect(handoff.routeFor).toHaveBeenCalledWith(PHONE);
      expect(messaging.send).not.toHaveBeenCalled();
      expect(events.record).not.toHaveBeenCalled();
      expect(repository.saveOrderKeepingTtl).not.toHaveBeenCalled();
      expect(mirror.mirrorOutgoing).not.toHaveBeenCalled();
      expect(logger.debug).toHaveBeenCalledWith(
        expect.objectContaining({ reason: 'handoff' }),
        'Lembrete ignorado',
      );
    },
  );

  it('não envia lembrete quando existe handoff aberto', async () => {
    const { scheduler, messaging, handoff } = setup();
    handoff.routeFor.mockResolvedValueOnce('queued');

    await scheduler.tick();

    expect(messaging.send).not.toHaveBeenCalled();
  });

  it('falha ao consultar o handoff não envia e não impede o próximo telefone', async () => {
    const { scheduler, messaging, handoff, events, logger, mirror } = setup([PHONE, OTHER]);
    handoff.routeFor.mockRejectedValueOnce(new Error('redis fora'));

    await expect(scheduler.tick()).resolves.toBeUndefined();

    expect(messaging.send.mock.calls.some(([to]) => to === PHONE)).toBe(false);
    expect(messaging.send.mock.calls.some(([to]) => to === OTHER)).toBe(true);
    expect(mirror.mirrorOutgoing).not.toHaveBeenCalledWith(PHONE, expect.anything());
    expect(events.record).toHaveBeenCalledTimes(1);
    expect(logger.error).toHaveBeenCalledOnce();
    expect(JSON.stringify(logger.error.mock.calls)).not.toContain(PHONE);
  });

  it('erro num telefone não impede o próximo', async () => {
    const { scheduler, repository, messaging, logger } = setup([PHONE, OTHER]);
    messaging.send.mockRejectedValueOnce(new Error('rede'));

    await expect(scheduler.tick()).resolves.toBeUndefined();

    expect(repository.claimReminder).toHaveBeenCalledWith(OTHER, 1001);
    expect(messaging.send.mock.calls.some(([to]) => to === OTHER)).toBe(true);
    expect(logger.error).toHaveBeenCalledOnce();
    expect(logger.error.mock.calls[0][0]).toMatchObject({ from: '*******1234' });
    expect(JSON.stringify(logger.error.mock.calls)).not.toContain(PHONE);
  });

  it('não roda em paralelo consigo mesmo', async () => {
    const { scheduler, repository } = setup();

    await Promise.all([scheduler.tick(), scheduler.tick()]);

    expect(repository.dueReminders).toHaveBeenCalledOnce();
  });

  it('nunca loga o telefone cru', async () => {
    const { scheduler, logger } = setup();
    await scheduler.tick();
    const logged = JSON.stringify(Object.values(logger).map(fn => fn.mock.calls));
    expect(logged).not.toContain(PHONE);
  });
});

describe('ReminderScheduler modo dúvida', () => {
  const lastInboundAt = new Date(FAKE_NOW.getTime() - 151_000).toISOString();
  const asking = (): OrderState => ({
    step: 'choosePayment',
    customer: { id: 1, name: 'Maria' },
    lastInboundAt,
    questionModeSince: lastInboundAt,
  });

  it('depois do aviso do modo dúvida reagenda o lembrete de 10 min sem renovar o TTL', async () => {
    const { scheduler, repository, messaging } = setup();
    repository.loadOrder.mockResolvedValueOnce(asking());

    await scheduler.tick();

    expect(messaging.send.mock.calls[0]).toEqual([
      PHONE,
      { type: 'text', text: 'Parece que sua dúvida foi resolvida. Vamos continuar seu pedido?' },
    ]);
    expect(messaging.send).toHaveBeenCalledTimes(2);
    const saved = repository.saveOrderKeepingTtl.mock.calls.at(-1)?.[1];
    expect(saved?.questionModeSince).toBeUndefined();
    expect(saved?.remindedFor).toBeUndefined();
    expect(repository.saveOrder).not.toHaveBeenCalled();
    expect(repository.scheduleReminder).toHaveBeenCalledWith(
      PHONE,
      new Date(new Date(lastInboundAt).getTime() + 600_000),
    );
  });

  it('aviso do modo dúvida não grava reminder_sent', async () => {
    const { scheduler, repository, events } = setup();
    repository.loadOrder.mockResolvedValueOnce(asking());

    await scheduler.tick();

    expect(events.record).not.toHaveBeenCalled();
  });

  it('aviso do modo dúvida não sai com handoff aberto', async () => {
    const { scheduler, repository, messaging, handoff } = setup();
    repository.loadOrder.mockResolvedValueOnce(asking());
    handoff.routeFor.mockResolvedValueOnce('queued');

    await scheduler.tick();

    expect(messaging.send).not.toHaveBeenCalled();
    expect(repository.scheduleReminder).not.toHaveBeenCalled();
  });

  it('lembrete normal não reagenda nada', async () => {
    const { scheduler, repository } = setup();

    await scheduler.tick();

    expect(repository.scheduleReminder).not.toHaveBeenCalled();
  });
});

describe('ReminderScheduler intervalo', () => {
  it('não inicia o intervalo com SCHEDULERS_ENABLED desligado', () => {
    vi.spyOn(env, 'SCHEDULERS_ENABLED', 'get').mockReturnValue(false);
    vi.useFakeTimers();
    const { scheduler, repository } = setup();

    scheduler.onModuleInit();
    vi.advanceTimersByTime(60_000);

    expect(vi.getTimerCount()).toBe(0);
    expect(repository.dueReminders).not.toHaveBeenCalled();
    scheduler.onModuleDestroy();
  });

  it('agenda o intervalo com SCHEDULERS_ENABLED ligado e para ao destruir', async () => {
    vi.spyOn(env, 'SCHEDULERS_ENABLED', 'get').mockReturnValue(true);
    vi.useFakeTimers();
    const { scheduler, repository } = setup();

    scheduler.onModuleInit();
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(repository.dueReminders).toHaveBeenCalledTimes(1);

    scheduler.onModuleDestroy();
    expect(vi.getTimerCount()).toBe(0);
  });
});

it('registra lembrete com o ciclo salvo sem renovar o TTL', async () => {
  const { scheduler, events, repository } = setup();
  await scheduler.tick();
  expect(events.record).toHaveBeenCalledWith({
    name: 'reminder_sent',
    cycleId: expect.any(String),
    step: 'choosePayment',
  });
  expect(repository.saveOrderKeepingTtl.mock.calls[0][1]).toMatchObject({
    cycleId: events.record.mock.calls[0][0].cycleId,
  });
});

describe('ReminderScheduler com cache de relógio controlado', () => {
  const REMINDER_DELAY_MS = 600_000;

  function build() {
    vi.useFakeTimers();
    const cache = createFakeCache();
    const logger = { setContext: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn() };
    const conversations = new ConversationRepository(
      cache as unknown as RedisService,
      logger as unknown as PinoLogger,
    );
    return { cache, conversations, ...setup([PHONE], conversations) };
  }

  it('lembrete enviado aos 10 min não estende o TTL do pedido', async () => {
    const { cache, conversations, scheduler, messaging } = build();
    await conversations.saveOrder(PHONE, idleState());
    await conversations.scheduleReminder(PHONE, new Date(Date.now() + REMINDER_DELAY_MS));

    await cache.advance(REMINDER_DELAY_MS - 1_000);
    await scheduler.tick();
    expect(messaging.send).not.toHaveBeenCalled();

    await cache.advance(1_000);
    await scheduler.tick();

    expect(messaging.send).toHaveBeenCalledTimes(2);
    expect(await cache.ttl({ prefix: ORDER_PREFIX, key: PHONE })).toBe(300);
    await expect(conversations.loadOrder(PHONE)).resolves.toMatchObject({
      step: 'choosePayment',
      remindedFor: idleState().lastInboundAt,
    });

    await cache.advance(300_000);
    await expect(conversations.loadOrder(PHONE)).resolves.toBeNull();
  });

  it('lembrete que dispara depois do pedido expirar não envia nem recria o pedido', async () => {
    const { cache, conversations, scheduler, messaging } = build();
    await conversations.saveOrder(PHONE, idleState());
    await conversations.scheduleReminder(PHONE, new Date(Date.now() + 900_000));

    await cache.advance(900_000);
    await scheduler.tick();

    expect(messaging.send).not.toHaveBeenCalled();
    await expect(conversations.loadOrder(PHONE)).resolves.toBeNull();
    expect(await cache.ttl({ prefix: ORDER_PREFIX, key: PHONE })).toBe(-2);
  });

  it('lembrete já enviado não sai de novo no tick seguinte', async () => {
    const { cache, conversations, scheduler, messaging } = build();
    await conversations.saveOrder(PHONE, idleState());
    await conversations.scheduleReminder(PHONE, new Date(Date.now() + REMINDER_DELAY_MS));
    await cache.advance(REMINDER_DELAY_MS);

    await scheduler.tick();
    await scheduler.tick();

    expect(messaging.send).toHaveBeenCalledTimes(2);
  });
});
