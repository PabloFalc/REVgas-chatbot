import type {
  Interpretation,
  InterpretationTopic,
} from 'src/modules/assistant/contracts/assistant.types';
import type { PriceCustomer, Product } from 'src/modules/catalog/contracts/catalog.types';
import { normalizeText } from 'src/utils/text';
import type { Reply, ReplyOption } from '../../contracts/conversation.types';
import type { FlowRoute } from '../../contracts/flow-route';
import type { FlowTools, OrderState, StepResult } from '../flow.types';
import { orderStatus } from '../global-commands/order-status';
import { handoffButton, offer, orderStartButton, resumeOrderButton } from '../handoff';
import { msg } from '../messages/messages';
import { BUTTONS_BODY_LIMIT, buttons, text } from '../messages/replies';
import { repeatQuestion } from '../repeat-question';

export const OFFENSE_AFTER = 2;

const ITEM_LIMIT = 30;
const CODE_TOPICS = ['Horário de atendimento', 'Formas de pagamento', 'Preços dos produtos'];

interface Answer {
  body: string;
  offer: boolean;
}

const ANSWER_ROUTES: FlowRoute[] = [
  'invite',
  'capabilities',
  'hours',
  'payments',
  'knowledge',
  'price',
  'delivery_fee',
];

const plain = (body: string): Answer => ({ body, offer: false });
const offering = (body: string): Answer => ({ body, offer: true });

export function matchProducts(names: string[] | undefined, products: Product[]): Product[] {
  const matched: Product[] = [];
  for (const name of names ?? []) {
    const wanted = normalizeText(name);
    const product = products.find(item => normalizeText(item.name) === wanted);
    if (product && !matched.some(item => item.id === product.id)) matched.push(product);
  }
  return matched;
}

export function cleanItem(item: string): string | null {
  const clean = item
    .normalize('NFC')
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, ITEM_LIMIT)
    .trim();
  return clean || null;
}

function customerOf(state: OrderState | null): PriceCustomer {
  return state ? { id: state.customer.id, tagId: state.customer.tagId } : {};
}

async function hoursAnswer(tools: FlowTools): Promise<Answer> {
  const hours = await tools.serviceHours();
  if (hours.windows.length === 0) return offering(msg.noServiceHours);
  return plain(msg.serviceHours(hours.windows, hours.open));
}

async function paymentsAnswer(tools: FlowTools): Promise<Answer> {
  const options = await tools.listPaymentOptions();
  if (options.length === 0) return offering(msg.notKnown);
  return plain(msg.paymentsAccepted(options.map(option => option.label)));
}

async function capabilitiesAnswer(tools: FlowTools): Promise<Answer> {
  const known = new Set(CODE_TOPICS.map(topic => normalizeText(topic)));
  const fromBase = (await tools.knowledgeTopics()).filter(
    topic => !known.has(normalizeText(topic)),
  );
  return plain(msg.capabilities([...CODE_TOPICS, ...fromBase]));
}

async function knowledgeAnswer(raw: string, tools: FlowTools): Promise<Answer> {
  const answer = await tools.answerQuestion(raw);
  return answer.kind === 'answered' ? plain(answer.text) : offering(msg.notKnown);
}

async function priceAnswer(result: Interpretation, tools: FlowTools): Promise<Answer> {
  const prices = await tools.basePrices();
  if (prices.length === 0) return offering(msg.noPrice);
  const catalog = prices.map(item => item.product);
  const named = matchProducts(result.products, catalog);
  const shown =
    named.length > 0
      ? prices.filter(item => named.some(product => product.id === item.product.id))
      : prices;
  return plain(msg.prices(shown));
}

const QUESTION_ROUTES: Partial<Record<InterpretationTopic, FlowRoute>> = {
  invite: 'invite',
  capabilities: 'capabilities',
  hours: 'hours',
  payments: 'payments',
};

export function intentRoute(result: Interpretation): FlowRoute {
  switch (result.intent) {
    case 'question':
      return (result.topic && QUESTION_ROUTES[result.topic]) || 'knowledge';
    case 'price':
      return result.topic === 'delivery_fee' ? 'delivery_fee' : 'price';
    case 'handoff':
      return 'offer_agent';
    case 'off_topic':
    case 'offense':
    case 'order':
    case 'order_status':
      return result.intent;
    default:
      return 'not_understood';
  }
}

export function isAnswerRoute(result: Interpretation): boolean {
  return ANSWER_ROUTES.includes(intentRoute(result));
}

async function notSold(
  state: OrderState | null,
  result: Interpretation,
  tools: FlowTools,
): Promise<Answer | null> {
  if (!result.unknownProduct) return null;
  const products = await tools.listProducts(customerOf(state));
  if (matchProducts(result.products, products).length > 0) return null;
  const names = products.map(product => product.name);
  return plain(msg.notSold(cleanItem(result.unknownProduct), names));
}

async function answerFor(
  state: OrderState | null,
  result: Interpretation,
  raw: string,
  tools: FlowTools,
): Promise<Answer | null> {
  switch (intentRoute(result)) {
    case 'invite':
      return plain(msg.questionInvite);
    case 'capabilities':
      return capabilitiesAnswer(tools);
    case 'hours':
      return hoursAnswer(tools);
    case 'payments':
      return paymentsAnswer(tools);
    case 'knowledge':
      return knowledgeAnswer(raw, tools);
    case 'price':
      return priceAnswer(result, tools);
    case 'delivery_fee':
      return offering(msg.deliveryFee);
    case 'offer_agent':
      return offering(msg.offerAgent);
    case 'off_topic':
      return plain(msg.offTopicRefusal);
    case 'offense':
      return (await tools.registerOffense()) >= OFFENSE_AFTER
        ? offering(msg.offense)
        : plain(msg.offense);
    case 'order':
      return notSold(state, result, tools);
    default:
      return null;
  }
}

export async function routeIntent(
  state: OrderState | null,
  result: Interpretation,
  raw: string,
  tools: FlowTools,
): Promise<StepResult | null> {
  if (result.intent === 'order_status') return orderStatus(state, tools);
  const answer = await answerFor(state, result, raw, tools);
  if (!answer) return null;
  if (state && !isAnswerRoute(result)) {
    return repeatQuestion(state, tools, answer.offer ? offer(answer.body) : text(answer.body));
  }
  if (state) {
    const options = answer.offer ? [handoffButton(), resumeOrderButton()] : [resumeOrderButton()];
    return {
      state: { ...state, questionModeSince: tools.now().toISOString() },
      replies: answerReplies(answer.body, options, msg.afterLongAnswer),
    };
  }
  const options = answer.offer ? [handoffButton(), orderStartButton()] : [orderStartButton()];
  const prompt = answer.offer ? msg.wantAgentOrOrder : msg.wantToOrder;
  return { state: null, replies: answerReplies(answer.body, options, prompt) };
}

function answerReplies(body: string, options: ReplyOption[], prompt: string): Reply[] {
  if (body.length <= BUTTONS_BODY_LIMIT) return [buttons(body, options)];
  return [text(body), buttons(prompt, options)];
}
