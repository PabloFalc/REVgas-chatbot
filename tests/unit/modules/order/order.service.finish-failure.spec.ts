import type { PinoLogger } from 'nestjs-pino';
import { RevgasUnknownOutcomeError } from 'src/core/errors/revgas/revgas.errors';
import { describe, expect, it, vi } from 'vitest';
import type { SaleOrder } from 'src/modules/order/contracts/order.types';
import type { OrderRepository } from 'src/modules/order/order.repository';
import { OrderService } from 'src/modules/order/order.service';
import type { SaleAttemptsRepository } from 'src/modules/order/sale-attempts/sale-attempts.repository';

const CYCLE = '6f1c2b8e-4a1d-4c8e-9f3a-2b7d5e0c1a90';

const saleOrder: SaleOrder = {
  customerId: 1,
  address: { street: 'Rua A', number: '1', neighborhood: 'Centro', city: 'Teresina', state: 'PI' },
  productId: 1,
  productName: 'P13',
  quantity: 1,
  unitPrice: 100,
  paymentType: 'PIX',
  total: 100,
};

describe('OrderService quando a gravação do resultado falha (INV-07)', () => {
  it('mantém a tentativa pendente consultável e preserva o erro original da venda', async () => {
    const original = new RevgasUnknownOutcomeError('timeout no POST', 'timeout');
    const rows = new Map<string, string>();
    const orders = {
      simulated: true,
      createSale: vi.fn(async () => {
        throw original;
      }),
      findRecentSale: vi.fn(async () => null),
    };
    const attempts = {
      begin: vi.fn(async (input: { cycleId: string }) => {
        rows.set(input.cycleId, 'pending');
      }),
      finish: vi.fn(async () => {
        throw new Error('conexão perdida');
      }),
      statusOf: vi.fn(async (cycleId: string) => rows.get(cycleId) ?? null),
      markStale: vi.fn(async () => true),
    };
    const logger = { setContext: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const service = new OrderService(
      orders as unknown as OrderRepository,
      attempts as unknown as SaleAttemptsRepository,
      logger as unknown as PinoLogger,
    );

    await expect(
      service.createSale(saleOrder, { cycleId: CYCLE, segment: 'recurring' }, vi.fn()),
    ).rejects.toBe(original);

    expect(attempts.finish).toHaveBeenCalledWith(
      CYCLE,
      expect.objectContaining({ status: 'uncertain' }),
    );
    expect(logger.error).toHaveBeenCalledOnce();
    expect(logger.error.mock.calls[0][0]).toMatchObject({
      event: 'sale_attempt_finish_failed',
      cycleId: CYCLE,
      status: 'uncertain',
    });
    await expect(service.attemptStatus(CYCLE)).resolves.toBe('pending');
  });
});
