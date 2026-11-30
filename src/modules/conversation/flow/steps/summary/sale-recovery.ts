import {
  type SaleAttemptStatus,
  type SaleOrder,
  STALE_ATTEMPT_SECONDS,
} from 'src/modules/order/contracts/order.types';
import type { AskFn, FlowTools, HandleFn, OrderState, StepResult } from '../../flow.types';
import { msg } from '../../messages/messages';
import { text } from '../../messages/replies';
import { nextStep } from '../../routing/next-step';
import { choiceOf, textOf } from '../../understanding/input';
import { matchOption, wordsOf } from '../../understanding/options/option-match';
import { yesNo } from '../../understanding/options/typed-answers';
import { confirmWithFreshQuote } from './fresh-quote';
import { buildOrder, saleCreated } from './sale-order';
import { saleFailed, saleRejected, saleUncertain } from './sale-outcomes';
import { readAttempt, submitSale } from './sale-submission';

const STALE_ATTEMPT_MS = STALE_ATTEMPT_SECONDS * 1000;
const RETRY_LABELS = [msg.retry, 'tenta de novo', 'tentar', 'tenta', 'tentar novamente'];

export const creatingSale: AskFn = async state => ({
  state: { ...state, step: 'creatingSale' },
  replies: [text(msg.saleInProgress)],
});

function isStale(state: OrderState, tools: FlowTools): boolean {
  const attemptAt = state.saleAttemptAt ? new Date(state.saleAttemptAt).getTime() : 0;
  return tools.now().getTime() - attemptAt >= STALE_ATTEMPT_MS;
}

async function fromAttempt(
  status: SaleAttemptStatus | null | 'unreadable',
  state: OrderState,
  tools: FlowTools,
): Promise<StepResult> {
  if (status === 'pending' && !isStale(state, tools)) {
    return { state: { ...state, step: 'creatingSale' }, replies: [text(msg.saleInProgress)] };
  }
  if (status === 'pending') await tools.markAttemptStale();
  if (status === 'registered') return submitSale(state, tools);
  if (status === 'rejected') return saleRejected(state, tools);
  if (status === 'failed' || status === null) return saleFailed(state, tools);
  return saleUncertain(state, tools);
}

export async function checkSaleAttempt(state: OrderState, tools: FlowTools): Promise<StepResult> {
  return fromAttempt(await readAttempt(tools), state, tools);
}

export const handleCreatingSale: HandleFn = async (state, _input, tools) =>
  checkSaleAttempt(state, tools);

async function recentSaleResult(
  state: OrderState,
  order: SaleOrder,
  tools: FlowTools,
): Promise<StepResult | null> {
  const since = new Date(state.saleAttemptAt ?? tools.now().toISOString());
  const existing = await tools.findRecentSale(order, since);
  if (existing === null) return null;
  return {
    state: null,
    replies: [saleCreated(existing, order.total, tools)],
    saleId: existing,
  };
}

export async function cancelAfterFailedSale(
  state: OrderState,
  tools: FlowTools,
): Promise<StepResult> {
  const order = buildOrder(state);
  if (order) {
    const recent = await recentSaleResult(state, order, tools);
    if (recent) return recent;
  }
  tools.track({ name: 'order_cancelled' });
  return { state: null, replies: [text(msg.cancelled)] };
}

function typedRetry(raw: string): boolean {
  const answer = yesNo(raw);
  if (answer !== null) return answer === 'yes';
  if (wordsOf(raw).includes('nao')) return false;
  return matchOption(raw, [{ id: 'retry', labels: RETRY_LABELS, ordinal: false }]).kind === 'match';
}

export const handleSaleFailed: HandleFn = async (state, input, tools) => {
  const raw = textOf(input);
  const retry = choiceOf(input, 'retry') === 'sale' || (raw !== null && typedRetry(raw));
  if (!retry) return saleFailed(state, tools);
  const order = buildOrder(state);
  if (!order) return nextStep(state, tools);
  const status = await readAttempt(tools);
  if (status !== 'failed' && status !== null) return fromAttempt(status, state, tools);
  const recent = await recentSaleResult(state, order, tools);
  if (recent) return recent;
  return confirmWithFreshQuote(state, tools);
};
