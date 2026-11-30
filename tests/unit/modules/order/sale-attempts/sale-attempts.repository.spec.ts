import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type * as schema from 'src/infra/database/schemas';
import {
  SaleAlreadyRegisteredError,
  type SaleAttemptInput,
  SaleAttemptStoreError,
  SaleUncertainError,
} from 'src/modules/order/contracts/order.types';
import { SaleAttemptsRepository } from 'src/modules/order/sale-attempts/sale-attempts.repository';
import { describe, expect, it, vi } from 'vitest';

type Step = 'select' | 'insert' | 'update';

function setup(results: Array<unknown[] | Error>) {
  const queue = [...results];
  const calls: Array<{ step: Step; set?: Record<string, unknown>; values?: unknown }> = [];
  const chain = (step: Step) => {
    const call: { step: Step; set?: Record<string, unknown>; values?: unknown } = { step };
    calls.push(call);
    const next = queue.shift();
    const proxy: object = new Proxy(() => undefined, {
      get(_target, property) {
        if (property === 'then') {
          return (resolve: (value: unknown) => void, reject: (reason: unknown) => void) =>
            next instanceof Error ? reject(next) : resolve(next ?? []);
        }
        return (...args: unknown[]) => {
          if (property === 'set') call.set = args[0] as Record<string, unknown>;
          if (property === 'values') call.values = args[0];
          return proxy;
        };
      },
    });
    return proxy;
  };
  const db = {
    select: vi.fn(() => chain('select')),
    insert: vi.fn(() => chain('insert')),
    update: vi.fn(() => chain('update')),
  };
  const repository = new SaleAttemptsRepository(db as unknown as NodePgDatabase<typeof schema>);
  return { repository, db, calls };
}

const attempt: SaleAttemptInput = {
  cycleId: 'ciclo-1',
  customerId: 77,
  totalCents: 11_000,
  productCode: '10',
  paymentMethodCode: 'PIX',
  customerSegment: 'recurring',
  isSimulated: false,
};

describe('SaleAttemptsRepository.begin', () => {
  it('grava a tentativa como pending quando não há conflito', async () => {
    const { repository, calls } = setup([[], [{ id: 1 }]]);

    await expect(repository.begin(attempt)).resolves.toBeUndefined();

    expect(calls.map(call => call.step)).toEqual(['select', 'insert']);
    expect(calls[1].values).toEqual({ ...attempt, status: 'pending' });
  });

  it('recusa quando há tentativa incerta recente do mesmo cliente em outro ciclo', async () => {
    const { repository, calls } = setup([[{ id: 9 }]]);

    await expect(repository.begin(attempt)).rejects.toBeInstanceOf(SaleUncertainError);

    expect(calls.map(call => call.step)).toEqual(['select']);
  });

  it('reabre a tentativa do mesmo ciclo que tinha falhado', async () => {
    const { repository, calls } = setup([[], [], [{ id: 1 }]]);

    await expect(repository.begin(attempt)).resolves.toBeUndefined();

    expect(calls.map(call => call.step)).toEqual(['select', 'insert', 'update']);
    expect(calls[2].set).toMatchObject({ status: 'pending', errorKind: null, cycleId: 'ciclo-1' });
  });

  it('devolve o pedido já registrado do mesmo ciclo', async () => {
    const { repository } = setup([[], [], [], [{ status: 'registered', erpSaleId: 4521 }]]);

    const error = await repository.begin(attempt).catch(caught => caught);

    expect(error).toBeInstanceOf(SaleAlreadyRegisteredError);
    expect(error.saleId).toBe(4521);
  });

  it.each([
    ['pending', 'pending'],
    ['uncertain', 'uncertain'],
    ['rejected', 'rejected'],
  ])('tentativa %s no mesmo ciclo vira resultado incerto', async (status, expected) => {
    const { repository } = setup([[], [], [], [{ status, erpSaleId: null }]]);

    await expect(repository.begin(attempt)).rejects.toThrow(`Tentativa ${expected} neste ciclo`);
  });

  it('registrada sem número do ERP também vira resultado incerto', async () => {
    const { repository } = setup([[], [], [], [{ status: 'registered', erpSaleId: null }]]);

    await expect(repository.begin(attempt)).rejects.toBeInstanceOf(SaleUncertainError);
  });

  it('linha que sumiu entre o conflito e a leitura é tratada como pending', async () => {
    const { repository } = setup([[], [], [], []]);

    await expect(repository.begin(attempt)).rejects.toThrow('Tentativa pending neste ciclo');
  });

  it('erro do banco na consulta vira SaleAttemptStoreError com a causa', async () => {
    const cause = new Error('connection terminated');
    const { repository } = setup([cause]);

    const error = await repository.begin(attempt).catch(caught => caught);

    expect(error).toBeInstanceOf(SaleAttemptStoreError);
    expect(error.cause).toBe(cause);
  });

  it('erro do banco na gravação vira SaleAttemptStoreError', async () => {
    const { repository } = setup([[], new Error('deadlock')]);

    await expect(repository.begin(attempt)).rejects.toBeInstanceOf(SaleAttemptStoreError);
  });
});

describe('SaleAttemptsRepository.finish', () => {
  it('grava o resultado e zera os campos que não vieram', async () => {
    const { repository, calls } = setup([[]]);

    await repository.finish('ciclo-1', { status: 'registered', erpSaleId: 4521 });

    expect(calls[0].set).toMatchObject({
      status: 'registered',
      errorKind: null,
      erpSaleId: 4521,
    });
  });

  it('grava o tipo do erro quando falha', async () => {
    const { repository, calls } = setup([[]]);

    await repository.finish('ciclo-1', { status: 'uncertain', errorKind: 'timeout' });

    expect(calls[0].set).toMatchObject({
      status: 'uncertain',
      errorKind: 'timeout',
      erpSaleId: null,
    });
  });
});

describe('SaleAttemptsRepository.statusOf', () => {
  it('devolve o status da tentativa do ciclo', async () => {
    const { repository } = setup([[{ status: 'uncertain' }]]);

    await expect(repository.statusOf('ciclo-1')).resolves.toBe('uncertain');
  });

  it('devolve null quando o ciclo não tem tentativa', async () => {
    const { repository } = setup([[]]);

    await expect(repository.statusOf('ciclo-1')).resolves.toBeNull();
  });
});

describe('SaleAttemptsRepository varredura de tentativas paradas', () => {
  it('sweepStale marca como incertas e devolve os ciclos afetados', async () => {
    const rows = [{ cycleId: 'a', isSimulated: false }];
    const { repository, calls } = setup([rows]);

    await expect(repository.sweepStale('restart')).resolves.toEqual(rows);

    expect(calls[0].set).toMatchObject({ status: 'uncertain', errorKind: 'restart' });
  });

  it('markStale devolve true só quando uma tentativa parada foi marcada', async () => {
    const { repository, calls } = setup([[{ id: 1 }], []]);

    await expect(repository.markStale('ciclo-1')).resolves.toBe(true);
    await expect(repository.markStale('ciclo-1')).resolves.toBe(false);

    expect(calls[0].set).toMatchObject({ status: 'uncertain', errorKind: 'stale' });
  });
});
