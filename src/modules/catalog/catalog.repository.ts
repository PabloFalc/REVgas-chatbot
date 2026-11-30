import { Inject, Injectable } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { env } from 'src/config/env';
import { RedisService } from 'src/infra/cache/redis.service';
import type { RevgasDeal } from 'src/integrations/revgas/deals/deals.schemas';
import type { RevgasEstablishment } from 'src/integrations/revgas/establishments/establishments.schemas';
import type { RevgasProduct } from 'src/integrations/revgas/products/products.schemas';
import { REVGAS_CLIENT, type RevgasClient } from 'src/integrations/revgas/revgas.client';
import { errorName } from 'src/utils/error-name';
import { DAY_SECONDS } from 'src/utils/time/duration';
import type {
  BasePrice,
  PaymentOption,
  PriceCustomer,
  Product,
  Quote,
  QuoteOptions,
} from './contracts/catalog.types';
import { isGasProduct } from './gas-product';
import { OFFERED_PAYMENT_TYPES, paymentLabel } from './payment-labels';
import { pickDeal } from './price';

const CACHE_PREFIX = 'catalog';
export const CACHE_TTL_SECONDS = DAY_SECONDS;
const PRODUCTS_PAGE_SIZE = 100;

interface CatalogData {
  products: RevgasProduct[];
  deals: RevgasDeal[];
  establishment: RevgasEstablishment | null;
}

export type CatalogKey = keyof CatalogData;

@Injectable()
export class CatalogRepository {
  constructor(
    @Inject(REVGAS_CLIENT) private readonly revgas: RevgasClient,
    private readonly cache: RedisService,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(CatalogRepository.name);
  }

  async listProducts(customer: PriceCustomer): Promise<Product[]> {
    const [products, deals, establishment] = await Promise.all([
      this.products(),
      this.deals(),
      this.establishment(),
    ]);
    const ignoreStock = establishment?.ignore_stock_check === true;

    return products
      .filter(product => isGasProduct(product.description))
      .filter(product => product.inactive !== true)
      .filter(product => ignoreStock || (product.stock_quantity ?? 0) > 0)
      .filter(product =>
        OFFERED_PAYMENT_TYPES.some(type => pickDeal(deals, product.id, type, customer) !== null),
      )
      .map(product => ({
        id: product.id,
        name: product.description,
        stock: ignoreStock ? undefined : (product.stock_quantity ?? 0),
      }))
      .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
  }

  async listPaymentOptions(): Promise<PaymentOption[]> {
    const deals = await this.deals();
    const dealt = new Set<string>(deals.map(deal => deal.payment_type));
    return OFFERED_PAYMENT_TYPES.filter(type => dealt.has(type)).map(type => ({
      type,
      label: paymentLabel(type),
    }));
  }

  async quote(
    customer: PriceCustomer,
    productId: number,
    paymentType: string,
    quantity: number,
    options: QuoteOptions = {},
  ): Promise<Quote | null> {
    const deals = options.live
      ? await this.revgas.deals.listAll({ product_id: productId, payment_type: paymentType })
      : await this.deals();
    const deal = pickDeal(deals, productId, paymentType, customer);
    if (!deal) return null;
    const unitPrice = deal.suggested_value;
    return { unitPrice, total: Math.round(unitPrice * quantity * 100) / 100 };
  }

  async basePrices(customer: PriceCustomer = {}): Promise<BasePrice[]> {
    const [products, paymentOptions] = await Promise.all([
      this.listProducts(customer),
      this.listPaymentOptions(),
    ]);
    const result: BasePrice[] = [];
    for (const product of products) {
      const quotes = await Promise.all(
        paymentOptions.map(option => this.quote(customer, product.id, option.type, 1)),
      );
      const prices = quotes.flatMap(item => (item ? [item.unitPrice] : []));
      if (prices.length === 0) continue;
      result.push({
        product,
        minPrice: Math.min(...prices),
        varies: new Set(prices).size > 1,
      });
    }
    return result;
  }

  async refresh(): Promise<CatalogKey[]> {
    const keys = Object.keys(this.loaders) as CatalogKey[];
    const results = await Promise.allSettled(
      keys.map(async key => this.store(key, await this.loaders[key]())),
    );
    return keys.filter((_, index) => results[index].status === 'rejected');
  }

  private readonly loaders: { [K in CatalogKey]: () => Promise<CatalogData[K]> } = {
    products: async () => {
      const all: RevgasProduct[] = [];
      for (let page = 1; ; page++) {
        const result = await this.revgas.products.list({
          inactive: false,
          page,
          page_size: PRODUCTS_PAGE_SIZE,
        });
        all.push(...result.data);
        const { has_next, total_count } = result.pagination;
        if (!(has_next ?? page * PRODUCTS_PAGE_SIZE < total_count)) return all;
      }
    },
    deals: () => this.revgas.deals.listAll(),
    establishment: async () => {
      const page = await this.revgas.establishments.list();
      const wanted = env.REVGAS_ESTABLISHMENT_ID;
      const found =
        wanted === undefined ? page.data[0] : page.data.find(item => item.id === wanted);
      return found ?? null;
    },
  };

  private products(): Promise<RevgasProduct[]> {
    return this.cached('products');
  }

  private deals(): Promise<RevgasDeal[]> {
    return this.cached('deals');
  }

  private establishment(): Promise<RevgasEstablishment | null> {
    return this.cached('establishment');
  }

  private async cached<K extends CatalogKey>(key: K): Promise<CatalogData[K]> {
    const hit = await this.cache
      .get<CatalogData[K]>({ prefix: CACHE_PREFIX, key })
      .catch((error: unknown) => {
        this.warnCache('Falha ao ler o catálogo do cache; consultando a API', key, error);
        return null;
      });
    if (hit !== null) return hit;
    const value = await this.loaders[key]();
    await this.store(key, value);
    return value;
  }

  private async store<K extends CatalogKey>(key: K, value: CatalogData[K]): Promise<void> {
    if (Array.isArray(value) && value.length === 0) return;
    await this.cache
      .set({ prefix: CACHE_PREFIX, key, value, ttl: CACHE_TTL_SECONDS })
      .catch((error: unknown) =>
        this.warnCache('Falha ao gravar o catálogo no cache; seguindo sem cache', key, error),
      );
  }

  private warnCache(message: string, key: CatalogKey, error: unknown): void {
    this.logger.warn({ component: 'catalog', key, error: errorName(error) }, message);
  }
}
