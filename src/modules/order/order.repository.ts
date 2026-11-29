import { Inject, Injectable } from '@nestjs/common';
import { RevgasValidationError } from 'src/core/erros/revgas/revgas.errors';
import { REVGAS_CLIENT, type RevgasClient } from 'src/integrations/revgas/revgas.client';
import type { RevgasSale } from 'src/integrations/revgas/sales/sales.schemas';
import { PAGE_SIZE } from 'src/integrations/revgas/shared/pagination';
import { parseBrasiliaTimestamp } from 'src/utils/parse-brasilia-timestamp';
import { type OrderStatus, type SaleOrder, SaleRejectedError } from './contracts/order.types';

const CHANNEL = 'WHATSAPP';
const ORIGIN = 'INTEGRATION';
const OPTION = 'NORMAL';
const MAX_RECENT_SALE_PAGES = 5;
const TOLERANCE_MS = 60_000;
const SAO_PAULO_DATE = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Sao_Paulo',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
const DAY = /^\d{4}-\d{2}-\d{2}/;

type SaleWindow = { start: number; end: number; fromDay: string; toDay: string };

const saleTimestamp = (sale: RevgasSale): number =>
  parseBrasiliaTimestamp(sale.created_at ?? sale.date);

const competenceDay = (sale: RevgasSale): string | null =>
  (sale.competence && DAY.exec(sale.competence)?.[0]) || null;

const saleMoment = (sale: RevgasSale): number => {
  const created = saleTimestamp(sale);
  if (!Number.isNaN(created)) return created;
  const day = competenceDay(sale);
  return day ? parseBrasiliaTimestamp(`${day}T00:00:00`) : Number.NaN;
};

const inWindow = (sale: RevgasSale, window: SaleWindow): boolean => {
  const created = saleTimestamp(sale);
  if (!Number.isNaN(created)) return created >= window.start && created <= window.end;
  const day = competenceDay(sale);
  return day !== null && day >= window.fromDay && day <= window.toDay;
};

@Injectable()
export class OrderRepository {
  constructor(@Inject(REVGAS_CLIENT) private readonly revgas: RevgasClient) {}

  async createSale(order: SaleOrder): Promise<number> {
    const { address } = order;
    try {
      const sale = await this.revgas.sales.create({
        location: address.street,
        number: address.number,
        neighborhood: address.neighborhood,
        city: address.city,
        state_federation: address.state,
        ...(address.complement ? { complement: address.complement } : {}),
        ...(address.landmark ? { landmark: address.landmark } : {}),
        customer_id: order.customerId,
        ...(order.observation ? { observation: order.observation } : {}),
        channel: CHANNEL,
        origin: ORIGIN,
        option: OPTION,
        products: [
          {
            product_id: order.productId,
            quantity: order.quantity,
            value: order.unitPrice,
            product_description: order.productName,
          },
        ],
        payments: [{ payment_type: order.paymentType, value: order.total }],
      });
      return sale.id;
    } catch (error) {
      if (error instanceof RevgasValidationError) throw new SaleRejectedError(error.message);
      throw error;
    }
  }

  async latestOrderStatus(customerId: number, now: Date): Promise<OrderStatus | null> {
    const since = new Date(now.getTime() - 7 * 24 * 60 * 60_000);
    const window: SaleWindow = {
      start: since.getTime(),
      end: now.getTime(),
      fromDay: SAO_PAULO_DATE.format(since),
      toDay: SAO_PAULO_DATE.format(now),
    };
    const result = await this.revgas.sales.list({
      customer_id: customerId,
      channel: CHANNEL,
      from: window.fromDay,
      to: window.toDay,
      page_size: 10,
    });
    const sale = result.data
      .filter(
        sale =>
          sale.customer_id === customerId &&
          sale.channel === CHANNEL &&
          sale.status !== 'CANCEL' &&
          inWindow(sale, window),
      )
      .sort((a, b) => saleMoment(b) - saleMoment(a) || b.id - a.id)[0];
    return sale
      ? {
          saleId: sale.id,
          status: sale.status,
          delivererName: sale.deliverer_name,
          deliveredAt: sale.delivered_at,
        }
      : null;
  }

  async findRecentSale(order: SaleOrder, since: Date): Promise<number | null> {
    const from = SAO_PAULO_DATE.format(since);
    const to = SAO_PAULO_DATE.format(new Date());
    const window: SaleWindow = {
      start: since.getTime() - TOLERANCE_MS,
      end: Number.POSITIVE_INFINITY,
      fromDay: from,
      toDay: to,
    };
    for (let page = 1; page <= MAX_RECENT_SALE_PAGES; page++) {
      const result = await this.revgas.sales.list({
        customer_id: order.customerId,
        channel: CHANNEL,
        from,
        to,
        page,
        page_size: PAGE_SIZE,
      });
      const match = result.data.find(sale => {
        if (sale.total == null || Math.abs(sale.total - order.total) >= 0.005) return false;
        const sameItem = (sale.products ?? []).some(
          item => item.product_id === order.productId && item.quantity === order.quantity,
        );
        return sameItem && inWindow(sale, window);
      });
      if (match) return match.id;
      const { has_next, total_count } = result.pagination;
      const hasNext = has_next ?? page * PAGE_SIZE < total_count;
      if (!hasNext || result.data.length === 0) break;
    }
    return null;
  }
}
