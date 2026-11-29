import { RevgasUnavailableError, RevgasValidationError } from 'src/core/erros/revgas/revgas.errors';
import { CustomersFake } from 'src/integrations/revgas/customers/customers.fake';
import type { RevgasClient } from 'src/integrations/revgas/revgas.client';
import { SalesFake } from 'src/integrations/revgas/sales/sales.fake';
import type { RevgasSale } from 'src/integrations/revgas/sales/sales.schemas';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type SaleOrder, SaleRejectedError } from './contracts/order.types';
import { OrderRepository } from './order.repository';

const order: SaleOrder = {
  customerId: 7,
  address: {
    street: 'Rua A',
    number: '10',
    neighborhood: 'Centro',
    city: 'Teresina',
    state: 'PI',
    complement: 'Apto 2',
    landmark: 'Perto da praça',
  },
  productId: 3,
  productName: 'Gás P13',
  quantity: 2,
  unitPrice: 100,
  paymentType: 'PIX',
  total: 200,
};

const sale = (
  id: number,
  total: number | null,
  date?: string | null,
  products: { product_id: number; quantity: number }[] = [{ product_id: 3, quantity: 2 }],
  created_at?: string | null,
) => ({ id, status: 'OPEN', total, date, created_at, products }) as RevgasSale;

const build = (sales: RevgasSale[] = []) => {
  const create = vi.fn(async () => ({ id: 99 }) as RevgasSale);
  const list = vi.fn(async () => ({
    data: sales,
    pagination: {
      page: 1,
      count: sales.length,
      total_count: sales.length,
      has_next: false as boolean | undefined,
    },
  }));
  const client = { sales: { create, list } } as unknown as RevgasClient;
  return { repository: new OrderRepository(client), create, list };
};

describe('OrderRepository', () => {
  describe('createSale', () => {
    it('sends address, customer, product, payment and channel and returns the id', async () => {
      const { repository, create } = build();
      const id = await repository.createSale({ ...order, observation: 'Portão azul' });
      expect(id).toBe(99);
      expect(create).toHaveBeenCalledWith({
        location: 'Rua A',
        number: '10',
        neighborhood: 'Centro',
        city: 'Teresina',
        state_federation: 'PI',
        complement: 'Apto 2',
        landmark: 'Perto da praça',
        customer_id: 7,
        observation: 'Portão azul',
        channel: 'WHATSAPP',
        origin: 'INTEGRATION',
        option: 'NORMAL',
        products: [{ product_id: 3, quantity: 2, value: 100, product_description: 'Gás P13' }],
        payments: [{ payment_type: 'PIX', value: 200 }],
      });
    });

    it('corpo da venda envia origin e option', async () => {
      const { repository, create } = build();
      await repository.createSale(order);
      const input = (create.mock.calls[0] as unknown[])[0] as Record<string, unknown>;
      expect(input).toMatchObject({ origin: 'INTEGRATION', option: 'NORMAL' });
    });

    it('omits the observation when absent', async () => {
      const { repository, create } = build();
      await repository.createSale(order);
      const input = (create.mock.calls[0] as unknown[])[0] as Record<string, unknown>;
      expect(input).not.toHaveProperty('observation');
    });

    it('maps a validation rejection to SaleRejectedError', async () => {
      const { repository, create } = build();
      create.mockRejectedValue(new RevgasValidationError('invalid', [], 422));
      await expect(repository.createSale(order)).rejects.toBeInstanceOf(SaleRejectedError);
      expect(create).toHaveBeenCalledTimes(1);
    });

    it('does not retry on failure and rethrows', async () => {
      const { repository, create } = build();
      create.mockRejectedValue(new RevgasUnavailableError('down', 503));
      await expect(repository.createSale(order)).rejects.toBeInstanceOf(RevgasUnavailableError);
      expect(create).toHaveBeenCalledTimes(1);
    });
  });

  describe('latestOrderStatus', () => {
    const now = new Date('2026-10-21T15:00:00Z');
    const recent = (id: number, overrides: Partial<RevgasSale> = {}): RevgasSale => ({
      id,
      status: 'OPEN',
      customer_id: 7,
      channel: 'WHATSAPP',
      created_at: '2026-10-21T12:00:00-03:00',
      ...overrides,
    });

    it('consulta janela recente e retorna só a venda válida mais recente', async () => {
      const { repository, list } = build([
        recent(1, { created_at: '2026-10-20T12:00:00-03:00' }),
        recent(2, { status: 'CANCEL' }),
        recent(3, { channel: 'DISK' }),
        recent(4, { customer_id: 9 }),
        recent(5, { created_at: '2026-10-01T12:00:00-03:00' }),
        recent(6, { created_at: '2026-10-22T12:00:00-03:00' }),
        recent(7, { deliverer_name: 'José', delivered_at: '2026-10-21T15:00:00Z' }),
      ]);
      await expect(repository.latestOrderStatus(7, now)).resolves.toEqual({
        saleId: 7,
        status: 'OPEN',
        delivererName: 'José',
        deliveredAt: '2026-10-21T15:00:00Z',
      });
      expect(list).toHaveBeenCalledWith({
        customer_id: 7,
        channel: 'WHATSAPP',
        from: '2026-10-14',
        to: '2026-10-21',
        page_size: 10,
      });
    });

    it('latestOrderStatus encontra venda sem created_at nem date', async () => {
      const undated = (id: number, overrides: Partial<RevgasSale> = {}) =>
        recent(id, { created_at: undefined, competence: '2026-10-21', ...overrides });
      const { repository } = build([
        undated(1, { competence: '2026-10-20' }),
        undated(2, { status: 'CANCEL' }),
        undated(3, { channel: 'DISK' }),
        undated(4, { customer_id: 9 }),
        undated(5, { deliverer_name: 'José' }),
        undated(6, { competence: '2026-10-13' }),
        undated(7, { competence: '2026-10-22' }),
        undated(8, { competence: null }),
      ]);
      await expect(repository.latestOrderStatus(7, now)).resolves.toEqual({
        saleId: 5,
        status: 'OPEN',
        delivererName: 'José',
        deliveredAt: undefined,
      });
    });

    it('vendas sem timestamp com a mesma competence desempatam pelo maior id', async () => {
      const { repository } = build([
        recent(10, { created_at: undefined, competence: '2026-10-21' }),
        recent(11, { created_at: undefined, competence: '2026-10-21' }),
      ]);
      await expect(repository.latestOrderStatus(7, now)).resolves.toMatchObject({ saleId: 11 });
    });

    it('venda sem timestamp no primeiro dia da janela entra pela competence', async () => {
      const { repository } = build([
        recent(1, { created_at: undefined, competence: '2026-10-14' }),
      ]);
      await expect(repository.latestOrderStatus(7, now)).resolves.toMatchObject({ saleId: 1 });
    });

    it('com created_at presente, ignora a competence na janela', async () => {
      const { repository } = build([
        recent(1, { created_at: '2026-10-01T12:00:00-03:00', competence: '2026-10-21' }),
        recent(2, { created_at: '2026-10-22T12:00:00-03:00', competence: '2026-10-21' }),
      ]);
      await expect(repository.latestOrderStatus(7, now)).resolves.toBeNull();
    });

    it('encontra a venda do simulador sem timestamps nas duas consultas', async () => {
      const sales = new SalesFake(new CustomersFake(), () => now.getTime(), {
        omitTimestamps: true,
      });
      const repository = new OrderRepository({ sales } as unknown as RevgasClient);
      const id = await repository.createSale(order);
      await expect(repository.latestOrderStatus(7, now)).resolves.toMatchObject({ saleId: id });
      vi.useFakeTimers();
      vi.setSystemTime(now);
      await expect(repository.findRecentSale(order, now)).resolves.toBe(id);
      vi.useRealTimers();
    });

    it('sem venda recente retorna null', async () => {
      await expect(
        build([recent(1, { status: 'CANCEL' })]).repository.latestOrderStatus(7, now),
      ).resolves.toBeNull();
    });

    it('propaga falha da RevGás sem repetir a chamada', async () => {
      const { repository, list } = build();
      list.mockRejectedValue(new RevgasUnavailableError('down', 503));
      await expect(repository.latestOrderStatus(7, now)).rejects.toBeInstanceOf(
        RevgasUnavailableError,
      );
      expect(list).toHaveBeenCalledTimes(1);
    });
  });

  describe('findRecentSale', () => {
    const since = new Date('2026-10-21T15:00:00.000Z');

    afterEach(() => vi.useRealTimers());

    it('lists by customer, channel and the Sao Paulo date of since', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-10-23T01:30:00.000Z'));
      const { repository, list } = build();
      await repository.findRecentSale(order, new Date('2026-10-22T01:30:00.000Z'));
      expect(list).toHaveBeenCalledWith({
        customer_id: 7,
        channel: 'WHATSAPP',
        from: '2026-10-21',
        to: '2026-10-22',
        page: 1,
        page_size: 100,
      });
    });

    it('returns the id of a sale with the same total created after since', async () => {
      const { repository } = build([
        sale(1, 150, '2026-10-21T15:01:00.000Z'),
        sale(2, 200, '2026-10-21T15:02:00.000Z'),
      ]);
      expect(await repository.findRecentSale(order, since)).toBe(2);
    });

    it('accepts a sale up to 60 seconds before since', async () => {
      const { repository } = build([sale(5, 200, '2026-10-21T14:59:30.000Z')]);
      expect(await repository.findRecentSale(order, since)).toBe(5);
    });

    it('ignores a sale older than since minus 60 seconds', async () => {
      const { repository } = build([sale(5, 200, '2026-10-21T14:58:00.000Z')]);
      expect(await repository.findRecentSale(order, since)).toBeNull();
    });

    it('ignores sales whose date is missing or invalid', async () => {
      const { repository } = build([sale(6, 200, null), sale(7, 200, 'lixo')]);
      expect(await repository.findRecentSale(order, since)).toBeNull();
      const other = build([sale(7, 200, 'lixo')]);
      expect(await other.repository.findRecentSale(order, since)).toBeNull();
    });

    it('reads a zoneless datetime as Sao Paulo time', async () => {
      const { repository } = build([sale(8, 200, '2026-10-21 12:00:05')]);
      expect(await repository.findRecentSale(order, since)).toBe(8);
    });

    it('rejects a zoneless datetime 10 minutes before since', async () => {
      const { repository } = build([sale(8, 200, '2026-10-21T11:50:00')]);
      expect(await repository.findRecentSale(order, since)).toBeNull();
    });

    it('ignores a date-only value', async () => {
      const { repository } = build([sale(9, 200, '2026-10-21')]);
      expect(await repository.findRecentSale(order, since)).toBeNull();
    });

    it('still honors an ISO datetime with an explicit offset', async () => {
      const { repository } = build([sale(10, 200, '2026-10-21T12:00:05-03:00')]);
      expect(await repository.findRecentSale(order, since)).toBe(10);
      const old = build([sale(10, 200, '2026-10-21T11:50:00-03:00')]);
      expect(await old.repository.findRecentSale(order, since)).toBeNull();
    });

    it('ignores a sale with the same total but a different product', async () => {
      const { repository } = build([
        sale(11, 200, '2026-10-21T15:01:00.000Z', [{ product_id: 4, quantity: 2 }]),
      ]);
      expect(await repository.findRecentSale(order, since)).toBeNull();
    });

    it('ignores a sale with the same total and product but a different quantity', async () => {
      const { repository } = build([
        sale(12, 200, '2026-10-21T15:01:00.000Z', [{ product_id: 3, quantity: 1 }]),
      ]);
      expect(await repository.findRecentSale(order, since)).toBeNull();
    });

    it('ignores a sale without products', async () => {
      const { repository } = build([sale(13, 200, null, [])]);
      expect(await repository.findRecentSale(order, since)).toBeNull();
    });

    it('ignores matching total, product and quantity when the date is missing', async () => {
      const { repository } = build([
        sale(14, 200, undefined, [
          { product_id: 9, quantity: 1 },
          { product_id: 3, quantity: 2 },
        ]),
      ]);
      expect(await repository.findRecentSale(order, since)).toBeNull();
    });

    it('uses created_at over date when both are present', async () => {
      const inside = build([
        sale(20, 200, '2026-10-20T10:00:00-03:00', undefined, '2026-10-21T12:01:00-03:00'),
      ]);
      expect(await inside.repository.findRecentSale(order, since)).toBe(20);
      const outside = build([
        sale(21, 200, '2026-10-21T12:01:00-03:00', undefined, '2026-10-20T10:00:00-03:00'),
      ]);
      expect(await outside.repository.findRecentSale(order, since)).toBeNull();
    });

    it('falls back to date when created_at is absent', async () => {
      const { repository } = build([sale(22, 200, '2026-10-21T12:01:00-03:00', undefined, null)]);
      expect(await repository.findRecentSale(order, since)).toBe(22);
      const old = build([sale(23, 200, '2026-10-20T10:00:00-03:00')]);
      expect(await old.repository.findRecentSale(order, since)).toBeNull();
    });

    it('findRecentSale casa venda sem timestamp pelo dia de competência', async () => {
      const { repository } = build([
        { ...sale(30, 150, undefined), competence: '2026-10-21' },
        { ...sale(31, 200, undefined), competence: '2026-10-21' },
      ]);
      expect(await repository.findRecentSale(order, since)).toBe(31);
    });

    it('findRecentSale não casa venda de outro dia sem timestamp', async () => {
      const { repository } = build([
        { ...sale(32, 200, undefined), competence: '2026-10-20' },
        { ...sale(33, 200, null), competence: null },
        { ...sale(34, 200, undefined), competence: 'lixo' },
      ]);
      expect(await repository.findRecentSale(order, since)).toBeNull();
    });

    it('sem timestamp, não casa venda do dia com outro produto', async () => {
      const { repository } = build([
        { ...sale(35, 200, undefined, [{ product_id: 4, quantity: 2 }]), competence: '2026-10-21' },
      ]);
      expect(await repository.findRecentSale(order, since)).toBeNull();
    });

    it('sem timestamp, casa competence do dia seguinte quando a tentativa virou a meia-noite', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-10-22T03:05:00.000Z'));
      const { repository } = build([{ ...sale(36, 200, undefined), competence: '2026-10-22' }]);
      expect(await repository.findRecentSale(order, new Date('2026-10-22T02:59:50.000Z'))).toBe(36);
    });

    it('com created_at presente, mantém a tolerância de 60 s', async () => {
      const old = build([
        {
          ...sale(37, 200, undefined, undefined, '2026-10-21T14:58:00.000Z'),
          competence: '2026-10-21',
        },
      ]);
      expect(await old.repository.findRecentSale(order, since)).toBeNull();
      const inside = build([
        {
          ...sale(38, 200, undefined, undefined, '2026-10-21T14:59:30.000Z'),
          competence: '2026-10-21',
        },
      ]);
      expect(await inside.repository.findRecentSale(order, since)).toBe(38);
    });

    it('encontra uma venda na segunda página sem has_next', async () => {
      const { repository, list } = build();
      list
        .mockResolvedValueOnce({
          data: [sale(1, 150, '2026-10-21T15:01:00Z')],
          pagination: { page: 1, count: 100, total_count: 101, has_next: undefined },
        })
        .mockResolvedValueOnce({
          data: [sale(2, 200, '2026-10-21T15:01:00Z')],
          pagination: { page: 2, count: 1, total_count: 101, has_next: false },
        });
      expect(await repository.findRecentSale(order, since)).toBe(2);
      expect(list).toHaveBeenNthCalledWith(2, expect.objectContaining({ page: 2, page_size: 100 }));
    });

    it('limita a busca a cinco páginas', async () => {
      const { repository, list } = build();
      list.mockResolvedValue({
        data: [sale(1, 150, '2026-10-21T15:01:00Z')],
        pagination: { page: 1, count: 100, total_count: 1000, has_next: true },
      });
      expect(await repository.findRecentSale(order, since)).toBeNull();
      expect(list).toHaveBeenCalledTimes(5);
    });

    it('para em página vazia mesmo com has_next', async () => {
      const { repository, list } = build();
      list.mockResolvedValue({
        data: [],
        pagination: { page: 1, count: 0, total_count: 1000, has_next: true },
      });
      expect(await repository.findRecentSale(order, since)).toBeNull();
      expect(list).toHaveBeenCalledTimes(1);
    });

    it('returns null when nothing matches', async () => {
      const { repository } = build([sale(1, 150, '2026-10-21T15:01:00.000Z')]);
      expect(await repository.findRecentSale(order, since)).toBeNull();
    });
  });
});
