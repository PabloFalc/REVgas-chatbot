import type { PaymentOption } from 'src/modules/catalog/contracts/catalog.types';
import { parseMoney } from 'src/utils/money';
import { normalizeText } from 'src/utils/text';
import type { AskFn, FlowTools, HandleFn, OrderState, Step } from '../flow.types';
import { offer } from '../human-handoff/handoff';
import { msg } from '../messages/messages';
import { buttons, list, text } from '../messages/replies';
import { nextStep } from '../routing/next-step';
import { freeText, freeTextOr, reaskAmbiguous } from '../understanding/free-text';
import { choiceOf, textOf } from '../understanding/input';
import { matchOption } from '../understanding/options/option-match';
import { isSkip, yesNo } from '../understanding/options/typed-answers';

const BUTTON_LIMIT = 3;
const CHANGE_FILLERS = new Set(['reais', 'real', 'pra', 'para', 'troco', 'de', 'o', 'os', 'e']);

const MONEY_TEXT = /^\s*(?:r\$)?[\s\d.,]*$/i;
const MONEY_TOKEN = /^\d[\d.,]*$/;

function parseChange(raw: string): number | null {
  if (MONEY_TEXT.test(raw)) {
    const tokens = raw.replace(/r\$/gi, ' ').trim().split(/\s+/).filter(Boolean);
    return tokens.length === 1 ? parseMoney(tokens[0]) : null;
  }
  const words = normalizeText(raw)
    .replace(/r\$/g, ' ')
    .split(/\s+/)
    .filter(word => word && !CHANGE_FILLERS.has(word));
  if (words.length !== 1 || !MONEY_TOKEN.test(words[0])) return null;
  return parseMoney(words[0]);
}

function splitChange(raw: string): { head: string; tail: string } | null {
  const at = raw.search(/\btroco\b/i);
  if (at <= 0) return null;
  return parseChange(raw.slice(at)) === null
    ? null
    : { head: raw.slice(0, at), tail: raw.slice(at) };
}

async function pricedOptions(
  state: OrderState,
  tools: FlowTools,
): Promise<{ options: PaymentOption[]; listed: number }> {
  const all = await tools.listPaymentOptions();
  const { product } = state;
  if (!product) return { options: all, listed: all.length };
  const customer = { id: state.customer.id, tagId: state.customer.tagId };
  const quantity = state.quantity ?? 1;
  const quotes = await Promise.all(
    all.map(option => tools.quote(customer, product.id, option.type, quantity)),
  );
  return { options: all.filter((_, index) => quotes[index] !== null), listed: all.length };
}

const PAYMENT_ALIASES: Record<string, string[]> = { MONEY: ['especie', 'cash'] };

function typedPayment(raw: string, options: PaymentOption[]) {
  return matchOption(
    raw,
    options.map(option => ({
      id: option.type,
      labels: [
        option.label,
        option.type.replace(/_/g, ' '),
        ...(PAYMENT_ALIASES[option.type] ?? []),
      ],
    })),
  );
}

const choosePayment: AskFn = async (state, tools) => {
  const { options, listed } = await pricedOptions(state, tools);
  if (options.length === 0) {
    tools.track({ name: 'payment_options_unavailable', amount: listed });
    return { state, replies: [offer(msg.noPaymentOption)] };
  }
  const next = { ...state, step: 'choosePayment' as Step, paymentOptions: options };
  const entries = options.map(option => ({ id: `pay:${option.type}`, title: option.label }));
  const reply =
    options.length <= BUTTON_LIMIT
      ? buttons(msg.choosePayment, entries)
      : list(msg.choosePayment, msg.viewPayments, entries);
  return { state: next, replies: [reply] };
};

const handleChoosePayment: HandleFn = async (state, input, tools) => {
  const choice = choiceOf(input, 'pay');
  const payment: PaymentOption | undefined =
    choice === null ? undefined : state.paymentOptions?.find(option => option.type === choice);
  if (!payment) {
    const raw = textOf(input);
    if (raw === null) return choosePayment(state, tools);
    const split = splitChange(raw);
    const typed = typedPayment(split?.head ?? raw, state.paymentOptions ?? []);
    if (typed.kind === 'ambiguous') return reaskAmbiguous(state, tools);
    const picked =
      typed.kind === 'match'
        ? state.paymentOptions?.find(option => option.type === typed.id)
        : undefined;
    if (!picked) return freeText(state, raw, tools);
    const { quote: _picked, changeFor: _change, ...kept } = state;
    const next = await nextStep({ ...kept, payment: picked }, tools);
    if (!split || next.state?.step !== 'askNeedsChange') return next;
    const asking = { ...next.state, step: 'askChangeAmount' as Step };
    return handleAskChangeAmount(
      asking,
      { ...input, content: { type: 'text', text: split.tail } },
      tools,
    );
  }
  const { quote: _quote, changeFor: _changeFor, ...rest } = state;
  return nextStep({ ...rest, payment }, tools);
};

const askNeedsChange: AskFn = async state => ({
  state: { ...state, step: 'askNeedsChange' },
  replies: [
    buttons(msg.askNeedsChange(state.quote?.total ?? 0), [
      { id: 'change:no', title: msg.noChangeNeeded },
      { id: 'change:yes', title: msg.needsChange },
    ]),
  ],
});

const askChangeAmount: AskFn = async state => ({
  state: { ...state, step: 'askChangeAmount' },
  replies: [text(msg.askChangeAmount)],
});

const handleAskNeedsChange: HandleFn = async (state, input, tools) => {
  const choice = choiceOf(input, 'change');
  if (choice === 'no') return nextStep({ ...state, changeFor: null }, tools);
  if (choice === 'yes') return askChangeAmount(state, tools);
  const raw = textOf(input);
  if (raw === null) return askNeedsChange(state, tools);
  if (isSkip(raw)) return nextStep({ ...state, changeFor: null }, tools);
  const answer = yesNo(raw);
  if (answer === 'yes' || (answer === null && /\btroco\b/.test(normalizeText(raw)))) {
    if (parseChange(raw) !== null) return handleAskChangeAmount(state, input, tools);
    return askChangeAmount(state, tools);
  }
  return freeText(state, raw, tools);
};

const handleAskChangeAmount: HandleFn = async (state, input, tools) => {
  const total = state.quote?.total ?? 0;
  const raw = textOf(input);
  if (raw !== null && isSkip(raw)) return nextStep({ ...state, changeFor: null }, tools);
  const amount = raw === null ? null : parseChange(raw);
  if (amount === null) return freeTextOr(state, raw, tools, msg.invalidChange(total));
  if (amount < total) return { state, replies: [text(msg.invalidChange(total))] };
  return nextStep({ ...state, changeFor: amount === total ? null : amount }, tools);
};

export const asks: Partial<Record<Step, AskFn>> = {
  choosePayment,
  askNeedsChange,
  askChangeAmount,
};

export const handlers: Partial<Record<Step, HandleFn>> = {
  choosePayment: handleChoosePayment,
  askNeedsChange: handleAskNeedsChange,
  askChangeAmount: handleAskChangeAmount,
};
