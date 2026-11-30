import type { Address } from 'src/modules/address/contracts/address.types';
import type { BasePrice } from 'src/modules/catalog/contracts/catalog.types';
import type { OrderStatus } from 'src/modules/order/contracts/order.types';
import { formatMoney } from 'src/utils/money';
import { parseBrasiliaTimestamp } from 'src/utils/time/parse-brasilia-timestamp';
import type { Opening, ServiceWindow } from 'src/utils/time/service-hours';
import type { OrderState } from '../flow.types';

export function storeContact(phone?: string): string {
  return phone ? `Fale com a revenda: ${phone}.` : 'Fale direto com a revenda.';
}

export function addressLabel(address: Address): string {
  return `${address.street}, ${address.number} – ${address.neighborhood}`;
}

export function addressFull(address: Address): string {
  return `${addressLabel(address)}, ${address.city}/${address.state}`;
}

export function paymentLine(state: OrderState): string {
  const label = state.payment?.label ?? '';
  if (state.payment?.type === 'MONEY' && state.changeFor) {
    return `${label} (troco para ${formatMoney(state.changeFor)})`;
  }
  return label;
}

const WEEKDAYS = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];

export function openingWhen(opening: Opening): string {
  const [hours, minutes] = opening.time.split(':');
  const time = `${Number(hours)}h${minutes === '00' ? '' : minutes}`;
  if (opening.inDays === 0) return `hoje às ${time}`;
  if (opening.inDays === 1) return `amanhã às ${time}`;
  return `${WEEKDAYS[opening.weekday]} às ${time}`;
}

const SHORT_DAYS = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0];

export function joinList(items: string[]): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} e ${items.at(-1)}`;
}

function clock(minutes: number): string {
  const hours = String(Math.floor(minutes / 60)).padStart(2, '0');
  return `${hours}:${String(minutes % 60).padStart(2, '0')}`;
}

function dayHours(windows: ServiceWindow[], day: number): string {
  return joinList(
    windows
      .filter(window => window.day === day)
      .sort((a, b) => a.start - b.start)
      .map(window => `${clock(window.start)} às ${clock(window.end)}`),
  );
}

function dayRange(days: number[]): string {
  const names = days.map(day => SHORT_DAYS[day]);
  if (names.length <= 2) return joinList(names);
  return `${names[0]} a ${names.at(-1)}`;
}

export function formatWindows(windows: ServiceWindow[]): string {
  const groups: { days: number[]; hours: string }[] = [];
  let previous: number | null = null;
  for (const day of WEEK_ORDER) {
    const hours = dayHours(windows, day);
    if (!hours) {
      previous = null;
      continue;
    }
    const last = groups.at(-1);
    if (last && previous !== null && last.hours === hours) last.days.push(day);
    else groups.push({ days: [day], hours });
    previous = day;
  }
  return groups.map(group => `${dayRange(group.days)}, ${group.hours}`).join('; ');
}

export function priceLine({ product, minPrice, varies }: BasePrice): string {
  const price = formatMoney(minPrice);
  return `- ${product.name}: ${varies ? `a partir de ${price}` : price}`;
}

const ORDER_STATUS_LABELS = new Map([
  ['OPEN', 'recebido'],
  ['ACTIVE', 'em andamento'],
  ['CONFIRM', 'confirmado'],
  ['CHECK', 'em conferência'],
  ['WARNING', 'com pendência, um atendente vai verificar'],
]);

const DELIVERY_DATE = new Intl.DateTimeFormat('pt-BR', {
  timeZone: 'America/Sao_Paulo',
  day: '2-digit',
  month: '2-digit',
});
const DELIVERY_TIME = new Intl.DateTimeFormat('pt-BR', {
  timeZone: 'America/Sao_Paulo',
  hour: '2-digit',
  minute: '2-digit',
});

export function orderStatus(sale: OrderStatus): string {
  const label = ORDER_STATUS_LABELS.get(sale.status) ?? 'em andamento';
  const lines = [`Pedido nº ${sale.saleId}: ${label}.`];
  if (sale.delivererName) lines.push(`Entregador: ${sale.delivererName}.`);
  const delivered = parseBrasiliaTimestamp(sale.deliveredAt);
  if (!Number.isNaN(delivered)) {
    lines.push(
      `Entrega registrada em: ${DELIVERY_DATE.format(delivered)} às ${DELIVERY_TIME.format(delivered)}.`,
    );
  }
  return lines.join('\n');
}
