import type { RevgasCustomer } from '../../integrations/revgas/customers/customers.schemas';
import type { RevgasSale } from '../../integrations/revgas/sales/sales.schemas';
import { onlyDigits } from '../../utils/personal-data/cpf';
import { normalizeText } from '../../utils/text';
import type { Address } from '../address/contracts/address.types';
import type { Customer, CustomerCandidate, LastOrder } from './contracts/customer.types';

interface RawAddress {
  location?: string | null;
  number?: string | null;
  neighborhood?: string | null;
  city?: string | null;
  state_federation?: string | null;
  complement?: string | null;
  landmark?: string | null;
  postal_code?: string | null;
}

export const toCustomer = (customer: RevgasCustomer): Customer => ({
  id: customer.id,
  name: customer.name ?? '',
  cpf: customer.cpf ?? null,
  tagId: customer.tag_id ?? null,
});

export const toCandidate = (customer: RevgasCustomer): CustomerCandidate => ({
  ...toCustomer(customer),
  cpf: onlyDigits(customer.cpf ?? '') || null,
});

export const toAddress = (raw: RawAddress): Address | null => {
  const street = raw.location?.trim();
  const number = raw.number?.trim();
  const neighborhood = raw.neighborhood?.trim();
  const city = raw.city?.trim();
  const state = raw.state_federation?.trim();
  if (!street || !number || !neighborhood || !city || !state) {
    return null;
  }
  const address: Address = {
    street,
    number,
    neighborhood,
    city,
    state,
  };
  if (raw.complement) {
    address.complement = raw.complement;
  }
  if (raw.landmark) {
    address.landmark = raw.landmark;
  }
  if (raw.postal_code) {
    address.postalCode = raw.postal_code;
  }
  return address;
};

const saleTime = (sale: RevgasSale): number => {
  const raw = sale.created_at ?? sale.date;
  if (typeof raw !== 'string') {
    return Number.NEGATIVE_INFINITY;
  }
  const time = Date.parse(raw.replace(' ', 'T'));
  return Number.isNaN(time) ? Number.NEGATIVE_INFINITY : time;
};

const newestFirst = (a: RevgasSale, b: RevgasSale): number => {
  const ta = saleTime(a);
  const tb = saleTime(b);
  if (ta === tb) {
    return b.id - a.id;
  }
  return ta > tb ? -1 : 1;
};

export const toLastOrder = (sales: RevgasSale[]): LastOrder | undefined => {
  const [latest] = sales.filter(sale => sale.status !== 'CANCEL').sort(newestFirst);
  const products = latest?.products ?? [];
  const payments = latest?.payments ?? [];
  const address = latest ? toAddress(latest) : null;
  if (products.length !== 1 || payments.length !== 1 || !address) {
    return undefined;
  }
  return {
    productId: products[0].product_id,
    quantity: products[0].quantity,
    paymentType: payments[0].payment_type,
    address,
  };
};

export const addressKey = (address: Address): string =>
  [address.street, address.number, address.neighborhood].map(normalizeText).join('|');
