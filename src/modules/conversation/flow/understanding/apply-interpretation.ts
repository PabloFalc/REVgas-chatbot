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

export function applyInterpretation(
  state: OrderState,
  result: Interpretation,
  catalog: Catalog,
): { state: OrderState; notes: string[]; changedFields: CommercialField[] } | null {
  const next: OrderState = { ...state };
  const notes: string[] = [];
  let changed = false;
  const changedFields: CommercialField[] = [];

  const matched = matchProducts(result.products, catalog.products);
  const quantity =
    Number.isInteger(result.quantity) && (result.quantity ?? 0) >= 1 ? result.quantity : undefined;

  let productChanged = false;
  const keepsCurrent = matched.some(item => item.id === state.product?.id);
  if (matched.length > 0 && !keepsCurrent) {
    productChanged = true;
    changed = true;
    changedFields.push('product');
    delete next.quote;
    if (quantity === undefined) delete next.quantity;
    if (matched.length === 1) {
      next.product = matched[0];
      delete next.productCandidates;
    } else {
      delete next.product;
      next.productCandidates = matched;
    }
  }

  if (quantity !== undefined) {
    changed = true;
    if (quantity !== state.quantity) {
      changedFields.push('quantity');
      delete next.quote;
    }
    next.quantity = quantity;
  }

  if (next.product) {
    if (quantity !== undefined) notes.push(`${quantity}x ${next.product.name}`);
    else if (productChanged) notes.push(next.product.name);
  }

  const payment = matchPayment(result.payment, catalog.payments);
  if (payment) {
    changed = true;
    if (payment.type !== state.payment?.type) {
      changedFields.push('payment');
      delete next.quote;
      delete next.changeFor;
    }
    next.payment = payment;
    notes.push(payment.label);
  }

  const addressText = result.address?.trim();
  if (addressText || result.newAddress) {
    changed = true;
    changedFields.push('address');
    delete next.address;
    delete next.draftAddress;
    delete next.missingField;
    if (addressText) next.pendingAddressText = addressText;
    else delete next.pendingAddressText;
    notes.push(OTHER_ADDRESS_NOTE);
  }

  return changed ? { state: next, notes, changedFields } : null;
}
