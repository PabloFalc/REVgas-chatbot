import type { FlowTools, OrderState, StepResult } from '../../flow.types';
import { msg } from '../../messages/messages';
import { text } from '../../messages/replies';
import { nextStep } from '../../routing/next-step';
import { nextRevision } from './confirmation-revision';
import { submitSale } from './sale-submission';

export async function confirmWithFreshQuote(
  state: OrderState,
  tools: FlowTools,
): Promise<StepResult> {
  const fresh = await tools.quote(
    { id: state.customer.id, tagId: state.customer.tagId },
    state.product?.id ?? 0,
    state.payment?.type ?? '',
    state.quantity ?? 0,
    { live: true },
  );
  if (!fresh) {
    const { payment: _payment, quote: _quote, changeFor: _changeFor, ...rest } = state;
    const result = await nextStep({ ...rest, revision: nextRevision(state) }, tools);
    return { ...result, replies: [text(msg.noPriceForPayment), ...result.replies] };
  }
  if (fresh.unitPrice === state.quote?.unitPrice && fresh.total === state.quote?.total) {
    return submitSale(state, tools);
  }
  const { changeFor: _changeFor, ...rest } = state;
  const result = await nextStep({ ...rest, quote: fresh, revision: nextRevision(state) }, tools);
  return { ...result, replies: [text(msg.priceChanged), ...result.replies] };
}
