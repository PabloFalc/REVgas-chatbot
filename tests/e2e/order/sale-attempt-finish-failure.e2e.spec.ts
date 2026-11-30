import { randomUUID } from 'node:crypto';
import { Test, type TestingModule } from '@nestjs/testing';
import { eq, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { DatabaseModule } from 'src/infra/database/database.module';
import { DRIZZLE } from 'src/infra/database/drizzle-client';
import type * as schema from 'src/infra/database/schemas';
import { saleAttempts } from 'src/infra/database/schemas';
import { SaleAttemptsRepository } from 'src/modules/order/sale-attempts/sale-attempts.repository';

describe('Falha ao gravar o resultado da tentativa (e2e, INV-07)', () => {
  let moduleRef: TestingModule;
  let repository: SaleAttemptsRepository;
  let db: NodePgDatabase<typeof schema>;
  const cycleId = randomUUID();

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [DatabaseModule],
      providers: [SaleAttemptsRepository],
    }).compile();
    repository = moduleRef.get(SaleAttemptsRepository);
    db = moduleRef.get(DRIZZLE);
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await db.delete(saleAttempts).where(eq(saleAttempts.cycleId, cycleId));
    await moduleRef.close();
  });

  it('a linha continua pending quando o finish falha e a varredura a converte em uncertain', async () => {
    await repository.begin({
      cycleId,
      customerId: 800_555_001,
      totalCents: 11000,
      productCode: '900000101',
      paymentMethodCode: 'PIX',
      customerSegment: 'recurring',
      isSimulated: true,
    });
    vi.spyOn(db, 'update').mockImplementationOnce(() => {
      throw new Error('conexão perdida');
    });

    await expect(
      repository.finish(cycleId, { status: 'registered', erpSaleId: 4521 }),
    ).rejects.toThrow();

    expect(await repository.statusOf(cycleId)).toBe('pending');
    await db
      .update(saleAttempts)
      .set({ updatedAt: sql`now() - interval '2 minutes'` })
      .where(eq(saleAttempts.cycleId, cycleId));

    const swept = await repository.sweepStale('restart');

    expect(swept).toContainEqual({ cycleId, isSimulated: true });
    expect(await repository.statusOf(cycleId)).toBe('uncertain');
  });
});
