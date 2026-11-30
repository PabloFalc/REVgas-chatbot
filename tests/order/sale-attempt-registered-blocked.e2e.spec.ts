import { randomUUID } from 'node:crypto';
import { Test, type TestingModule } from '@nestjs/testing';
import { inArray, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { PinoLogger } from 'nestjs-pino';
import { DatabaseModule } from 'src/infra/database/database.module';
import { DRIZZLE } from 'src/infra/database/drizzle-client';
import type * as schema from 'src/infra/database/schemas';
import { saleAttempts } from 'src/infra/database/schemas';
import type { SaleOrder } from 'src/modules/order/contracts/order.types';
import type { OrderRepository } from 'src/modules/order/order.repository';
import { OrderService } from 'src/modules/order/order.service';
import { SaleAttemptsRepository } from 'src/modules/order/sale-attempts/sale-attempts.repository';

const CUSTOMER_ID = 800_555_002;

const order: SaleOrder = {
  customerId: CUSTOMER_ID,
  address: { street: 'Rua A', number: '1', neighborhood: 'Centro', city: 'Teresina', state: 'PI' },
  productId: 900000101,
  productName: 'P13',
  quantity: 1,
  unitPrice: 110,
  paymentType: 'PIX',
  total: 110,
};

describe('QE-021: venda registrada cujo resultado não foi gravado (e2e)', () => {
  let moduleRef: TestingModule;
  let attempts: SaleAttemptsRepository;
  let db: NodePgDatabase<typeof schema>;
  let service: OrderService;
  const cycles = [randomUUID(), randomUUID()];

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [DatabaseModule],
      providers: [SaleAttemptsRepository],
    }).compile();
    attempts = moduleRef.get(SaleAttemptsRepository);
    db = moduleRef.get(DRIZZLE);
    const erp = { simulated: true, createSale: async () => 4521 };
    const logger = { setContext: () => undefined, warn: () => undefined, error: () => undefined };
    service = new OrderService(
      erp as unknown as OrderRepository,
      attempts,
      logger as unknown as PinoLogger,
    );
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await db.delete(saleAttempts).where(inArray(saleAttempts.cycleId, cycles));
    await moduleRef.close();
  });

  it.fails('QE-021 o cliente com venda já registrada no ERP não fica bloqueado para a próxima compra', async () => {
    vi.spyOn(attempts, 'finish').mockRejectedValueOnce(new Error('conexão perdida'));

    await expect(
      service.createSale(order, { cycleId: cycles[0], segment: 'recurring' }, vi.fn()),
    ).resolves.toBe(4521);
    await db
      .update(saleAttempts)
      .set({ updatedAt: sql`now() - interval '2 minutes'` })
      .where(inArray(saleAttempts.cycleId, [cycles[0]]));
    await attempts.sweepStale('stale');

    await expect(
      service.createSale(order, { cycleId: cycles[1], segment: 'recurring' }, vi.fn()),
    ).resolves.toBe(4521);
  });
});
