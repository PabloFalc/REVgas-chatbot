import type {
  HandoffOrderSummary,
  HandoffOutcome,
} from 'src/modules/handoff/contracts/handoff.types';
import {
  SaleAlreadyRegisteredError,
  type SaleAttemptStatus,
  SaleAttemptStoreError,
  type SaleOrder,
  SaleRejectedError,
  SaleUncertainError,
  STALE_ATTEMPT_SECONDS,
} from 'src/modules/order/contracts/order.types';
import { formatMoney } from 'src/utils/money';
import { customerSegmentOf } from '../../customer-segment';
import {
  type AskFn,
  type FlowInput,
  type FlowTools,
  type HandleFn,
  type OrderState,
  type Step,
  type StepResult,
  ToolError,
} from '../../flow.types';
import { handoff, handoffButton, handoffSummary } from '../../handoff';
import { msg } from '../../messages/messages';
import { buttons, text } from '../../messages/replies';
import { nextStep } from '../../next-step';
import { freeText } from '../../understanding/free-text';
import { choiceOf, textOf } from '../../understanding/input';
import { matchOption, wordsOf } from '../../understanding/option-match';
import { yesNo } from '../../understanding/typed-answers';

const STALE_ATTEMPT_MS = STALE_ATTEMPT_SECONDS * 1000;

function buildOrder(state: OrderState): SaleOrder | null {
  const { customer, address, product, quantity, payment, quote } = state;
  if (customer.id === undefined || !address || !product || !quantity || !payment || !quote) {
    return null;
  }
  return {
    customerId: customer.id,
    address,
    productId: product.id,
    productName: product.name,
    quantity,
    unitPrice: quote.unitPrice,
    paymentType: payment.type,
    total: quote.total,
    ...(typeof state.changeFor === 'number'
      ? { observation: `Troco para ${formatMoney(state.changeFor)}` }
      : {}),
  };
}

function saleCreated(id: number, total: number, tools: FlowTools) {
  const created = tools.demo ? msg.demoSaleCreated(id, total) : msg.saleCreated(id, total);
  const closing = tools.mvpNotice || tools.demo ? msg.mvpNotice(tools.demo) : msg.saleClosing;
  return text(`${created}\n${closing}`);
}

const CONFIRM_REVISION = /^confirm:([1-9]\d*)(?::([^:]+))?$/;

function cycleTag(state: OrderState, tools: FlowTools): string | undefined {
  return (state.cycleId ?? tools.cycleId)?.slice(0, 8);
}

function confirmId(revision: number, tag: string | undefined): string {
  return tag ? `summary:confirm:${revision}:${tag}` : `summary:confirm:${revision}`;
}

function confirmedRevision(choice: string, tag: string | undefined): number | null {
  const match = CONFIRM_REVISION.exec(choice);
  if (!match || match[2] !== tag) return null;
  const revision = Number(match[1]);
  return Number.isSafeInteger(revision) ? revision : null;
}

const summary: AskFn = async (state, tools) => {
  const revision = state.revision ?? 1;
  return {
    state: { ...state, step: 'summary', revision },
    replies: [
      buttons(msg.summary(state), [
        { id: confirmId(revision, cycleTag(state, tools)), title: msg.confirm },
        { id: 'summary:fix', title: msg.fix },
        { id: 'summary:cancel', title: msg.cancelOrder },
      ]),
    ],
  };
};

const chooseCorrection: AskFn = async state => ({
  state: { ...state, step: 'chooseCorrection' },
  replies: [
    buttons(msg.chooseCorrection, [
      { id: 'fix:product', title: msg.fixProduct },
      { id: 'fix:address', title: msg.fixAddress },
      { id: 'fix:payment', title: msg.fixPayment },
    ]),
  ],
});

const creatingSale: AskFn = async state => ({
  state: { ...state, step: 'creatingSale' },
  replies: [text(msg.saleInProgress)],
});

const saleFailed: AskFn = async state => ({
  state: { ...state, step: 'saleFailed' },
  replies: [buttons(msg.saleFailed, [{ id: 'retry:sale', title: msg.retry }, handoffButton()])],
});

function uncertainSummary(state: OrderState): HandoffOrderSummary | null {
  const summary = handoffSummary(state);
  if (!summary) return null;
  const { customerName: _customerName, address: _address, ...rest } = summary;
  return rest;
}

async function requestUncertainHandoff(
  creating: OrderState,
  tools: FlowTools,
): Promise<HandoffOutcome> {
  try {
    return await tools.requestHandoff({
      phone: tools.phone,
      reason: 'sale_uncertain',
      summary: uncertainSummary(creating),
    });
  } catch (error) {
    if (error instanceof ToolError)
      return { status: 'unavailable', open: false, nextOpening: null };
    throw error;
  }
}

async function saleUncertain(state: OrderState, tools: FlowTools): Promise<StepResult> {
  const creating: OrderState = { ...state, step: 'creatingSale' };
  const outcome = await requestUncertainHandoff(creating, tools);
  if (outcome.status === 'unavailable') {
    return {
      state: creating,
      replies: [text(msg.saleUncertainNoAgent), text(msg.talkToStore(tools.storePhone))],
    };
  }
  const replies = [text(msg.saleUncertain)];
  if (outcome.status === 'queued' && !outcome.open) {
    replies.push(text(msg.handoffClosed(outcome.nextOpening)));
  }
  return { state: creating, replies };
}

async function saleRejected(state: OrderState, tools: FlowTools): Promise<StepResult> {
  const result = await handoff(state, tools.phone, 'sale_rejected', tools);
  return { state: null, replies: [text(msg.saleRejected), ...result.replies] };
}

export function discardDraft(tools: FlowTools): StepResult {
  tools.track({ name: 'order_cancelled' });
  return { state: null, replies: [text(msg.draftDiscarded)] };
}

async function readAttempt(tools: FlowTools): Promise<SaleAttemptStatus | null | 'unreadable'> {
  try {
    return await tools.saleAttemptStatus();
  } catch (error) {
    if (error instanceof ToolError) return 'unreadable';
    throw error;
  }
}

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

async function submitSale(state: OrderState, tools: FlowTools): Promise<StepResult> {
  const order = buildOrder(state);
  if (!order) return nextStep(state, tools);
  const attempt: OrderState = {
    ...state,
    step: 'creatingSale',
    saleAttemptAt: state.saleAttemptAt ?? tools.now().toISOString(),
  };
  await tools.checkpoint(attempt);
  try {
    const id = await tools.createSale(order, { segment: customerSegmentOf(state) });
    return { state: null, replies: [saleCreated(id, order.total, tools)], saleId: id };
  } catch (error) {
    if (!(error instanceof ToolError)) throw error;
    const cause = error.cause;
    if (cause instanceof SaleRejectedError) return saleRejected(attempt, tools);
    if (cause instanceof SaleAttemptStoreError) {
      return { state: { ...state, step: 'summary' }, replies: [text(msg.saleStoreUnavailable)] };
    }
    if (cause instanceof SaleAlreadyRegisteredError) {
      return {
        state: null,
        replies: [saleCreated(cause.saleId, order.total, tools)],
        saleId: cause.saleId,
      };
    }
    if (cause instanceof SaleUncertainError) return saleUncertain(attempt, tools);
    if ((await readAttempt(tools)) === 'failed') return saleFailed(attempt, tools);
    return saleUncertain(attempt, tools);
  }
}

async function confirmWithFreshQuote(state: OrderState, tools: FlowTools): Promise<StepResult> {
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

const FIX_LABELS = ['corrigir', 'mudar', 'alterar', 'trocar', 'errado', 'editar', 'corrige'];
const CONFIRM_LABELS = ['confirmar', 'confirma', 'confirmo', 'fechar pedido', 'finalizar'];

function typedSummaryAnswer(raw: string): 'confirm' | 'fix' | null {
  const answer = yesNo(raw);
  if (answer === 'yes') return 'confirm';
  if (answer === 'no') return 'fix';
  const found = matchOption(raw, [
    { id: 'confirm', labels: CONFIRM_LABELS, ordinal: false },
    { id: 'fix', labels: FIX_LABELS, ordinal: false },
  ]);
  return found.kind === 'match' ? (found.id as 'confirm' | 'fix') : null;
}

const handleSummary: HandleFn = async (state, input, tools) => {
  const choice = choiceOf(input, 'summary');
  if (choice?.startsWith('confirm')) {
    const confirmed = confirmedRevision(choice, cycleTag(state, tools));
    if (state.revision !== undefined && confirmed === state.revision) {
      return confirmWithFreshQuote(state, tools);
    }
    tools.track({ name: 'summary_confirmation_rejected', reason: 'stale_revision' });
    const current = await summary(state, tools);
    return { ...current, replies: [text(msg.staleConfirmation), ...current.replies] };
  }
  if (choice === 'fix') return chooseCorrection(state, tools);
  if (choice === 'cancel') return discardDraft(tools);
  const raw = textOf(input);
  if (raw === null) return summary(state, tools);
  const typed = typedSummaryAnswer(raw);
  if (typed === 'confirm') return confirmWithFreshQuote(state, tools);
  if (typed === 'fix') return chooseCorrection(state, tools);
  return freeText(state, raw, tools);
};

function nextRevision(state: OrderState): number {
  return (state.revision ?? 1) + 1;
}

function correctionChoice(id: string): FlowInput['content'] {
  return { type: 'choice', id: `fix:${id}`, title: id };
}

const handleChooseCorrection: HandleFn = async (state, input, tools) => {
  const choice = choiceOf(input, 'fix');
  if (choice === 'product') {
    const { product: _product, quantity: _quantity, quote: _quote, ...rest } = state;
    return nextStep({ ...rest, revision: nextRevision(state) }, tools);
  }
  if (choice === 'quantity') {
    const { quantity: _quantity, quote: _quote, ...rest } = state;
    return nextStep({ ...rest, revision: nextRevision(state) }, tools);
  }
  if (choice === 'address') {
    const { address: _address, ...rest } = state;
    return nextStep({ ...rest, revision: nextRevision(state) }, tools);
  }
  if (choice === 'payment') {
    const { payment: _payment, quote: _quote, changeFor: _changeFor, ...rest } = state;
    return nextStep({ ...rest, revision: nextRevision(state) }, tools);
  }
  const raw = textOf(input);
  if (raw === null) return chooseCorrection(state, tools);
  const typed = matchOption(raw, [
    { id: 'product', labels: [msg.fixProduct] },
    { id: 'address', labels: [msg.fixAddress, 'entrega'] },
    { id: 'payment', labels: [msg.fixPayment, 'forma de pagamento', 'pagar'] },
    { id: 'quantity', labels: ['quantidade', 'quantos'] },
  ]);
  if (typed.kind === 'match') {
    return handleChooseCorrection(state, { ...input, content: correctionChoice(typed.id) }, tools);
  }
  return freeText(state, raw, tools);
};

const handleCreatingSale: HandleFn = async (state, _input, tools) => checkSaleAttempt(state, tools);

async function recentSaleResult(
  state: OrderState,
  order: NonNullable<ReturnType<typeof buildOrder>>,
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

const RETRY_LABELS = [msg.retry, 'tenta de novo', 'tentar', 'tenta', 'tentar novamente'];

function typedRetry(raw: string): boolean {
  const answer = yesNo(raw);
  if (answer !== null) return answer === 'yes';
  if (wordsOf(raw).includes('nao')) return false;
  return matchOption(raw, [{ id: 'retry', labels: RETRY_LABELS, ordinal: false }]).kind === 'match';
}

const handleSaleFailed: HandleFn = async (state, input, tools) => {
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

export const asks: Partial<Record<Step, AskFn>> = {
  summary,
  chooseCorrection,
  creatingSale,
  saleFailed,
};

export const handlers: Partial<Record<Step, HandleFn>> = {
  summary: handleSummary,
  chooseCorrection: handleChooseCorrection,
  creatingSale: handleCreatingSale,
  saleFailed: handleSaleFailed,
};
