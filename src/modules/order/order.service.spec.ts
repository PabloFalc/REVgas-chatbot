import type { PinoLogger } from 'nestjs-pino';
import { env } from 'src/config/env';
import {
  mapRevgasError,
  RevgasError,
  type RevgasErrorKind,
  RevgasResponseError,
  RevgasUnknownOutcomeError,
} from 'src/core/erros/revgas/revgas.errors';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MetricEvent } from '../metrics/contracts/metrics.types';
import {
  type SaleAttemptOutcome,
  SaleAttemptStoreError,
  type SaleOrder,
  SaleRejectedError,
  SaleUncertainError,
} from './contracts/order.types';
import type { OrderRepository } from './order.repository';
import { OrderService } from './order.service';
import type { SaleAttemptsRepository } from './sale-attempts.repository';

const PHONE = '5586999991234';
const CYCLE = '6f1c2b8e-4a1d-4c8e-9f3a-2b7d5e0c1a90';

function setup() {
  const orders = { createSale: vi.fn(async () => 7), findRecentSale: vi.fn(async () => null) };
  const attempts = {
    begin: vi.fn(async () => undefined),
    finish: vi.fn(async () => undefined),
    statusOf: vi.fn(async () => null),
    markStale: vi.fn(async () => true),
  };
  const logger = { setContext: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const events = { record: vi.fn() };
  const trackFor = (cycleId?: string) => (event: MetricEvent) =>
    events.record({ ...event, cycleId });
  const service = new OrderService(
    orders as unknown as OrderRepository,
    attempts as unknown as SaleAttemptsRepository,
    logger as unknown as PinoLogger,
  );
  return { service, orders, attempts, logger, events, trackFor };
}

const saleOrder: SaleOrder = {
  customerId: 1,
  address: {
    street: 'Rua A',
    number: '1',
    neighborhood: 'Centro',
    city: 'Teresina',
    state: 'PI',
  },
  productId: 1,
  productName: 'P13',
  quantity: 1,
  unitPrice: 100,
  paymentType: 'PIX',
  total: 100,
};

describe('OrderService métricas', () => {
  it('grava criação e recuperação sem incluir dados do pedido', async () => {
    const { service, events, orders, trackFor } = setup();
    const track = trackFor('cycle');
    await expect(
      service.createSale(saleOrder, { cycleId: 'cycle', segment: 'recurring' }, track),
    ).resolves.toBe(7);
    expect(events.record).toHaveBeenCalledWith({
      name: 'sale',
      cycleId: 'cycle',
      outcome: 'created',
      reason: 'direct',
    });
    orders.findRecentSale.mockResolvedValueOnce(8 as never);
    await expect(service.findRecentSale(saleOrder, new Date(), track)).resolves.toBe(8);
    expect(events.record).toHaveBeenCalledWith({
      name: 'sale',
      cycleId: 'cycle',
      outcome: 'created',
      reason: 'recovered',
    });
    expect(events.record).toHaveBeenCalledTimes(2);
  });

  it('findRecentSale sem venda encontrada não grava evento', async () => {
    const { service, events, orders, trackFor } = setup();
    const since = new Date();

    await expect(service.findRecentSale(saleOrder, since, trackFor(CYCLE))).resolves.toBeNull();

    expect(orders.findRecentSale).toHaveBeenCalledExactlyOnceWith(saleOrder, since);
    expect(events.record).not.toHaveBeenCalled();
  });

  it.each([
    [new Error('segredo'), 'failed', 'unexpected'],
    [new SaleRejectedError('segredo'), 'rejected', 'unexpected'],
    [new RevgasError('unavailable', 'segredo'), 'failed', 'unavailable'],
  ])('preserva o erro de venda e registra apenas classificação', async (error, outcome, reason) => {
    const { service, events, orders, trackFor } = setup();
    orders.createSale.mockRejectedValueOnce(error);
    await expect(
      service.createSale(
        saleOrder,
        {
          cycleId: CYCLE,
          segment: 'recurring',
        },
        trackFor(CYCLE),
      ),
    ).rejects.toBe(error);
    expect(events.record).toHaveBeenCalledWith({
      name: 'sale',
      cycleId: CYCLE,
      outcome,
      reason,
    });
  });
});

const revgasEnv = {
  REVGAS_MODE: env.REVGAS_MODE,
  REVGAS_API_KEY: env.REVGAS_API_KEY,
  REVGAS_ESTABLISHMENT_ID: env.REVGAS_ESTABLISHMENT_ID,
};

describe('OrderService tentativa de venda', () => {
  afterEach(() => {
    Object.assign(env, revgasEnv);
  });

  const createSale = (error?: unknown) => {
    const ctx = setup();
    if (error !== undefined) ctx.orders.createSale.mockRejectedValueOnce(error);
    const track = ctx.trackFor(CYCLE);
    return {
      ...ctx,
      track,
      run: () => ctx.service.createSale(saleOrder, { cycleId: CYCLE, segment: 'recurring' }, track),
    };
  };

  const unknownEvent = (reason: string) => ({
    name: 'sale_outcome_unknown',
    cycleId: CYCLE,
    reason,
    isSimulated: true,
  });

  it('grava a tentativa pendente antes de criar a venda', async () => {
    const { attempts, orders, run } = createSale();

    await expect(run()).resolves.toBe(7);

    expect(attempts.begin).toHaveBeenCalledExactlyOnceWith({
      cycleId: CYCLE,
      customerId: 1,
      totalCents: 10000,
      productCode: '1',
      paymentMethodCode: 'PIX',
      customerSegment: 'recurring',
      isSimulated: true,
    });
    expect(attempts.finish).toHaveBeenCalledExactlyOnceWith(CYCLE, {
      status: 'registered',
      erpSaleId: 7,
    });
    const [begin] = attempts.begin.mock.invocationCallOrder;
    const [post] = orders.createSale.mock.invocationCallOrder;
    const [finish] = attempts.finish.mock.invocationCallOrder;
    expect(begin).toBeLessThan(post);
    expect(post).toBeLessThan(finish);
  });

  it('não cria a venda quando a tentativa não pode ser gravada', async () => {
    const { attempts, orders, logger, events, run } = createSale();
    const error = new SaleAttemptStoreError('Falha ao gravar a tentativa de venda', {
      cause: new Error('senha do banco 12345678909'),
    });
    attempts.begin.mockRejectedValueOnce(error);

    await expect(run()).rejects.toBe(error);

    expect(orders.createSale).not.toHaveBeenCalled();
    expect(attempts.finish).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledOnce();
    expect(logger.error.mock.calls[0][0]).toMatchObject({ cycleId: CYCLE });
    const logged = JSON.stringify(logger.error.mock.calls);
    expect(logged).not.toContain('12345678909');
    expect(logged).not.toContain(PHONE);
    expect(events.record).not.toHaveBeenCalledWith(
      expect.objectContaining({ name: 'sale_outcome_unknown' }),
    );
  });

  it('não cria a venda quando a tentativa não tem ciclo', async () => {
    const { service, attempts, orders, trackFor } = setup();

    await expect(
      service.createSale(saleOrder, { cycleId: undefined, segment: 'recurring' }, trackFor()),
    ).rejects.toBeInstanceOf(SaleAttemptStoreError);

    expect(attempts.begin).not.toHaveBeenCalled();
    expect(orders.createSale).not.toHaveBeenCalled();
  });

  it('timeout marca a tentativa como incerta com error_kind timeout', async () => {
    const error = new RevgasUnknownOutcomeError('timeout', 'timeout');
    const { attempts, orders, events, run } = createSale(error);

    await expect(run()).rejects.toBe(error);

    expect(orders.createSale).toHaveBeenCalledOnce();
    expect(attempts.finish).toHaveBeenCalledExactlyOnceWith(CYCLE, {
      status: 'uncertain',
      errorKind: 'timeout',
    });
    expect(events.record).toHaveBeenCalledWith(unknownEvent('timeout'));
  });

  it('resposta ilegível marca a tentativa como incerta', async () => {
    const error = new RevgasResponseError('schema', [{ path: 'id', message: 'required' }], 200);
    const { attempts, events, run } = createSale(error);

    await expect(run()).rejects.toBe(error);

    expect(attempts.finish).toHaveBeenCalledExactlyOnceWith(CYCLE, {
      status: 'uncertain',
      errorKind: 'invalid_response',
    });
    expect(events.record).toHaveBeenCalledWith(unknownEvent('invalid_response'));
  });

  it('429 no POST marca a tentativa como incerta com error_kind unavailable', async () => {
    const error = mapRevgasError(429, { message: 'too many requests' });
    const { attempts, orders, events, run } = createSale(error);

    await expect(run()).rejects.toBe(error);

    expect(orders.createSale).toHaveBeenCalledOnce();
    expect(attempts.finish).toHaveBeenCalledExactlyOnceWith(CYCLE, {
      status: 'uncertain',
      errorKind: 'unavailable',
    });
    expect(events.record).toHaveBeenCalledWith(unknownEvent('other'));
  });

  it('erro de lock no POST marca a tentativa como incerta com error_kind unavailable', async () => {
    const error = mapRevgasError(409, { message: 'Resource lock, try again' });
    const { attempts, orders, events, run } = createSale(error);

    await expect(run()).rejects.toBe(error);

    expect(orders.createSale).toHaveBeenCalledOnce();
    expect(attempts.finish).toHaveBeenCalledExactlyOnceWith(CYCLE, {
      status: 'uncertain',
      errorKind: 'unavailable',
    });
    expect(events.record).toHaveBeenCalledWith(unknownEvent('other'));
  });

  it('recusa definitiva ou validação não marcam a tentativa como incerta', async () => {
    const cases = [
      [mapRevgasError(401, {}), { status: 'failed', errorKind: 'unauthorized' }],
      [mapRevgasError(402, {}), { status: 'failed', errorKind: 'blocked' }],
      [mapRevgasError(403, {}), { status: 'failed', errorKind: 'forbidden' }],
      [mapRevgasError(404, {}), { status: 'failed', errorKind: 'not_found' }],
      [new SaleRejectedError('inválida'), { status: 'rejected', errorKind: 'validation' }],
    ] as const;
    for (const [error, outcome] of cases) {
      const { attempts, events, run } = createSale(error);

      await expect(run()).rejects.toBe(error);

      expect(attempts.finish).toHaveBeenCalledExactlyOnceWith(CYCLE, outcome);
      expect(events.record).not.toHaveBeenCalledWith(
        expect.objectContaining({ name: 'sale_outcome_unknown' }),
      );
    }
  });

  it('classifica cada tipo de RevgasError como no ADR 0011', async () => {
    const expected: Record<RevgasErrorKind, SaleAttemptOutcome> = {
      unauthorized: { status: 'failed', errorKind: 'unauthorized' },
      blocked: { status: 'failed', errorKind: 'blocked' },
      forbidden: { status: 'failed', errorKind: 'forbidden' },
      not_found: { status: 'failed', errorKind: 'not_found' },
      validation: { status: 'uncertain', errorKind: 'unexpected' },
      duplicate: { status: 'uncertain', errorKind: 'duplicate' },
      unavailable: { status: 'uncertain', errorKind: 'unavailable' },
      response: { status: 'uncertain', errorKind: 'invalid_response' },
      unknown_outcome: { status: 'uncertain', errorKind: 'unexpected' },
    };
    for (const [kind, outcome] of Object.entries(expected)) {
      const { attempts, run } = createSale(new RevgasError(kind as RevgasErrorKind, 'segredo'));

      await expect(run()).rejects.toBeInstanceOf(RevgasError);

      expect(attempts.finish).toHaveBeenCalledExactlyOnceWith(CYCLE, outcome);
    }
    for (const reason of ['timeout', 'server_error', 'network'] as const) {
      const { attempts, run } = createSale(new RevgasUnknownOutcomeError('segredo', reason));

      await expect(run()).rejects.toBeInstanceOf(RevgasUnknownOutcomeError);

      expect(attempts.finish).toHaveBeenCalledExactlyOnceWith(CYCLE, {
        status: 'uncertain',
        errorKind: reason,
      });
    }
  });

  it('devolve o número da venda quando o resultado não pode ser gravado', async () => {
    const { attempts, orders, logger, run } = createSale();
    attempts.finish.mockRejectedValueOnce(new Error('conexão perdida 12345678909'));

    await expect(run()).resolves.toBe(7);

    expect(orders.createSale).toHaveBeenCalledOnce();
    expect(logger.error).toHaveBeenCalledOnce();
    expect(logger.error.mock.calls[0][0]).toMatchObject({ cycleId: CYCLE, saleId: 7 });
    const logged = JSON.stringify(logger.error.mock.calls);
    expect(logged).not.toContain('12345678909');
    expect(logged).not.toContain(PHONE);
  });

  it('modo híbrido grava a tentativa como simulada', async () => {
    for (const [mode, isSimulated] of [
      ['hybrid', true],
      ['live', false],
    ] as const) {
      Object.assign(env, {
        REVGAS_MODE: mode,
        REVGAS_API_KEY: 'chave-de-teste',
        REVGAS_ESTABLISHMENT_ID: 1,
      });
      const { attempts, run } = createSale();

      await run();

      expect(attempts.begin).toHaveBeenCalledWith(expect.objectContaining({ isSimulated }));
    }
  });

  it('não cria a venda quando o mesmo cliente tem tentativa incerta recente em outro ciclo', async () => {
    const error = new SaleUncertainError('Tentativa incerta recente do mesmo cliente');
    const { attempts, orders, events, run } = createSale();
    attempts.begin.mockRejectedValueOnce(error);

    await expect(run()).rejects.toBe(error);

    expect(orders.createSale).not.toHaveBeenCalled();
    expect(attempts.finish).not.toHaveBeenCalled();
    expect(events.record).not.toHaveBeenCalled();
  });

  it('saleAttemptStatus lê a tentativa do ciclo da conversa', async () => {
    const { service, attempts } = setup();
    attempts.statusOf.mockResolvedValueOnce('uncertain' as never);

    await expect(service.attemptStatus(CYCLE)).resolves.toBe('uncertain');
    await expect(service.attemptStatus(undefined)).resolves.toBeNull();

    expect(attempts.statusOf).toHaveBeenCalledExactlyOnceWith(CYCLE);
  });

  it('markAttemptStale grava stale e emite sale_outcome_unknown uma vez', async () => {
    const { service, attempts, events, logger, trackFor } = setup();
    attempts.markStale.mockResolvedValueOnce(true).mockResolvedValueOnce(false);

    await service.markAttemptStale(CYCLE, trackFor(CYCLE));
    await service.markAttemptStale(CYCLE, trackFor(CYCLE));
    await service.markAttemptStale(undefined, trackFor());

    expect(attempts.markStale.mock.calls).toEqual([[CYCLE], [CYCLE]]);
    expect(events.record).toHaveBeenCalledExactlyOnceWith(unknownEvent('other'));
    expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
      { component: 'sale_attempt', event: 'sale_attempt_stale', cycleId: CYCLE, erpSaleId: null },
      expect.any(String),
    );
  });

  it('markAttemptStale engole a falha do banco e loga só o nome do erro', async () => {
    const { service, attempts, events, logger, trackFor } = setup();
    attempts.markStale.mockRejectedValueOnce(new Error('senha do banco no texto do driver'));

    await expect(service.markAttemptStale(CYCLE, trackFor(CYCLE))).resolves.toBeUndefined();

    expect(events.record).not.toHaveBeenCalled();
    expect(JSON.stringify(logger.error.mock.calls)).not.toContain('senha');
    expect(logger.error).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        event: 'sale_attempt_stale_failed',
        cycleId: CYCLE,
        error: 'Error',
      }),
      expect.any(String),
    );
  });
});
