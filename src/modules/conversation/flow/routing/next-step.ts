import {
  type FlowTools,
  MAX_QUANTITY,
  type OrderState,
  type Step,
  type StepResult,
} from '../flow.types';
import { handoffReply, handoffSummary } from '../human-handoff/handoff';
import { customerSegmentOf } from '../identity/customer-segment';
import { msg } from '../messages/messages';
import { text } from '../messages/replies';
import { asks } from '../steps/registry';

async function goTo(state: OrderState, step: Step, tools: FlowTools): Promise<StepResult> {
  const next = { ...state, step };
  const ask = asks[step];
  if (!ask) return { state: next, replies: [] };
  return ask(next, tools);
}

function withoutQuantity(state: OrderState): OrderState {
  const { quantity: _quantity, quote: _quote, ...rest } = state;
  return rest;
}

async function checkQuantity(state: OrderState, tools: FlowTools): Promise<StepResult | null> {
  const { product, quantity } = state;
  if (!product || quantity === undefined) return null;
  if (quantity > MAX_QUANTITY) {
    tools.track({ name: 'quantity_limit', reason: 'max' });
    const held: OrderState = {
      ...withoutQuantity(state),
      step: 'chooseQuantity',
      requestedQuantity: quantity,
    };
    const outcome = await tools.requestHandoff({
      phone: tools.phone,
      reason: 'quantity_limit',
      summary: handoffSummary(held),
    });
    const replies = [text(msg.quantityAboveMax), handoffReply(outcome, tools, 'quantity_limit')];
    if (outcome.status !== 'unavailable') return { state: held, replies };
    const result = await goTo(held, 'chooseQuantity', tools);
    return { state: result.state, replies: [...replies, ...result.replies] };
  }
  const stock = product.stock;
  if (stock !== undefined && quantity > stock) {
    tools.track({ name: 'quantity_limit', reason: 'stock' });
    const result = await goTo(withoutQuantity(state), 'chooseQuantity', tools);
    return {
      state: result.state,
      replies: [text(msg.stockLimit(stock, product.name)), ...result.replies],
    };
  }
  return null;
}

function needsChange(state: OrderState): boolean {
  if (state.payment?.type !== 'MONEY' || !state.quote) return false;
  if (state.changeFor === undefined) return true;
  return state.changeFor !== null && state.changeFor <= state.quote.total;
}

async function askAddress(state: OrderState, tools: FlowTools): Promise<StepResult> {
  if (state.draftAddress) return goTo(state, 'askAddressField', tools);
  if (state.pendingAddressText) return goTo(state, 'askNewAddress', tools);
  return goTo(state, state.addresses?.length ? 'chooseAddress' : 'askNewAddress', tools);
}

async function quoteAndAdvance(state: OrderState, tools: FlowTools): Promise<StepResult> {
  if (state.quote) return goTo(state, needsChange(state) ? 'askNeedsChange' : 'summary', tools);
  const quote = await tools.quote(
    { id: state.customer.id, tagId: state.customer.tagId },
    state.product?.id ?? 0,
    state.payment?.type ?? '',
    state.quantity ?? 0,
  );
  if (!quote) {
    const { payment: _payment, ...rest } = state;
    const result = await goTo(rest, 'choosePayment', tools);
    return { state: result.state, replies: [text(msg.noPriceForPayment), ...result.replies] };
  }
  const quoted = { ...state, quote };
  return goTo(quoted, needsChange(quoted) ? 'askNeedsChange' : 'summary', tools);
}

export async function nextStep(state: OrderState, tools: FlowTools): Promise<StepResult> {
  if (!state.address) return askAddress(state, tools);
  if (!state.product) {
    return goTo(state, state.productCandidates?.length ? 'pickProduct' : 'chooseProduct', tools);
  }
  if (!state.purchaseStarted) {
    tools.track({ name: 'purchase_started', reason: customerSegmentOf(state) });
    return nextStep({ ...state, purchaseStarted: true }, tools);
  }
  if (!state.quantity) return goTo(state, 'chooseQuantity', tools);
  const quantityResult = await checkQuantity(state, tools);
  if (quantityResult) return quantityResult;
  if (!state.payment) return goTo(state, 'choosePayment', tools);
  return quoteAndAdvance(state, tools);
}
