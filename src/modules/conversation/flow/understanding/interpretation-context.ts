import type {
  Interpretation,
  InterpretContext,
} from 'src/modules/assistant/contracts/assistant.types';
import type { FlowTools, OrderState } from '../flow.types';
import { STEP_LABELS } from '../human-handoff/handoff';
import type { Catalog } from './apply-interpretation';
import { isAnswerRoute } from './intent/intent';

export const MIN_CONFIDENCE = 0.6;

export async function loadCatalog(state: OrderState, tools: FlowTools): Promise<Catalog> {
  const products =
    state.productOptions ??
    (await tools.listProducts({ id: state.customer.id, tagId: state.customer.tagId }));
  const payments = state.paymentOptions ?? (await tools.listPaymentOptions());
  return { products, payments };
}

export function contextOf(catalog: Catalog, state?: OrderState): InterpretContext {
  const context: InterpretContext = {
    products: catalog.products.map(product => product.name),
    payments: catalog.payments.map(({ type, label }) => ({ type, label })),
  };
  if (!state) return context;
  context.step = STEP_LABELS[state.step];
  const order: NonNullable<InterpretContext['order']> = {};
  if (state.product) order.product = state.product.name;
  if (state.quantity !== undefined) order.quantity = state.quantity;
  if (state.payment) order.payment = state.payment.label;
  if (Object.keys(order).length > 0) context.order = order;
  return context;
}

export async function interpretQuestion(
  state: OrderState,
  raw: string,
  tools: FlowTools,
): Promise<Interpretation | null> {
  const catalog = await loadCatalog(state, tools);
  const result = await tools.interpret(raw, contextOf(catalog, state));
  if (!result || result.confidence < MIN_CONFIDENCE || !isAnswerRoute(result)) return null;
  return result;
}
