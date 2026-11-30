import type { Interpretation } from 'src/modules/assistant/contracts/assistant.types';
import type { PriceCustomer } from 'src/modules/catalog/contracts/catalog.types';
import { normalizeText } from 'src/utils/text';
import type { FlowTools, OrderState } from '../../flow.types';
import { msg } from '../../messages/messages';
import { cleanItem, matchProducts } from '../mentioned-products';

const CODE_TOPICS = ['Horário de atendimento', 'Formas de pagamento', 'Preços dos produtos'];

export interface Answer {
  body: string;
  offer: boolean;
}

export const plain = (body: string): Answer => ({ body, offer: false });
export const offering = (body: string): Answer => ({ body, offer: true });

function customerOf(state: OrderState | null): PriceCustomer {
  return state ? { id: state.customer.id, tagId: state.customer.tagId } : {};
}

export async function hoursAnswer(tools: FlowTools): Promise<Answer> {
  const hours = await tools.serviceHours();
  if (hours.windows.length === 0) return offering(msg.noServiceHours);
  return plain(msg.serviceHours(hours.windows, hours.open));
}

export async function paymentsAnswer(tools: FlowTools): Promise<Answer> {
  const options = await tools.listPaymentOptions();
  if (options.length === 0) return offering(msg.notKnown);
  return plain(msg.paymentsAccepted(options.map(option => option.label)));
}

export async function capabilitiesAnswer(tools: FlowTools): Promise<Answer> {
  const known = new Set(CODE_TOPICS.map(topic => normalizeText(topic)));
  const fromBase = (await tools.knowledgeTopics()).filter(
    topic => !known.has(normalizeText(topic)),
  );
  return plain(msg.capabilities([...CODE_TOPICS, ...fromBase]));
}

export async function knowledgeAnswer(raw: string, tools: FlowTools): Promise<Answer> {
  const answer = await tools.answerQuestion(raw);
  return answer.kind === 'answered' ? plain(answer.text) : offering(msg.notKnown);
}

export async function priceAnswer(result: Interpretation, tools: FlowTools): Promise<Answer> {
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

export async function notSold(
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
