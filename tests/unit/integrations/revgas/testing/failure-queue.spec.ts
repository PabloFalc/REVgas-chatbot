import {
  RevgasDuplicateError,
  type RevgasError,
  RevgasUnavailableError,
  RevgasUnknownOutcomeError,
  RevgasValidationError,
} from 'src/core/errors/revgas/revgas.errors';
import { CustomersFake } from 'src/integrations/revgas/customers/customers.fake';
import { DealsFake } from 'src/integrations/revgas/deals/deals.fake';
import { EstablishmentsFake } from 'src/integrations/revgas/establishments/establishments.fake';
import { PaymentTypesFake } from 'src/integrations/revgas/payment-types/payment-types.fake';
import { ProductsFake } from 'src/integrations/revgas/products/products.fake';
import { SalesFake } from 'src/integrations/revgas/sales/sales.fake';
import { RevgasSaleSchema } from 'src/integrations/revgas/sales/sales.schemas';
import { RevgasHttp } from 'src/integrations/revgas/shared/revgas-http';
import {
  type RevgasFailureKind,
  RevgasFailures,
} from 'src/integrations/revgas/testing/failure-queue';
import { describe, expect, it } from 'vitest';

const KINDS: RevgasFailureKind[] = [
  'timeout',
  'network',
  'duplicate',
  'validation',
  'rate_limited',
  'server_error',
  'no_data',
  'invalid_schema',
];

const saleInput = {
  location: 'Rua Exemplo',
  number: '10',
  neighborhood: 'Centro',
  city: 'Teresina',
  state_federation: 'PI',
  option: 'NORMAL' as const,
  products: [{ product_id: 1, quantity: 1, value: 100 }],
  payments: [{ payment_type: 'PIX', value: 100 }],
};

const shape = (error: unknown) => {
  const found = error as RevgasError & {
    reason?: string;
    fields?: unknown;
    existingId?: number;
    issues?: unknown[];
  };
  return {
    name: found.name,
    kind: found.kind,
    status: found.status,
    reason: found.reason,
    fields: found.fields,
    existingId: found.existingId,
    hasIssues: Array.isArray(found.issues) && found.issues.length > 0,
  };
};

type RealResponse = { status: number; body: unknown } | 'timeout' | 'network';

const REAL_RESPONSES: Record<RevgasFailureKind, RealResponse> = {
  timeout: 'timeout',
  network: 'network',
  duplicate: { status: 409, body: { message: 'duplicate object' } },
  validation: { status: 422, body: { message: 'validation error' } },
  rate_limited: { status: 429, body: { message: 'rate limited' } },
  server_error: { status: 503, body: { message: 'server error' } },
  no_data: { status: 200, body: {} },
  invalid_schema: { status: 200, body: { id: 'não é número' } },
};

async function realError(kind: RevgasFailureKind, method: 'GET' | 'POST'): Promise<unknown> {
  const response = REAL_RESPONSES[kind];
  const fetchMock = async () => {
    if (response === 'timeout') throw Object.assign(new Error('timeout'), { name: 'TimeoutError' });
    if (response === 'network') throw new TypeError('fetch failed');
    return new Response(JSON.stringify(response.body), { status: response.status });
  };
  const http = new RevgasHttp({
    baseUrl: 'https://api.test/v1',
    apiKey: 'key',
    timeoutMs: 1000,
    minIntervalMs: 0,
    logger: { info: () => undefined, warn: () => undefined },
    fetch: fetchMock as unknown as typeof fetch,
    sleep: async () => undefined,
  });
  try {
    await http.request({ method, path: '/sales', schema: RevgasSaleSchema });
  } catch (error) {
    return error;
  }
  throw new Error('a chamada real não falhou');
}

const catchError = async (work: () => Promise<unknown>): Promise<unknown> => {
  try {
    await work();
  } catch (error) {
    return error;
  }
  throw new Error('a chamada do fake não falhou');
};

describe('RevgasFailures', () => {
  it('failNext lança o erro real uma vez e volta ao normal', async () => {
    const fake = new CustomersFake();
    fake.failNext('duplicate');

    await expect(fake.get(900_000_001)).rejects.toBeInstanceOf(RevgasDuplicateError);
    await expect(fake.findByPhone('5586999991234')).resolves.toEqual([]);
  });

  it('failNext com times consome uma falha por chamada', async () => {
    const fake = new PaymentTypesFake();
    fake.failNext('server_error', 2);

    await expect(fake.list()).rejects.toBeInstanceOf(RevgasUnavailableError);
    await expect(fake.list()).rejects.toBeInstanceOf(RevgasUnavailableError);
    await expect(fake.list()).resolves.not.toHaveLength(0);
  });

  it('falhas enfileiradas saem na ordem em que foram pedidas', async () => {
    const fake = new SalesFake(new CustomersFake());
    fake.failNext('timeout');
    fake.failNext('validation');

    await expect(fake.create(saleInput)).rejects.toBeInstanceOf(RevgasUnknownOutcomeError);
    await expect(fake.create(saleInput)).rejects.toBeInstanceOf(RevgasValidationError);
    await expect(fake.create(saleInput)).resolves.toMatchObject({ status: 'OPEN' });
  });

  it('clearFailures descarta as falhas pendentes', async () => {
    const fake = new PaymentTypesFake();
    fake.failNext('network', 3);
    fake.clearFailures();

    await expect(fake.list()).resolves.not.toHaveLength(0);
  });

  describe.each(KINDS)('%s', kind => {
    it('escrita lança o mesmo erro que o cliente HTTP real', async () => {
      const fake = new SalesFake(new CustomersFake());
      fake.failNext(kind);

      const thrown = await catchError(() => fake.create(saleInput));

      expect(shape(thrown)).toEqual(shape(await realError(kind, 'POST')));
    });

    it('leitura lança o mesmo erro que o cliente HTTP real', async () => {
      const fake = new SalesFake(new CustomersFake());
      fake.failNext(kind);

      const thrown = await catchError(() => fake.get(900_001_000));

      expect(shape(thrown)).toEqual(shape(await realError(kind, 'GET')));
    });
  });

  it('no_data em listagem devolve resultado vazio como o cliente real', async () => {
    const sales = new SalesFake(new CustomersFake());
    const products = new ProductsFake();
    const deals = new DealsFake();
    const establishments = new EstablishmentsFake();
    const paymentTypes = new PaymentTypesFake();
    const customers = new CustomersFake();
    for (const fake of [sales, products, deals, establishments, paymentTypes, customers]) {
      fake.failNext('no_data');
    }
    deals.failNext('no_data');

    const emptyPage = { data: [], pagination: expect.objectContaining({ total_count: 0 }) };
    await expect(sales.list()).resolves.toMatchObject(emptyPage);
    await expect(products.list()).resolves.toMatchObject(emptyPage);
    await expect(deals.list()).resolves.toMatchObject(emptyPage);
    await expect(deals.listAll()).resolves.toEqual([]);
    await expect(establishments.list()).resolves.toMatchObject(emptyPage);
    await expect(paymentTypes.list()).resolves.toEqual([]);
    await expect(customers.findByPhone('5586999991234')).resolves.toEqual([]);
  });

  it('o erro de cadastro de cliente chega com status e tipo do cliente real', async () => {
    const fake = new CustomersFake();
    fake.failNext('duplicate');
    fake.failNext('validation');
    const input = { name: 'Maria', phones: ['5586999991234'] };

    await expect(fake.create(input)).rejects.toMatchObject({ kind: 'duplicate', status: 409 });
    await expect(fake.create(input)).rejects.toMatchObject({ kind: 'validation', status: 422 });
  });

  it('RevgasFailures isolado guarda e consome a fila', () => {
    const failures = new RevgasFailures();
    failures.failNext('timeout', 2);

    expect(failures.pending).toBe(2);
    expect(() => failures.trip('write')).toThrow(RevgasUnknownOutcomeError);
    expect(() => failures.trip('read')).toThrow(RevgasUnavailableError);
    expect(failures.pending).toBe(0);
    expect(failures.trip('read')).toBe(false);
  });
});
