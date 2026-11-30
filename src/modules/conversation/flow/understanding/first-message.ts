import type { Interpretation } from 'src/modules/assistant/contracts/assistant.types';
import type { Product } from 'src/modules/catalog/contracts/catalog.types';
import type { Reply } from '../../contracts/conversation.types';
import type { FlowTools, OrderState, StepResult } from '../flow.types';
import { msg } from '../messages/messages';
import { text } from '../messages/replies';
import { applyInterpretation, type Catalog } from './apply-interpretation';
import { routeIntent } from './intent/intent';
import { contextOf, MIN_CONFIDENCE } from './interpretation-context';
import { cleanItem, matchProducts } from './mentioned-products';
import { matchOption } from './options/option-match';
import { mentionsOwnAddress } from './options/own-address';
import { fixedQuestion, isGreetingOnly, shouldInterpret } from './question/message-shape';

export interface Seed {
  fields: Partial<OrderState>;
  replies: Reply[];
  selfAddress?: true;
}

export type FirstMessage = { kind: 'routed'; result: StepResult } | { kind: 'seed'; seed: Seed };

const EMPTY_SEED: Seed = { fields: {}, replies: [] };

function notCarriedNote(result: Interpretation, catalog: Catalog): string | null {
  const item = result.unknownProduct;
  if (!item || matchProducts([item], catalog.products).length > 0) return null;
  return msg.notCarried(cleanItem(item));
}

export function notedReplies(result: Interpretation, catalog: Catalog, notes: string[]): Reply[] {
  const parts = [notCarriedNote(result, catalog), notes.length > 0 ? msg.noted(notes) : null];
  const body = parts.filter((part): part is string => part !== null).join(' ');
  return body ? [text(body)] : [];
}

export function seedFromInterpretation(result: Interpretation, catalog: Catalog): Seed {
  if (result.intent !== 'order') return EMPTY_SEED;
  const applied = applyInterpretation({ step: 'askName', customer: {} }, result, catalog);
  if (!applied) return EMPTY_SEED;

  const { product, quantity, payment, productCandidates, pendingAddressText } = applied.state;
  const fields: Partial<OrderState> = {};
  if (product) fields.product = product;
  if (quantity !== undefined) fields.quantity = quantity;
  if (payment) fields.payment = payment;
  if (productCandidates) fields.productCandidates = productCandidates;
  if (pendingAddressText) fields.pendingAddressText = pendingAddressText;
  return { fields, replies: notedReplies(result, catalog, applied.notes) };
}

function withOwnAddress(seed: Seed, raw: string): Seed {
  return mentionsOwnAddress(raw) ? { ...seed, selfAddress: true } : seed;
}

function seedFromLocalMatch(raw: string, products: Product[]): Seed | null {
  const options = products.map(product => ({ id: String(product.id), labels: [product.name] }));
  const found = matchOption(raw, options);
  if (found.kind === 'ambiguous') return EMPTY_SEED;
  if (found.kind !== 'match') return null;
  const product = products.find(item => String(item.id) === found.id);
  if (!product) return null;
  return { fields: { product }, replies: [text(msg.noted([product.name]))] };
}

export async function readFirstMessage(raw: string, tools: FlowTools): Promise<FirstMessage> {
  if (isGreetingOnly(raw) || !shouldInterpret(raw)) return { kind: 'seed', seed: EMPTY_SEED };
  const fixed = fixedQuestion(raw);
  if (fixed) {
    const answered = await routeIntent(null, fixed, raw, tools);
    if (answered) return { kind: 'routed', result: answered };
  }
  const catalog: Catalog = {
    products: await tools.listProducts({}),
    payments: await tools.listPaymentOptions(),
  };
  const local = seedFromLocalMatch(raw, catalog.products);
  if (local) return { kind: 'seed', seed: withOwnAddress(local, raw) };
  const result = await tools.interpret(raw, contextOf(catalog));
  if (!result || result.confidence < MIN_CONFIDENCE) return { kind: 'seed', seed: EMPTY_SEED };
  const routed = await routeIntent(null, result, raw, tools);
  if (routed) return { kind: 'routed', result: routed };
  return { kind: 'seed', seed: withOwnAddress(seedFromInterpretation(result, catalog), raw) };
}
