import type { Product } from 'src/modules/catalog/contracts/catalog.types';
import { normalizeText } from 'src/utils/text';
import type { AskFn, FlowTools, HandleFn, OrderState, Step, StepResult } from '../../flow.types';
import { offer } from '../../human-handoff/handoff';
import { msg } from '../../messages/messages';
import { list, text } from '../../messages/replies';
import { nextStep } from '../../routing/next-step';
import { freeText, reaskAmbiguous } from '../../understanding/free-text';
import { choiceOf, textOf } from '../../understanding/input';
import { matchOption } from '../../understanding/options/option-match';
import {
  LIST_LIMIT,
  LIST_PRODUCT_LIMIT,
  loadOptions,
  ordered,
  priceCustomer,
  showProducts,
} from './product-list';

const chooseProduct: AskFn = async (state, tools) => {
  const products = ordered(await tools.listProducts(priceCustomer(state)), state.boughtProductIds);
  if (products.length === 0) return { state, replies: [offer(msg.noProductsAvailable)] };
  return showProducts({
    state: { ...state, productOptions: products },
    step: 'chooseProduct',
    products,
    withSearch: true,
    tools,
  });
};

const searchProduct: AskFn = async state => ({
  state: { ...state, step: 'searchProduct' },
  replies: [text(msg.askProductSearch)],
});

function selectProduct(state: OrderState, product: Product, tools: FlowTools): Promise<StepResult> {
  const { quantity: _quantity, quote: _quote, ...rest } = state;
  return nextStep({ ...rest, product }, tools);
}

function findChosen(state: OrderState, choice: string | null): Product | undefined {
  if (choice === null || !/^\d+$/.test(choice)) return undefined;
  return state.productOptions?.find(product => product.id === Number(choice));
}

const SEARCH_LABELS = ['buscar por nome', 'buscar', 'procurar', 'pesquisar', 'outro produto'];

async function readTypedProduct(
  state: OrderState,
  raw: string,
  tools: FlowTools,
): Promise<StepResult> {
  const options = state.productOptions ?? [];
  const listed = options.length > LIST_LIMIT ? LIST_PRODUCT_LIMIT : options.length;
  const found = matchOption(raw, [
    ...options.map((product, index) => ({
      id: String(product.id),
      labels: [product.name],
      ordinal: index < listed,
    })),
    ...(options.length > LIST_LIMIT
      ? [{ id: 'search', labels: SEARCH_LABELS, ordinal: false }]
      : []),
  ]);
  if (found.kind === 'ambiguous') return reaskAmbiguous(state, tools);
  if (found.kind === 'match') {
    if (found.id === 'search') return searchProduct(state, tools);
    const product = options.find(item => String(item.id) === found.id);
    if (product) return selectProduct(state, product, tools);
  }
  return freeText(state, raw, tools);
}

const handleChooseProduct: HandleFn = async (state, input, tools) => {
  const choice = choiceOf(input, 'product');
  if (choice === 'search') return searchProduct(state, tools);
  const product = findChosen(state, choice);
  if (product) return selectProduct(state, product, tools);
  const raw = textOf(input);
  if (raw !== null) return readTypedProduct(state, raw, tools);
  return chooseProduct(state, tools);
};

const handleSearchProduct: HandleFn = async (state, input, tools) => {
  const product = findChosen(state, choiceOf(input, 'product'));
  if (product) return selectProduct(state, product, tools);

  const query = textOf(input);
  if (query === null || !normalizeText(query)) return searchProduct(state, tools);

  const options = await loadOptions(state, tools);
  const needle = normalizeText(query);
  const found = options.filter(item => normalizeText(item.name).includes(needle));
  const next = { ...state, productOptions: options };
  if (found.length === 0) {
    return { state: { ...next, step: 'searchProduct' }, replies: [text(msg.productNotFound)] };
  }
  return showProducts({
    state: next,
    step: 'searchProduct',
    products: found,
    withSearch: false,
    tools,
  });
};

const pickProduct: AskFn = async state => {
  const candidates = state.productCandidates ?? [];
  const rows = candidates.map(product => ({ id: `product:${product.id}`, title: product.name }));
  return {
    state: { ...state, step: 'pickProduct' },
    replies: [list(msg.chooseAmbiguousProduct, msg.viewProducts, rows)],
  };
};

const handlePickProduct: HandleFn = async (state, input, tools) => {
  const choice = choiceOf(input, 'product');
  let product =
    choice !== null && /^\d+$/.test(choice)
      ? state.productCandidates?.find(item => item.id === Number(choice))
      : undefined;
  if (!product) {
    const raw = textOf(input);
    if (raw === null) return pickProduct(state, tools);
    const candidates = state.productCandidates ?? [];
    const found = matchOption(
      raw,
      candidates.map(item => ({ id: String(item.id), labels: [item.name] })),
    );
    if (found.kind === 'ambiguous') return reaskAmbiguous(state, tools);
    const typed =
      found.kind === 'match' ? candidates.find(item => String(item.id) === found.id) : null;
    if (!typed) return freeText(state, raw, tools);
    product = typed;
  }
  const { productCandidates: _candidates, quote: _quote, ...rest } = state;
  return nextStep({ ...rest, product }, tools);
};

export const asks: Partial<Record<Step, AskFn>> = {
  chooseProduct,
  searchProduct,
  pickProduct,
};

export const handlers: Partial<Record<Step, HandleFn>> = {
  chooseProduct: handleChooseProduct,
  searchProduct: handleSearchProduct,
  pickProduct: handlePickProduct,
};
