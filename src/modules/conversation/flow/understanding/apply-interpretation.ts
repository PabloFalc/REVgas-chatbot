import type { Interpretation } from 'src/modules/assistant/contracts/assistant.types';
import type { PaymentOption, Product } from 'src/modules/catalog/contracts/catalog.types';
import type { CommercialField } from 'src/modules/metrics/contracts/metrics.types';
import { normalizeText } from 'src/utils/text';
import type { OrderState } from '../flow.types';
import { matchProducts } from './mentioned-products';

const OTHER_ADDRESS_NOTE = 'entrega em outro endereço';

export interface Catalog {
  products: Product[];
  payments: PaymentOption[];
}

function matchPayment(value: string | undefined, payments: PaymentOption[]): PaymentOption | null {
  if (!value) return null;
  const wanted = normalizeText(value);
  return (
    payments.find(
      item => normalizeText(item.type) === wanted || normalizeText(item.label) === wanted,
    ) ?? null
  );
}

interface Applied {
  next: OrderState;
  notes: string[];
  changedFields: CommercialField[];
  changed: boolean;
}

function applyProducts(
  applied: Applied,
  state: OrderState,
  matched: Product[],
  quantity: number | undefined,
): boolean {
  const keepsCurrent = matched.some(item => item.id === state.product?.id);
  if (matched.length === 0 || keepsCurrent) return false;
  const { next } = applied;
  applied.changed = true;
  applied.changedFields.push('product');
  delete next.quote;
  if (quantity === undefined) delete next.quantity;
  if (matched.length === 1) {
    next.product = matched[0];
    delete next.productCandidates;
  } else {
    delete next.product;
    next.productCandidates = matched;
  }
  return true;
}

function applyQuantity(applied: Applied, state: OrderState, quantity: number | undefined): void {
  if (quantity === undefined) return;
  applied.changed = true;
  if (quantity !== state.quantity) {
    applied.changedFields.push('quantity');
    delete applied.next.quote;
  }
  applied.next.quantity = quantity;
}

function applyPayment(applied: Applied, state: OrderState, payment: PaymentOption | null): void {
  if (!payment) return;
  const { next } = applied;
  applied.changed = true;
  if (payment.type !== state.payment?.type) {
    applied.changedFields.push('payment');
    delete next.quote;
    delete next.changeFor;
  }
  next.payment = payment;
  applied.notes.push(payment.label);
}

function applyAddress(applied: Applied, result: Interpretation): void {
  const addressText = result.address?.trim();
  if (!addressText && !result.newAddress) return;
  const { next } = applied;
  applied.changed = true;
  applied.changedFields.push('address');
  delete next.address;
  delete next.draftAddress;
  delete next.missingField;
  if (addressText) next.pendingAddressText = addressText;
  else delete next.pendingAddressText;
  applied.notes.push(OTHER_ADDRESS_NOTE);
}

export function applyInterpretation(
  state: OrderState,
  result: Interpretation,
  catalog: Catalog,
): { state: OrderState; notes: string[]; changedFields: CommercialField[] } | null {
  const applied: Applied = { next: { ...state }, notes: [], changedFields: [], changed: false };
  const matched = matchProducts(result.products, catalog.products);
  const quantity =
    Number.isInteger(result.quantity) && (result.quantity ?? 0) >= 1 ? result.quantity : undefined;

  const productChanged = applyProducts(applied, state, matched, quantity);
  applyQuantity(applied, state, quantity);
  if (applied.next.product) {
    if (quantity !== undefined) applied.notes.push(`${quantity}x ${applied.next.product.name}`);
    else if (productChanged) applied.notes.push(applied.next.product.name);
  }
  applyPayment(applied, state, matchPayment(result.payment, catalog.payments));
  applyAddress(applied, result);

  if (!applied.changed) return null;
  return { state: applied.next, notes: applied.notes, changedFields: applied.changedFields };
}
