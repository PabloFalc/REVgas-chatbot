import type { PinoLogger } from 'nestjs-pino';
import { describe, expect, it, vi } from 'vitest';
import type { SaleOrder } from 'src/modules/order/contracts/order.types';
import type { OrderRepository } from 'src/modules/order/order.repository';
import { OrderService } from 'src/modules/order/order.service';
import type { SaleAttemptsRepository } from 'src/modules/order/sale-attempts/sale-attempts.repository';

describe('OrderService.createSale (caracterização, CRG-12)', () => {
  it('createSale confia no resumo confirmado: produto e pagamento fora da oferta não são revalidados aqui', async () => {
    const orders = { simulated: true, createSale: vi.fn(async () => 7) };
    const attempts = { begin: vi.fn(async () => undefined), finish: vi.fn(async () => undefined) };
    const logger = { setContext: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const service = new OrderService(
      orders as unknown as OrderRepository,
      attempts as unknown as SaleAttemptsRepository,
      logger as unknown as PinoLogger,
    );
    const outsideOffer = {
      customerId: 1,
      address: {
        street: 'Rua A',
        number: '1',
        neighborhood: 'Centro',
        city: 'Teresina',
        state: 'PI',
      },
      productId: 999,
      productName: 'Água mineral',
      quantity: 1,
      unitPrice: 10,
      paymentType: 'FIADO',
      total: 10,
    } as unknown as SaleOrder;

    const sale = await service.createSale(
      outsideOffer,
      { cycleId: '6f1c2b8e-4a1d-4c8e-9f3a-2b7d5e0c1a90', segment: 'recurring' },
      vi.fn(),
    );

    expect(sale).toBe(7);
    expect(orders.createSale).toHaveBeenCalledWith(outsideOffer);
  });
});
