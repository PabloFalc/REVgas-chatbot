import type { PinoLogger } from 'nestjs-pino';
import type { RedisService } from 'src/infra/cache/redis.service';
import type { RevgasDeal } from 'src/integrations/revgas/deals/deals.schemas';
import type { RevgasEstablishment } from 'src/integrations/revgas/establishments/establishments.schemas';
import type { RevgasProduct } from 'src/integrations/revgas/products/products.schemas';
import type { RevgasClient } from 'src/integrations/revgas/revgas.client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CACHE_TTL_SECONDS, CatalogRepository } from 'src/modules/catalog/catalog.repository';

const envMock = vi.hoisted(() => ({ REVGAS_ESTABLISHMENT_ID: undefined as number | undefined }));
vi.mock('src/config/env', () => ({ env: envMock }));

const product = (id: number, description: string, extra: Partial<RevgasProduct> = {}) =>
  ({ id, description, stock_quantity: 10, inactive: false, ...extra }) as RevgasProduct;

const deal = (id: number, productId: number, paymentType: string, value: number) =>
  ({
    id,
    product_id: productId,
    suggested_value: value,
    minimum_value: 0,
    payment_type: paymentType,
    type: 'PAYMENT_TYPE',
    is_default: true,
  }) as RevgasDeal;

interface Data {
  products: RevgasProduct[];
  deals: RevgasDeal[];
  establishments: RevgasEstablishment[];
}

const build = (data: Partial<Data> = {}) => {
  const full: Data = {
    products: [],
    deals: [],
    establishments: [{ id: 1, ignore_stock_check: false }],
    ...data,
  };
  const productsList = vi.fn(async (query?: { page?: number; page_size?: number }) => {
    const size = query?.page_size ?? 100;
    const page = query?.page ?? 1;
    const slice = full.products.slice((page - 1) * size, page * size);
    return {
      data: slice,
      pagination: {
        page,
        count: slice.length,
        total_count: full.products.length,
        has_next: page * size < full.products.length,
      },
    };
  });
  const dealsListAll = vi.fn(async () => full.deals);
  const paymentTypesList = vi.fn(async () => []);
  const establishmentsList = vi.fn(async () => ({
    data: full.establishments,
    pagination: {
      page: 1,
      count: full.establishments.length,
      total_count: full.establishments.length,
    },
  }));
  const client = {
    products: { list: productsList },
    deals: { listAll: dealsListAll },
    paymentTypes: { list: paymentTypesList },
    establishments: { list: establishmentsList },
  } as unknown as RevgasClient;
  const logger = { setContext: vi.fn(), warn: vi.fn() };
  const store = new Map<string, unknown>();
  const cache = {
    get: vi.fn(
      async ({ prefix, key }: { prefix: string; key: string }) =>
        store.get(`${prefix}:${key}`) ?? null,
    ),
    set: vi.fn(async ({ prefix, key, value }: { prefix: string; key: string; value: unknown }) => {
      store.set(`${prefix}:${key}`, JSON.parse(JSON.stringify(value)));
    }),
  } as unknown as RedisService;
  return {
    repository: new CatalogRepository(client, cache, logger as unknown as PinoLogger),
    cache,
    logger,
    productsList,
    dealsListAll,
    paymentTypesList,
    establishmentsList,
  };
};

describe('CatalogRepository', () => {
  beforeEach(() => {
    envMock.REVGAS_ESTABLISHMENT_ID = undefined;
  });

  describe('listProducts', () => {
    it('hides inactive, out-of-stock and products without an applicable deal, sorted by name', async () => {
      const { repository } = build({
        products: [
          product(1, 'GLP 13KG'),
          product(2, 'GLP 10KG'),
          product(3, 'GLP Inativo', { inactive: true }),
          product(4, 'GLP Sem estoque', { stock_quantity: 0 }),
          product(5, 'GLP Sem acordo'),
          product(6, 'GLP Estoque nulo', { stock_quantity: null }),
        ],
        deals: [
          deal(1, 1, 'PIX', 100),
          deal(2, 2, 'PIX', 20),
          deal(3, 3, 'PIX', 1),
          deal(4, 4, 'PIX', 1),
          deal(6, 6, 'PIX', 1),
          deal(7, 5, 'VALEGAS', 1),
        ],
      });

      expect(await repository.listProducts({})).toEqual([
        { id: 2, name: 'GLP 10KG', stock: 10 },
        { id: 1, name: 'GLP 13KG', stock: 10 },
      ]);
    });

    it('lists only GLP products, hiding water, containers and accessories', async () => {
      const { repository } = build({
        products: [
          product(1, 'GLP 13KG NORMAL'),
          product(2, 'VASILHAME 13KG NORMAL'),
          product(3, 'ÁGUA MINERAL 20L'),
          product(4, 'glp 45kg ma'),
        ],
        deals: [
          deal(1, 1, 'PIX', 100),
          deal(2, 2, 'PIX', 50),
          deal(3, 3, 'PIX', 10),
          deal(4, 4, 'PIX', 400),
        ],
      });

      expect((await repository.listProducts({})).map(item => item.name)).toEqual([
        'GLP 13KG NORMAL',
        'glp 45kg ma',
      ]);
    });

    it('ignores deals of payment types the bot does not offer', async () => {
      const { repository } = build({
        products: [product(1, 'GLP 13KG')],
        deals: [deal(1, 1, 'VALEGAS', 100)],
      });

      expect(await repository.listProducts({})).toEqual([]);
    });

    it('shows products without stock when the establishment ignores the stock check', async () => {
      const { repository } = build({
        products: [product(1, 'GLP 13KG', { stock_quantity: 0 })],
        deals: [deal(1, 1, 'PIX', 100)],
        establishments: [{ id: 1, ignore_stock_check: true }],
      });

      expect(await repository.listProducts({})).toEqual([{ id: 1, name: 'GLP 13KG' }]);
    });

    it('exposes the stock and leaves it undefined when the establishment ignores the check', async () => {
      const { repository } = build({
        products: [product(1, 'GLP 13KG', { stock_quantity: 4 })],
        deals: [deal(1, 1, 'PIX', 100)],
      });

      expect(await repository.listProducts({})).toEqual([{ id: 1, name: 'GLP 13KG', stock: 4 }]);

      const ignored = build({
        products: [product(1, 'GLP 13KG', { stock_quantity: 4 })],
        deals: [deal(1, 1, 'PIX', 100)],
        establishments: [{ id: 1, ignore_stock_check: true }],
      });
      const [ignoredProduct] = await ignored.repository.listProducts({});

      expect(ignoredProduct?.stock).toBeUndefined();
    });

    it('uses the establishment from the env when defined', async () => {
      envMock.REVGAS_ESTABLISHMENT_ID = 2;
      const { repository } = build({
        products: [product(1, 'GLP 13KG', { stock_quantity: 0 })],
        deals: [deal(1, 1, 'PIX', 100)],
        establishments: [
          { id: 1, ignore_stock_check: false },
          { id: 2, ignore_stock_check: true },
        ],
      });

      expect(await repository.listProducts({})).toEqual([{ id: 1, name: 'GLP 13KG' }]);
    });

    it('uses the first establishment when the env is not defined', async () => {
      const { repository } = build({
        products: [product(1, 'GLP 13KG', { stock_quantity: 0 })],
        deals: [deal(1, 1, 'PIX', 100)],
        establishments: [
          { id: 1, ignore_stock_check: false },
          { id: 2, ignore_stock_check: true },
        ],
      });

      expect(await repository.listProducts({})).toEqual([]);
    });

    it('paginates through every products page', async () => {
      const products = Array.from({ length: 250 }, (_, index) =>
        product(index + 1, `GLP ${String(index + 1).padStart(3, '0')}`),
      );
      const { repository, productsList } = build({
        products,
        deals: products.map(item => deal(item.id, item.id, 'PIX', 10)),
      });

      expect(await repository.listProducts({})).toHaveLength(250);
      expect(productsList).toHaveBeenCalledTimes(3);
    });

    it('pagina produtos por total_count quando has_next falta', async () => {
      const products = Array.from({ length: 250 }, (_, index) =>
        product(index + 1, `GLP ${String(index + 1).padStart(3, '0')}`),
      );
      const { repository, productsList } = build({
        products,
        deals: products.map(item => deal(item.id, item.id, 'PIX', 10)),
      });
      productsList.mockImplementation(async query => {
        const page = query?.page ?? 1;
        const slice = products.slice((page - 1) * 100, page * 100);
        return {
          data: slice,
          pagination: { page, count: slice.length, total_count: products.length },
        } as unknown as Awaited<ReturnType<typeof productsList>>;
      });

      expect(await repository.listProducts({})).toHaveLength(250);
      expect(productsList).toHaveBeenCalledTimes(3);
    });
  });

  describe('listPaymentOptions', () => {
    it('offers the four allowed types in a fixed order, whatever the order of the deals', async () => {
      const { repository } = build({
        deals: [
          deal(1, 1, 'CARTAO_DE_CREDITO', 100),
          deal(2, 1, 'PIX', 100),
          deal(3, 1, 'CARTAO_DE_DEBITO', 100),
          deal(4, 1, 'MONEY', 100),
        ],
      });

      expect(await repository.listPaymentOptions()).toEqual([
        { type: 'MONEY', label: 'Dinheiro' },
        { type: 'PIX', label: 'Pix' },
        { type: 'CARTAO_DE_DEBITO', label: 'Cartão de débito' },
        { type: 'CARTAO_DE_CREDITO', label: 'Cartão de crédito' },
      ]);
    });

    it('drops types without a deal and types outside the allowed list', async () => {
      const { repository } = build({
        deals: [
          deal(1, 1, 'PIX', 100),
          deal(2, 1, 'VALEGAS', 100),
          deal(3, 1, 'TRANSFERENCIA_BANCARIA', 100),
          deal(4, 1, 'GAS_DO_POVO', 100),
        ],
      });

      expect(await repository.listPaymentOptions()).toEqual([{ type: 'PIX', label: 'Pix' }]);
    });

    it('is empty when there are no deals, without calling the payment-types endpoint', async () => {
      const { repository, paymentTypesList } = build({ deals: [] });

      expect(await repository.listPaymentOptions()).toEqual([]);
      expect(paymentTypesList).not.toHaveBeenCalled();
    });
  });

  describe('quote', () => {
    it('uses the suggested value and rounds the total to cents', async () => {
      const { repository } = build({ deals: [deal(1, 1, 'PIX', 33.333)] });

      expect(await repository.quote({}, 1, 'PIX', 3)).toEqual({ unitPrice: 33.333, total: 100 });
    });

    it('returns null when there is no applicable deal', async () => {
      const { repository } = build({ deals: [deal(1, 1, 'PIX', 100)] });

      expect(await repository.quote({}, 1, 'MONEY', 1)).toBeNull();
    });

    it('live ignora o cache e consulta só as negociações do produto e da forma', async () => {
      const { repository, dealsListAll } = build({ deals: [deal(1, 1, 'PIX', 100)] });
      await repository.quote({}, 1, 'PIX', 1);
      dealsListAll.mockResolvedValueOnce([deal(1, 1, 'PIX', 110)]);

      expect(await repository.quote({}, 1, 'PIX', 2, { live: true })).toEqual({
        unitPrice: 110,
        total: 220,
      });
      expect(dealsListAll).toHaveBeenLastCalledWith({ product_id: 1, payment_type: 'PIX' });
      expect(await repository.quote({}, 1, 'PIX', 1)).toEqual({ unitPrice: 100, total: 100 });
    });

    it('live propaga a falha da RevGás em vez de cair no preço do cache', async () => {
      const { repository, dealsListAll } = build({ deals: [deal(1, 1, 'PIX', 100)] });
      await repository.quote({}, 1, 'PIX', 1);
      dealsListAll.mockRejectedValueOnce(new Error('revgas fora'));

      await expect(repository.quote({}, 1, 'PIX', 1, { live: true })).rejects.toThrow(
        'revgas fora',
      );
    });
  });

  describe('basePrices', () => {
    it('uses the lowest base price and flags when it varies by payment type', async () => {
      const { repository } = build({
        products: [product(1, 'GLP 13KG'), product(2, 'GLP 10KG'), product(3, 'GLP Sem preço')],
        deals: [
          deal(1, 1, 'PIX', 105),
          deal(2, 1, 'MONEY', 110),
          deal(3, 2, 'PIX', 8),
          deal(4, 2, 'MONEY', 8),
        ],
      });

      expect(await repository.basePrices()).toEqual([
        { product: { id: 2, name: 'GLP 10KG', stock: 10 }, minPrice: 8, varies: false },
        { product: { id: 1, name: 'GLP 13KG', stock: 10 }, minPrice: 105, varies: true },
      ]);
    });

    it('includes deals for the customer and tag', async () => {
      const special = (id: number, value: number, extra: Partial<RevgasDeal>) =>
        ({ ...deal(id, 1, 'PIX', value), ...extra }) as RevgasDeal;
      const { repository } = build({
        products: [product(1, 'GLP 13KG')],
        deals: [
          deal(1, 1, 'PIX', 110),
          special(2, 50, { type: 'CUSTOMER', customer_id: 9, is_default: false }),
          special(3, 60, { type: 'TAG', tag_id: 4, is_default: false }),
        ],
      });

      expect(await repository.basePrices({ id: 9, tagId: 4 })).toEqual([
        { product: { id: 1, name: 'GLP 13KG', stock: 10 }, minPrice: 50, varies: false },
      ]);
    });
  });

  describe('cache', () => {
    it('does not call RevGás again on the second call', async () => {
      const {
        repository,
        productsList,
        dealsListAll,
        paymentTypesList,
        establishmentsList,
        cache,
      } = build({ products: [product(1, 'GLP 13KG')], deals: [deal(1, 1, 'PIX', 100)] });

      await repository.listProducts({});
      await repository.listProducts({});
      await repository.listPaymentOptions();
      await repository.quote({}, 1, 'PIX', 1);

      expect(productsList).toHaveBeenCalledTimes(1);
      expect(dealsListAll).toHaveBeenCalledTimes(1);
      expect(paymentTypesList).not.toHaveBeenCalled();
      expect(establishmentsList).toHaveBeenCalledTimes(1);
      const keys = vi
        .mocked(cache.set)
        .mock.calls.map(([params]) => `${params.prefix}:${params.key}`);
      expect(keys.sort()).toEqual(['catalog:deals', 'catalog:establishment', 'catalog:products']);
      expect(
        vi.mocked(cache.set).mock.calls.every(([params]) => params.ttl === CACHE_TTL_SECONDS),
      ).toBe(true);
    });

    it('não grava lista vazia de produtos no cache', async () => {
      const { repository, productsList, dealsListAll, cache } = build({ products: [], deals: [] });

      await repository.listProducts({});
      await repository.listProducts({});

      expect(productsList).toHaveBeenCalledTimes(2);
      expect(dealsListAll).toHaveBeenCalledTimes(2);
      const keys = vi
        .mocked(cache.set)
        .mock.calls.map(([params]) => `${params.prefix}:${params.key}`);
      expect(keys).toEqual(['catalog:establishment']);
    });

    it('não grava lista vazia no refresh', async () => {
      const { repository, cache } = build({ products: [], deals: [] });

      await expect(repository.refresh()).resolves.toEqual([]);

      const keys = vi
        .mocked(cache.set)
        .mock.calls.map(([params]) => `${params.prefix}:${params.key}`);
      expect(keys).toEqual(['catalog:establishment']);
    });

    it('falls back to RevGás when the cache fails', async () => {
      const { repository, productsList, cache } = build({
        products: [product(1, 'GLP 13KG')],
        deals: [deal(1, 1, 'PIX', 100)],
      });
      vi.mocked(cache.get).mockRejectedValue(new Error('ECONNREFUSED'));
      vi.mocked(cache.set).mockRejectedValue(new Error('ECONNREFUSED'));

      await expect(repository.listProducts({})).resolves.toHaveLength(1);
      expect(productsList).toHaveBeenCalledOnce();
    });

    it('com o cache fora, loga e lê da API', async () => {
      const { repository, productsList, cache, logger } = build({
        products: [product(1, 'GLP 13KG')],
        deals: [deal(1, 1, 'PIX', 100)],
      });
      vi.mocked(cache.get).mockRejectedValue(new TypeError('ECONNREFUSED'));
      vi.mocked(cache.set).mockRejectedValue(new TypeError('ECONNREFUSED'));

      await expect(repository.listProducts({})).resolves.toHaveLength(1);

      expect(productsList).toHaveBeenCalledOnce();
      expect(logger.warn).toHaveBeenCalledWith(
        { component: 'catalog', key: 'products', error: 'TypeError' },
        'Falha ao ler o catálogo do cache; consultando a API',
      );
      expect(logger.warn).toHaveBeenCalledWith(
        { component: 'catalog', key: 'products', error: 'TypeError' },
        'Falha ao gravar o catálogo no cache; seguindo sem cache',
      );
      expect(logger.warn).toHaveBeenCalledTimes(6);
    });
  });

  describe('refresh', () => {
    it('reloads every catalog key from RevGás even when the cache is warm', async () => {
      const { repository, cache, productsList, dealsListAll } = build({
        products: [product(1, 'GLP 13KG')],
        deals: [deal(1, 1, 'PIX', 100)],
      });
      await repository.listProducts({});
      vi.mocked(cache.set).mockClear();

      await expect(repository.refresh()).resolves.toEqual([]);

      expect(productsList).toHaveBeenCalledTimes(2);
      expect(dealsListAll).toHaveBeenCalledTimes(2);
      const keys = vi
        .mocked(cache.set)
        .mock.calls.map(([params]) => `${params.prefix}:${params.key}`);
      expect(keys.sort()).toEqual(['catalog:deals', 'catalog:establishment', 'catalog:products']);
    });

    it('returns the keys that failed and still stores the others', async () => {
      const { repository, cache, dealsListAll } = build({ products: [product(1, 'GLP 13KG')] });
      dealsListAll.mockRejectedValue(new Error('timeout'));

      await expect(repository.refresh()).resolves.toEqual(['deals']);

      const keys = vi
        .mocked(cache.set)
        .mock.calls.map(([params]) => `${params.prefix}:${params.key}`);
      expect(keys.sort()).toEqual(['catalog:establishment', 'catalog:products']);
    });
  });
});
