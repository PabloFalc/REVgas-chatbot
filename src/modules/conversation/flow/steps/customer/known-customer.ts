import type { FlowTools, OrderState, StepResult } from '../../flow.types';
import { msg } from '../../messages/messages';
import { text } from '../../messages/replies';
import { nextStep } from '../../routing/next-step';
import { keepOfferedProduct } from '../../understanding/free-text';
import { offerOrNext } from '../repeat.step';

async function withHistory(
  state: OrderState,
  customerId: number,
  tools: FlowTools,
): Promise<OrderState> {
  const history = await tools.customerHistory(customerId);
  const loaded: OrderState = {
    ...state,
    addresses: history.addresses,
    boughtProductIds: history.productIds,
  };
  return history.lastOrder ? { ...loaded, lastOrder: history.lastOrder } : loaded;
}

export function greeting(message: string, tools: FlowTools): string {
  return tools.mvpNotice ? msg.greetingWithNotice(message, tools.demo) : message;
}

export async function welcomeKnown(state: OrderState, tools: FlowTools): Promise<StepResult> {
  const { id, name } = state.customer;
  if (id === undefined || name === undefined) return nextStep(state, tools);
  const loaded = await withHistory(state, id, tools);
  const next = await offerOrNext(await keepOfferedProduct(loaded, tools), tools);
  return {
    state: next.state,
    replies: [text(greeting(msg.welcomeBack(name), tools)), ...next.replies],
  };
}
