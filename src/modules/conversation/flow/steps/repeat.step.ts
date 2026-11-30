import {
  type AskFn,
  type FlowTools,
  type HandleFn,
  type OrderState,
  type RepeatOffer,
  type Step,
  type StepResult,
  ToolError,
} from '../flow.types';
import { msg } from '../messages/messages';
import { buttons } from '../messages/replies';
import { nextStep } from '../routing/next-step';
import { freeText } from '../understanding/free-text';
import { choiceOf, textOf } from '../understanding/input';
import { matchOption } from '../understanding/options/option-match';
import { yesNo } from '../understanding/options/typed-answers';

const ORDER_FIELDS = [
  'product',
  'productCandidates',
  'quantity',
  'payment',
  'address',
  'draftAddress',
  'pendingAddressText',
] as const;

const REPEAT_LABELS = ['repetir', 'repete', 'mesmo pedido', 'o mesmo', 'igual'];
const NEW_LABELS = ['novo', 'novo pedido', 'outro', 'outro pedido', 'diferente'];

function typedChoice(raw: string | null): string | null {
  if (raw === null) return null;
  const answer = yesNo(raw);
  if (answer === 'yes') return 'yes';
  if (answer === 'no') return 'new';
  const found = matchOption(raw, [
    { id: 'yes', labels: REPEAT_LABELS },
    { id: 'new', labels: NEW_LABELS },
  ]);
  return found.kind === 'match' ? found.id : null;
}

async function findOffer(state: OrderState, tools: FlowTools): Promise<RepeatOffer | null> {
  const last = state.lastOrder;
  if (!last) return null;
  const customer = { id: state.customer.id, tagId: state.customer.tagId };
  const products = await tools.listProducts(customer);
  const product = products.find(item => item.id === last.productId);
  if (!product) return null;
  const payments = await tools.listPaymentOptions();
  const payment = payments.find(item => item.type === last.paymentType);
  if (!payment) return null;
  const quote = await tools.quote(customer, product.id, payment.type, last.quantity);
  if (!quote) return null;
  return { product, quantity: last.quantity, payment, address: last.address, quote };
}

async function safeOffer(state: OrderState, tools: FlowTools): Promise<RepeatOffer | null> {
  try {
    return await findOffer(state, tools);
  } catch (error) {
    if (error instanceof ToolError) return null;
    throw error;
  }
}

export async function offerOrNext(state: OrderState, tools: FlowTools): Promise<StepResult> {
  if (!state.lastOrder || ORDER_FIELDS.some(field => state[field] !== undefined)) {
    return nextStep(state, tools);
  }
  const repeatOffer = await safeOffer(state, tools);
  if (!repeatOffer) return nextStep(state, tools);
  return offerRepeat({ ...state, repeatOffer }, tools);
}

const offerRepeat: AskFn = async (state, tools) => {
  if (!state.repeatOffer) return nextStep(state, tools);
  return {
    state: { ...state, step: 'offerRepeat' },
    replies: [
      buttons(msg.offerRepeat(state.repeatOffer), [
        { id: 'repeat:yes', title: msg.repeatOrder },
        { id: 'repeat:new', title: msg.newOrder },
      ]),
    ],
  };
};

const handleOfferRepeat: HandleFn = async (state, input, tools) => {
  const raw = textOf(input);
  const choice = choiceOf(input, 'repeat') ?? typedChoice(raw);
  const { repeatOffer, ...rest } = state;
  if (choice === 'yes' && repeatOffer) {
    const { product, quantity, payment, address, quote } = repeatOffer;
    return nextStep({ ...rest, address, product, quantity, payment, quote }, tools);
  }
  if (choice === 'new') return nextStep(rest, tools);
  if (raw !== null) return freeText(state, raw, tools);
  return offerRepeat(state, tools);
};

export const asks: Partial<Record<Step, AskFn>> = { offerRepeat };

export const handlers: Partial<Record<Step, HandleFn>> = { offerRepeat: handleOfferRepeat };
