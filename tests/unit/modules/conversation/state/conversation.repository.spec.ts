import type { PinoLogger } from 'nestjs-pino';
import type { RedisService } from 'src/infra/cache/redis.service';
import {
  BLOCKED_PREFIX,
  ConversationRepository,
  CPF_ATTEMPTS_PREFIX,
  EMERGENCY_PREFIX,
  IDENTITY_PREFIX,
  INBOUND_PREFIX,
  LOCK_PREFIX,
  ORDER_PREFIX,
  REMINDER_SET,
} from 'src/modules/conversation/state/conversation.repository';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeCache } from '../../../../support/infra/cache/testing/fake-cache';

function setup(
  setIfAbsent: RedisService['setIfAbsent'],
  remove: RedisService['delete'] = async () => undefined,
) {
  const cache = { setIfAbsent: vi.fn(setIfAbsent), delete: vi.fn(remove) };
  const logger = { setContext: vi.fn(), error: vi.fn() };
  const repository = new ConversationRepository(
    cache as unknown as RedisService,
    logger as unknown as PinoLogger,
  );
  return { repository, cache, logger };
}

describe('ConversationRepository.claimMessage', () => {
  it('grava o id da mensagem com prefixo e TTL de 24h', async () => {
    const { repository, cache } = setup(async () => true);

    await expect(repository.claimMessage('wamid.1')).resolves.toBe(true);
    expect(cache.setIfAbsent).toHaveBeenCalledWith({
      prefix: INBOUND_PREFIX,
      key: 'wamid.1',
      value: 1,
      ttl: 86_400,
    });
  });

  it('devolve false quando o id já existe', async () => {
    const { repository } = setup(async () => false);
    await expect(repository.claimMessage('wamid.1')).resolves.toBe(false);
  });

  it('com o Redis fora, loga e processa mesmo assim', async () => {
    const { repository, logger } = setup(async () => {
      throw new Error('ECONNREFUSED');
    });

    await expect(repository.claimMessage('wamid.1')).resolves.toBe(true);
    expect(logger.error).toHaveBeenCalledOnce();
  });
});

describe('ConversationRepository.claimEmergencyNotice', () => {
  it('grava a chave do telefone com TTL de 10 min', async () => {
    const { repository, cache } = setup(async () => true);

    await expect(repository.claimEmergencyNotice('5586999991234')).resolves.toBe(true);
    expect(cache.setIfAbsent).toHaveBeenCalledWith({
      prefix: EMERGENCY_PREFIX,
      key: '5586999991234',
      value: 1,
      ttl: 600,
    });
  });

  it('devolve false dentro da janela', async () => {
    const { repository } = setup(async () => false);
    await expect(repository.claimEmergencyNotice('5586999991234')).resolves.toBe(false);
  });

  it('com o Redis fora, loga sem o telefone e manda a instrução mesmo assim', async () => {
    const { repository, logger } = setup(async () => {
      throw new Error('ECONNREFUSED');
    });

    await expect(repository.claimEmergencyNotice('5586999991234')).resolves.toBe(true);
    expect(logger.error).toHaveBeenCalledOnce();
    expect(JSON.stringify(logger.error.mock.calls)).not.toContain('5586999991234');
  });
});

describe('ConversationRepository.releaseEmergencyNotice', () => {
  it('apaga a chave de emergência do telefone', async () => {
    const { repository, cache } = setup(async () => true);

    await repository.releaseEmergencyNotice('5586999991234');

    expect(cache.delete).toHaveBeenCalledWith({ prefix: EMERGENCY_PREFIX, key: '5586999991234' });
  });

  it('com o Redis fora, loga sem o telefone e não propaga o erro', async () => {
    const { repository, logger } = setup(
      async () => true,
      async () => {
        throw new Error('ECONNREFUSED');
      },
    );

    await expect(repository.releaseEmergencyNotice('5586999991234')).resolves.toBeUndefined();
    expect(logger.error).toHaveBeenCalledOnce();
    expect(JSON.stringify(logger.error.mock.calls)).not.toContain('5586999991234');
  });
});

describe('ConversationRepository.releaseMessage', () => {
  it('apaga a chave da mensagem com o prefixo de entrada', async () => {
    const { repository, cache } = setup(async () => true);

    await repository.releaseMessage('wamid.1');

    expect(cache.delete).toHaveBeenCalledWith({ prefix: INBOUND_PREFIX, key: 'wamid.1' });
  });

  it('com o Redis fora, loga e não propaga o erro', async () => {
    const { repository, logger } = setup(
      async () => true,
      async () => {
        throw new Error('ECONNREFUSED');
      },
    );

    await expect(repository.releaseMessage('wamid.1')).resolves.toBeUndefined();
    expect(logger.error).toHaveBeenCalledOnce();
  });
});

function setupStore() {
  const fake = createFakeCache();
  const cache = {
    get: vi.spyOn(fake, 'get'),
    set: vi.spyOn(fake, 'set'),
    delete: vi.spyOn(fake, 'delete'),
    setIfAbsent: vi.spyOn(fake, 'setIfAbsent'),
    deleteIfEquals: vi.spyOn(fake, 'deleteIfEquals'),
    exists: vi.spyOn(fake, 'exists'),
  };
  const logger = { setContext: vi.fn(), error: vi.fn(), warn: vi.fn() };
  const repository = new ConversationRepository(
    fake as unknown as RedisService,
    logger as unknown as PinoLogger,
  );
  return { repository, cache, logger, fake };
}

describe('ConversationRepository (pedido em andamento)', () => {
  it('saveOrder grava com prefixo e TTL de 900 s; loadOrder e clearOrder usam o mesmo prefixo', async () => {
    const { repository, cache } = setupStore();
    const state = { step: 'askName' as const, customer: {} };

    await repository.saveOrder('5586999991234', state);
    expect(cache.set).toHaveBeenCalledWith({
      prefix: ORDER_PREFIX,
      key: '5586999991234',
      value: state,
      ttl: 900,
    });
    await expect(repository.loadOrder('5586999991234')).resolves.toEqual(state);

    await repository.clearOrder('5586999991234');
    await expect(repository.loadOrder('5586999991234')).resolves.toBeNull();
  });

  it('saveSaleNotice grava o aviso da venda por 24 h; load e clear usam o mesmo prefixo', async () => {
    const { repository, cache } = setupStore();
    const notice = { saleId: 55, replies: [{ type: 'text' as const, text: 'Pedido nº 55' }] };

    await repository.saveSaleNotice('5586999991234', notice);
    expect(cache.set).toHaveBeenCalledWith({
      prefix: 'conversation:sale-notice',
      key: '5586999991234',
      value: notice,
      ttl: 86_400,
    });
    await expect(repository.loadSaleNotice('5586999991234')).resolves.toEqual(notice);

    await repository.clearSaleNotice('5586999991234');
    await expect(repository.loadSaleNotice('5586999991234')).resolves.toBeNull();
  });

  it('markRecentSale grava o marcador por 10 min; hasRecentSale lê o mesmo prefixo', async () => {
    const { repository, cache } = setupStore();

    await expect(repository.hasRecentSale('5586999991234')).resolves.toBe(false);
    await repository.markRecentSale('5586999991234');
    expect(cache.set).toHaveBeenCalledWith({
      prefix: 'conversation:recent-sale',
      key: '5586999991234',
      value: 1,
      ttl: 600,
    });
    await expect(repository.hasRecentSale('5586999991234')).resolves.toBe(true);
  });

  it('withPhoneLock serializa duas chamadas simultâneas do mesmo telefone', async () => {
    vi.useFakeTimers();
    try {
      const { repository } = setupStore();
      const events: string[] = [];
      const work = (name: string) => async () => {
        events.push(`${name}:start`);
        await new Promise(resolve => setTimeout(resolve, 50));
        events.push(`${name}:end`);
      };

      const both = Promise.all([
        repository.withPhoneLock('55', work('a')),
        repository.withPhoneLock('55', work('b')),
      ]);
      await vi.advanceTimersByTimeAsync(1_000);
      await both;

      expect(events).toEqual(['a:start', 'a:end', 'b:start', 'b:end']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('withPhoneLock grava um token com TTL de 120 s e libera só o próprio token', async () => {
    const { repository, cache, fake } = setupStore();

    await expect(
      repository.withPhoneLock('55', async () => {
        throw new Error('falhou');
      }),
    ).rejects.toThrow('falhou');

    const [call] = cache.setIfAbsent.mock.calls[0];
    expect(call).toMatchObject({ prefix: LOCK_PREFIX, key: '55', ttl: 120 });
    expect(typeof call.value).toBe('string');
    expect(cache.deleteIfEquals).toHaveBeenCalledWith({
      prefix: LOCK_PREFIX,
      key: '55',
      value: call.value,
    });
    await expect(fake.exists({ prefix: LOCK_PREFIX, key: '55' })).resolves.toBe(false);
  });

  it('quem desiste de esperar não roda o trabalho nem apaga o lock do outro dono', async () => {
    vi.useFakeTimers();
    try {
      const { repository, cache, fake } = setupStore();
      await fake.setIfAbsent({ prefix: LOCK_PREFIX, key: '5586999991234', value: 'dono' });
      const work = vi.fn(async () => 'ok');

      const pending = repository.withPhoneLock('5586999991234', work);
      await vi.advanceTimersByTimeAsync(121_000);

      await expect(pending).resolves.toEqual({ ran: false });
      expect(work).not.toHaveBeenCalled();
      await expect(fake.get({ prefix: LOCK_PREFIX, key: '5586999991234' })).resolves.toBe('dono');
      expect(cache.deleteIfEquals).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('withPhoneLock roda quando o dono libera o lock durante a espera', async () => {
    vi.useFakeTimers();
    try {
      const { repository, fake } = setupStore();
      await fake.setIfAbsent({ prefix: LOCK_PREFIX, key: '5586999991234', value: 'dono' });

      const pending = repository.withPhoneLock('5586999991234', async () => 'ok');
      await vi.advanceTimersByTimeAsync(1_000);
      await fake.delete({ prefix: LOCK_PREFIX, key: '5586999991234' });
      await vi.advanceTimersByTimeAsync(250);

      await expect(pending).resolves.toEqual({ ran: true, value: 'ok' });
    } finally {
      vi.useRealTimers();
    }
  });
});

function setupIdentity() {
  const store = new Map<string, unknown>();
  const counters = new Map<string, number>();
  const expiresAt = new Map<string, number>();
  let now = 0;
  const idOf = ({ prefix, key }: { prefix?: string; key: string }) => `${prefix}:${key}`;
  const alive = (id: string) => {
    if ((expiresAt.get(id) ?? Number.POSITIVE_INFINITY) <= now) {
      store.delete(id);
      expiresAt.delete(id);
    }
    return store.has(id);
  };
  const cache = {
    get: vi.fn(async (params: { prefix?: string; key: string }) =>
      alive(idOf(params)) ? store.get(idOf(params)) : null,
    ),
    set: vi.fn(async (params: { prefix?: string; key: string; value: unknown; ttl?: number }) => {
      store.set(idOf(params), params.value);
      if (params.ttl) expiresAt.set(idOf(params), now + params.ttl);
    }),
    setKeepTtl: vi.fn(async () => undefined),
    exists: vi.fn(async (params: { prefix?: string; key: string }) => alive(idOf(params))),
    delete: vi.fn(async (params: { prefix?: string; key: string }) => {
      store.delete(idOf(params));
    }),
    increment: vi.fn(async (params: { prefix?: string; key: string }) => {
      const next = (counters.get(idOf(params)) ?? 0) + 1;
      counters.set(idOf(params), next);
      return next;
    }),
    scheduleAdd: vi.fn(async () => undefined),
    scheduleRemove: vi.fn(async () => undefined),
    scheduleDue: vi.fn(async () => [{ member: '5586999991234', at: 5 }]),
    scheduleClaim: vi.fn(async () => true),
    setIfAbsent: vi.fn(async (params: { prefix?: string; key: string; value: unknown }) => {
      if (store.has(idOf(params))) return false;
      store.set(idOf(params), params.value);
      return true;
    }),
    deleteIfEquals: vi.fn(async () => true),
  };
  const logger = { setContext: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn() };
  const repository = new ConversationRepository(
    cache as unknown as RedisService,
    logger as unknown as PinoLogger,
  );
  const advance = (seconds: number) => {
    now += seconds;
  };
  return { repository, cache, logger, store, advance };
}

describe('ConversationRepository (identidade)', () => {
  const phone = '5586999991234';

  it('nova verificação no mesmo telefone substitui o vínculo anterior', async () => {
    const { repository, cache } = setupIdentity();
    await repository.markVerified(phone, 1);
    await repository.markVerified(phone, 2);

    await expect(repository.verifiedCustomer(phone)).resolves.toBe(2);
    expect(cache.set).toHaveBeenLastCalledWith({
      prefix: IDENTITY_PREFIX,
      key: phone,
      value: 2,
      ttl: 604_800,
    });
  });

  it('exige nova verificação depois de sete dias', async () => {
    const { repository, advance } = setupIdentity();
    await repository.markVerified(phone, 1);

    advance(604_799);
    await expect(repository.verifiedCustomer(phone)).resolves.toBe(1);
    advance(1);
    await expect(repository.verifiedCustomer(phone)).resolves.toBeNull();
  });

  it('vínculo não vale para outro cliente nem para outro telefone', async () => {
    const { repository } = setupIdentity();
    await repository.markVerified(phone, 1);

    await expect(repository.verifiedCustomer(phone)).resolves.toBe(1);
    await expect(repository.verifiedCustomer('5586988887777')).resolves.toBeNull();
  });

  it('chave antiga por telefone e cliente não conta como verificada', async () => {
    const { repository, store } = setupIdentity();
    store.set(`conversation:verified:${phone}:1`, 1);

    await expect(repository.verifiedCustomer(phone)).resolves.toBeNull();
  });

  it('terceiro erro bloqueia por 1 hora', async () => {
    const { repository, cache } = setupIdentity();

    await expect(repository.registerCpfMismatch(phone)).resolves.toBe(1);
    await expect(repository.registerCpfMismatch(phone)).resolves.toBe(2);
    expect(cache.set).not.toHaveBeenCalled();
    await expect(repository.isBlocked(phone)).resolves.toBe(false);

    await expect(repository.registerCpfMismatch(phone)).resolves.toBe(3);
    expect(cache.set).toHaveBeenCalledWith({
      prefix: BLOCKED_PREFIX,
      key: phone,
      value: 1,
      ttl: 3_600,
    });
    expect(cache.increment).toHaveBeenCalledWith({
      prefix: CPF_ATTEMPTS_PREFIX,
      key: phone,
      ttl: 3_600,
    });
    await expect(repository.isBlocked(phone)).resolves.toBe(true);
  });

  it('markVerified apaga as tentativas', async () => {
    const { repository, cache } = setupIdentity();
    await repository.markVerified(phone, 1);
    expect(cache.delete).toHaveBeenCalledWith({ prefix: CPF_ATTEMPTS_PREFIX, key: phone });
  });

  it('logs de identidade não contêm o telefone cru', async () => {
    const { repository, logger } = setupIdentity();
    await repository.markVerified(phone, 1);
    for (let i = 0; i < 3; i++) await repository.registerCpfMismatch(phone);

    expect(logger.info).toHaveBeenCalledOnce();
    expect(logger.warn).toHaveBeenCalledTimes(4);
    expect(JSON.stringify([logger.info.mock.calls, logger.warn.mock.calls])).not.toContain(phone);
  });
});

describe('ConversationRepository (contadores de conversa)', () => {
  const phone = '5586999991234';

  it('registerMisunderstood conta com TTL de 900 s e resetMisunderstood zera', async () => {
    const { repository, cache } = setupIdentity();
    await expect(repository.registerMisunderstood(phone)).resolves.toBe(1);
    await expect(repository.registerMisunderstood(phone)).resolves.toBe(2);
    expect(cache.increment).toHaveBeenCalledWith({
      prefix: 'conversation:misunderstood',
      key: phone,
      ttl: 900,
    });
    await repository.resetMisunderstood(phone);
    expect(cache.delete).toHaveBeenCalledWith({
      prefix: 'conversation:misunderstood',
      key: phone,
    });
  });

  it('registerOffense conta com TTL de 3600 s', async () => {
    const { repository, cache } = setupIdentity();
    await expect(repository.registerOffense(phone)).resolves.toBe(1);
    await expect(repository.registerOffense(phone)).resolves.toBe(2);
    expect(cache.increment).toHaveBeenCalledWith({
      prefix: 'conversation:offense',
      key: phone,
      ttl: 3_600,
    });
  });
});

describe('ConversationRepository (estado e agenda)', () => {
  const phone = '5586999991234';

  it('saveOrderKeepingTtl usa setKeepTtl e nunca set', async () => {
    const { repository, cache } = setupIdentity();
    const state = { step: 'askName' as const, customer: {} };
    await repository.saveOrderKeepingTtl(phone, state);
    expect(cache.setKeepTtl).toHaveBeenCalledWith({
      prefix: ORDER_PREFIX,
      key: phone,
      value: state,
    });
    expect(cache.set).not.toHaveBeenCalled();
  });

  it('scheduleReminder grava at em ms; cancel, due e claim delegam', async () => {
    const { repository, cache } = setupIdentity();
    const date = new Date(1_000_000);
    await repository.scheduleReminder(phone, date);
    expect(cache.scheduleAdd).toHaveBeenCalledWith({
      set: REMINDER_SET,
      member: phone,
      at: 1_000_000,
    });

    await repository.cancelReminder(phone);
    expect(cache.scheduleRemove).toHaveBeenCalledWith({ set: REMINDER_SET, member: phone });

    await expect(repository.dueReminders(date)).resolves.toEqual([{ phone, at: 5 }]);
    expect(cache.scheduleDue).toHaveBeenCalledWith({
      set: REMINDER_SET,
      upTo: 1_000_000,
      limit: 50,
    });

    await expect(repository.claimReminder(phone, 5)).resolves.toBe(true);
    expect(cache.scheduleClaim).toHaveBeenCalledWith({ set: REMINDER_SET, member: phone, at: 5 });
  });

  it('tryPhoneLock com lock ocupado não roda o trabalho', async () => {
    const { repository, cache } = setupIdentity();
    cache.setIfAbsent.mockResolvedValueOnce(false);
    const work = vi.fn(async () => 'x');

    await expect(repository.tryPhoneLock(phone, work)).resolves.toEqual({ ran: false });
    expect(work).not.toHaveBeenCalled();
    expect(cache.deleteIfEquals).not.toHaveBeenCalled();
  });

  it('tryPhoneLock com lock livre roda e libera', async () => {
    const { repository, cache } = setupIdentity();
    const work = vi.fn(async () => 'x');

    await expect(repository.tryPhoneLock(phone, work)).resolves.toEqual({
      ran: true,
      value: 'x',
    });
    expect(cache.setIfAbsent).toHaveBeenCalledWith(
      expect.objectContaining({ prefix: LOCK_PREFIX, key: phone, ttl: 120 }),
    );
    expect(cache.deleteIfEquals).toHaveBeenCalledOnce();
  });
});

describe('ConversationRepository (expiração com relógio controlado)', () => {
  const phone = '5586999991234';
  const state = (cycleId: string) => ({
    step: 'askName' as const,
    customer: {},
    cycleId,
  });

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function build() {
    const cache = createFakeCache();
    const logger = { setContext: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn() };
    const repository = new ConversationRepository(
      cache as unknown as RedisService,
      logger as unknown as PinoLogger,
    );
    return { repository, cache };
  }

  const deferred = () => {
    let release: () => void = () => undefined;
    const promise = new Promise<void>(resolve => {
      release = resolve;
    });
    return { promise, release };
  };

  it('pedido some depois de 900 s e o próximo turno começa ciclo novo', async () => {
    const { repository, cache } = build();
    await repository.saveOrder(phone, state('ciclo-1'));

    await cache.advance(899_000);
    await expect(repository.loadOrder(phone)).resolves.toMatchObject({ cycleId: 'ciclo-1' });

    await cache.advance(1_000);
    await expect(repository.loadOrder(phone)).resolves.toBeNull();

    await repository.saveOrder(phone, state('ciclo-2'));
    await expect(repository.loadOrder(phone)).resolves.toMatchObject({ cycleId: 'ciclo-2' });
    expect(await cache.ttl({ prefix: ORDER_PREFIX, key: phone })).toBe(900);
  });

  it('saveOrderKeepingTtl não renova o prazo e não recria o pedido expirado', async () => {
    const { repository, cache } = build();
    await repository.saveOrder(phone, state('ciclo-1'));

    await cache.advance(600_000);
    await repository.saveOrderKeepingTtl(phone, state('ciclo-1b'));
    expect(await cache.ttl({ prefix: ORDER_PREFIX, key: phone })).toBe(300);
    await expect(repository.loadOrder(phone)).resolves.toMatchObject({ cycleId: 'ciclo-1b' });

    await cache.advance(300_000);
    await repository.saveOrderKeepingTtl(phone, state('ciclo-1c'));
    await expect(repository.loadOrder(phone)).resolves.toBeNull();
  });

  it('dono antigo que perdeu o lock não apaga o lock do novo dono', async () => {
    const { repository, cache } = build();
    const slow = deferred();
    const newer = deferred();

    const oldRun = repository.tryPhoneLock(phone, async () => {
      await slow.promise;
      return 'antigo';
    });
    await vi.advanceTimersByTimeAsync(0);
    await expect(repository.tryPhoneLock(phone, async () => 'bloqueado')).resolves.toEqual({
      ran: false,
    });

    await cache.delete({ prefix: LOCK_PREFIX, key: phone });
    const newRun = repository.tryPhoneLock(phone, async () => {
      await newer.promise;
      return 'novo';
    });
    await vi.advanceTimersByTimeAsync(0);

    slow.release();
    await expect(oldRun).resolves.toEqual({ ran: true, value: 'antigo' });
    await expect(cache.exists({ prefix: LOCK_PREFIX, key: phone })).resolves.toBe(true);
    await expect(repository.tryPhoneLock(phone, async () => 'bloqueado')).resolves.toEqual({
      ran: false,
    });

    newer.release();
    await expect(newRun).resolves.toEqual({ ran: true, value: 'novo' });
    await expect(cache.exists({ prefix: LOCK_PREFIX, key: phone })).resolves.toBe(false);
  });

  it('withPhoneLock passa a rodar quando o lock do turno travado expira', async () => {
    const { repository, cache } = build();
    await cache.setIfAbsent({ prefix: LOCK_PREFIX, key: phone, value: 'travado', ttl: 120 });
    const work = vi.fn(async () => 'ok');

    const pending = repository.withPhoneLock(phone, work);
    await vi.advanceTimersByTimeAsync(119_000);
    expect(work).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_250);

    await expect(pending).resolves.toEqual({ ran: true, value: 'ok' });
  });

  it('dedup expira em 24 h e a mesma mensagem volta a ser processada', async () => {
    const { repository, cache } = build();
    await expect(repository.claimMessage('wamid.1')).resolves.toBe(true);
    await expect(repository.claimMessage('wamid.1')).resolves.toBe(false);

    await cache.advance(86_399_000);
    await expect(repository.claimMessage('wamid.1')).resolves.toBe(false);

    await cache.advance(1_000);
    await expect(repository.claimMessage('wamid.1')).resolves.toBe(true);
  });

  it('janela de tentativas de CPF ainda vale 1 s antes de vencer e bloqueia no terceiro erro', async () => {
    const { repository, cache } = build();
    await expect(repository.registerCpfMismatch(phone)).resolves.toBe(1);
    await expect(repository.registerCpfMismatch(phone)).resolves.toBe(2);

    await cache.advance(3_599_000);
    await expect(repository.registerCpfMismatch(phone)).resolves.toBe(3);
    await expect(repository.isBlocked(phone)).resolves.toBe(true);
  });

  it('janela de tentativas de CPF vencida volta a contar do 1', async () => {
    const { repository, cache } = build();
    await repository.registerCpfMismatch(phone);
    await repository.registerCpfMismatch(phone);

    await cache.advance(3_600_000);

    await expect(repository.registerCpfMismatch(phone)).resolves.toBe(1);
    await expect(repository.isBlocked(phone)).resolves.toBe(false);
  });

  it('bloqueio por CPF expira em 1 h', async () => {
    const { repository, cache } = build();
    for (let i = 0; i < 3; i++) await repository.registerCpfMismatch(phone);
    await expect(repository.isBlocked(phone)).resolves.toBe(true);

    await cache.advance(3_599_000);
    await expect(repository.isBlocked(phone)).resolves.toBe(true);

    await cache.advance(1_000);
    await expect(repository.isBlocked(phone)).resolves.toBe(false);
  });

  it('vínculo de identidade expira em 7 dias', async () => {
    const { repository, cache } = build();
    await repository.markVerified(phone, 77);

    await cache.advance(604_799_000);
    await expect(repository.verifiedCustomer(phone)).resolves.toBe(77);

    await cache.advance(1_000);
    await expect(repository.verifiedCustomer(phone)).resolves.toBeNull();
  });

  it('aviso de emergência volta a valer depois de 10 min', async () => {
    const { repository, cache } = build();
    await expect(repository.claimEmergencyNotice(phone)).resolves.toBe(true);
    await expect(repository.claimEmergencyNotice(phone)).resolves.toBe(false);

    await cache.advance(600_000);

    await expect(repository.claimEmergencyNotice(phone)).resolves.toBe(true);
  });

  it('contador de mensagens não entendidas recomeça depois de 900 s', async () => {
    const { repository, cache } = build();
    await repository.registerMisunderstood(phone);
    await expect(repository.registerMisunderstood(phone)).resolves.toBe(2);

    await cache.advance(900_000);

    await expect(repository.registerMisunderstood(phone)).resolves.toBe(1);
  });

  it('aviso de venda expira em 24 h', async () => {
    const { repository, cache } = build();
    await repository.saveSaleNotice(phone, { saleId: 5, replies: [] });

    await cache.advance(86_399_000);
    await expect(repository.loadSaleNotice(phone)).resolves.toMatchObject({ saleId: 5 });

    await cache.advance(1_000);
    await expect(repository.loadSaleNotice(phone)).resolves.toBeNull();
  });
});

describe('ConversationRepository (renovação do lock do turno)', () => {
  const phone = '5586999991234';

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function build() {
    const cache = createFakeCache();
    const logger = { setContext: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn() };
    const repository = new ConversationRepository(
      cache as unknown as RedisService,
      logger as unknown as PinoLogger,
    );
    return { repository, cache, logger };
  }

  const deferred = () => {
    let release: () => void = () => undefined;
    let fail: (error: Error) => void = () => undefined;
    const promise = new Promise<void>((resolve, reject) => {
      release = resolve;
      fail = reject;
    });
    return { promise, release, fail };
  };

  it('renova o lock enquanto o trabalho passa de 120 s', async () => {
    const { repository, cache } = build();
    const slow = deferred();
    const second = vi.fn(async () => 'paralelo');

    const first = repository.tryPhoneLock(phone, async () => {
      await slow.promise;
      return 'primeiro';
    });
    await vi.advanceTimersByTimeAsync(0);

    await vi.advanceTimersByTimeAsync(130_000);
    await expect(repository.tryPhoneLock(phone, second)).resolves.toEqual({ ran: false });
    await vi.advanceTimersByTimeAsync(110_000);
    await expect(repository.tryPhoneLock(phone, second)).resolves.toEqual({ ran: false });
    expect(second).not.toHaveBeenCalled();
    expect(await cache.ttl({ prefix: LOCK_PREFIX, key: phone })).toBeGreaterThan(0);

    slow.release();
    await expect(first).resolves.toEqual({ ran: true, value: 'primeiro' });
    await expect(cache.exists({ prefix: LOCK_PREFIX, key: phone })).resolves.toBe(false);
  });

  it('para de renovar e libera no fim, mesmo com erro', async () => {
    const { repository, cache } = build();
    const slow = deferred();

    const run = repository.tryPhoneLock(phone, async () => {
      await slow.promise;
    });
    const settled = expect(run).rejects.toThrow('falhou');
    await vi.advanceTimersByTimeAsync(125_000);
    await expect(cache.exists({ prefix: LOCK_PREFIX, key: phone })).resolves.toBe(true);
    expect(vi.getTimerCount()).toBe(1);

    slow.fail(new Error('falhou'));
    await settled;

    await expect(cache.exists({ prefix: LOCK_PREFIX, key: phone })).resolves.toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    const renew = vi.spyOn(cache, 'expireIfEquals');
    await vi.advanceTimersByTimeAsync(300_000);
    expect(renew).not.toHaveBeenCalled();
  });

  it('falha ao soltar o lock não transforma o turno concluído em falha e fica no log', async () => {
    const { repository, cache, logger } = build();
    const failure = new Error('falha sintética soltando lock');
    vi.spyOn(cache, 'deleteIfEquals').mockRejectedValueOnce(failure);
    const work = vi.fn(async () => 'concluido');

    await expect(repository.tryPhoneLock(phone, work)).resolves.toEqual({
      ran: true,
      value: 'concluido',
    });

    expect(work).toHaveBeenCalledOnce();
    expect(logger.error).toHaveBeenCalledOnce();
    expect(JSON.stringify(logger.error.mock.calls)).toContain('Falha ao liberar o lock');
    expect(JSON.stringify(logger.error.mock.calls)).not.toContain(phone);
    expect(vi.getTimerCount()).toBe(0);
    const renew = vi.spyOn(cache, 'expireIfEquals');
    await vi.advanceTimersByTimeAsync(300_000);
    expect(renew).not.toHaveBeenCalled();
  });

  it('falha ao soltar o lock não esconde o erro do próprio trabalho', async () => {
    const { repository, cache } = build();
    vi.spyOn(cache, 'deleteIfEquals').mockRejectedValueOnce(new Error('falha ao soltar'));

    await expect(
      repository.tryPhoneLock(phone, async () => {
        throw new Error('falha do trabalho');
      }),
    ).rejects.toThrow('falha do trabalho');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('para de renovar quando o trabalho termina sem erro', async () => {
    const { repository } = build();

    await expect(repository.tryPhoneLock(phone, async () => 'ok')).resolves.toEqual({
      ran: true,
      value: 'ok',
    });

    expect(vi.getTimerCount()).toBe(0);
  });

  it('não renova lock de outro dono', async () => {
    const { repository, cache, logger } = build();
    const slow = deferred();

    const run = repository.tryPhoneLock(phone, async () => {
      await slow.promise;
      return 'seguiu';
    });
    await vi.advanceTimersByTimeAsync(0);
    await cache.set({ prefix: LOCK_PREFIX, key: phone, value: 'outro-dono', ttl: 200 });

    await vi.advanceTimersByTimeAsync(40_000);
    expect(await cache.ttl({ prefix: LOCK_PREFIX, key: phone })).toBe(160);
    await expect(cache.get({ prefix: LOCK_PREFIX, key: phone })).resolves.toBe('outro-dono');
    expect(logger.error).toHaveBeenCalledOnce();
    expect(JSON.stringify(logger.error.mock.calls)).not.toContain(phone);

    const renew = vi.spyOn(cache, 'expireIfEquals');
    await vi.advanceTimersByTimeAsync(40_000);
    expect(renew).not.toHaveBeenCalled();

    slow.release();
    await expect(run).resolves.toEqual({ ran: true, value: 'seguiu' });
    await expect(cache.get({ prefix: LOCK_PREFIX, key: phone })).resolves.toBe('outro-dono');
    expect(await cache.ttl({ prefix: LOCK_PREFIX, key: phone })).toBe(120);
  });

  it('renovação em voo que termina depois do fim do turno não registra perda de lock', async () => {
    const { repository, cache, logger } = build();
    const slow = deferred();
    let finishRenewal: (renewed: boolean) => void = () => undefined;
    vi.spyOn(cache, 'expireIfEquals').mockImplementation(
      () =>
        new Promise<boolean>(resolve => {
          finishRenewal = resolve;
        }),
    );

    const run = repository.tryPhoneLock(phone, async () => {
      await slow.promise;
      return 'ok';
    });
    await vi.advanceTimersByTimeAsync(40_000);
    slow.release();
    await expect(run).resolves.toEqual({ ran: true, value: 'ok' });

    finishRenewal(false);
    await vi.advanceTimersByTimeAsync(0);

    expect(logger.error).not.toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('renovação em voo que falha depois do fim do turno não registra aviso', async () => {
    const { repository, cache, logger } = build();
    const slow = deferred();
    let failRenewal: (error: Error) => void = () => undefined;
    vi.spyOn(cache, 'expireIfEquals').mockImplementation(
      () =>
        new Promise<boolean>((_, reject) => {
          failRenewal = reject;
        }),
    );

    const run = repository.tryPhoneLock(phone, async () => {
      await slow.promise;
      return 'ok';
    });
    await vi.advanceTimersByTimeAsync(40_000);
    slow.release();
    await run;

    failRenewal(new Error('redis fechado'));
    await vi.advanceTimersByTimeAsync(0);

    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('onModuleDestroy para as renovações de turnos pendentes', async () => {
    const { repository, cache } = build();
    const slow = deferred();
    const run = repository.tryPhoneLock(phone, async () => {
      await slow.promise;
      return 'ok';
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(1);

    repository.onModuleDestroy();
    expect(vi.getTimerCount()).toBe(0);
    const renew = vi.spyOn(cache, 'expireIfEquals');
    await vi.advanceTimersByTimeAsync(120_000);
    expect(renew).not.toHaveBeenCalled();

    slow.release();
    await expect(run).resolves.toEqual({ ran: true, value: 'ok' });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('falha ao renovar é logada sem o telefone e não derruba o turno', async () => {
    const { repository, cache, logger } = build();
    const slow = deferred();
    vi.spyOn(cache, 'expireIfEquals').mockRejectedValue(
      Object.assign(new Error(`redis fora em ${LOCK_PREFIX}:${phone}`), {
        command: { name: 'eval', args: [`${LOCK_PREFIX}:${phone}`] },
      }),
    );

    const run = repository.tryPhoneLock(phone, async () => {
      await slow.promise;
      return 'seguiu';
    });
    await vi.advanceTimersByTimeAsync(85_000);

    expect(logger.warn).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain(phone);
    slow.release();
    await expect(run).resolves.toEqual({ ran: true, value: 'seguiu' });
    expect(vi.getTimerCount()).toBe(0);
  });
});
