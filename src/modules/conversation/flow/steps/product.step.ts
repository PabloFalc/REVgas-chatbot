import type {
  BasePrice,
  PriceCustomer,
  Product,
} from 'src/modules/catalog/contracts/catalog.types';
import { formatMoney } from 'src/utils/money';
import { matchOption } from 'src/utils/option-match';
import { normalizeText } from 'src/utils/text';
import type { AskFn, FlowTools, HandleFn, OrderState, Step, StepResult } from '../flow.types';
import { freeText, freeTextOr, reaskAmbiguous } from '../free-text';
import { offer } from '../handoff';
import { choiceOf, textOf } from '../input';
import { msg } from '../messages';
import { nextStep } from '../next-step';
import { buttons, list, text } from '../replies';
import { parseQuantity } from '../typed-answers';

const LIST_LIMIT = 10;
const LIST_PRODUCT_LIMIT = 9;

function priceCustomer(state: OrderState): PriceCustomer {
  return { id: state.customer.id, tagId: state.customer.tagId };
}

function ordered(products: Product[], boughtIds: number[] = []): Product[] {
  const bought = boughtIds
    .map(id => products.find(product => product.id === id))
    .filter((product): product is Product => product !== undefined);
  const boughtSet = new Set(bought.map(product => product.id));
  return [...bought, ...products.filter(product => !boughtSet.has(product.id))];
}

async function loadOptions(state: OrderState, tools: FlowTools): Promise<Product[]> {
  if (state.productOptions) return state.productOptions;
  const products = await tools.listProducts(priceCustomer(state));
  return ordered(products, state.boughtProductIds);
}

async function showProducts(
  state: OrderState,
  step: Step,
  products: Product[],
  withSearch: boolean,
  tools: FlowTools,
): Promise<StepResult> {
  const prices: BasePrice[] = await tools.basePrices(priceCustomer(state)).catch(() => []);
  const priceByProduct = new Map(prices.map(price => [price.product.id, price]));
  const rows = products.map(product => {
    const price = priceByProduct.get(product.id);
    const priceLabel = price
      ? `${price.varies ? 'a partir de ' : ''}${formatMoney(price.minPrice)}`
      : undefined;
    return {
      id: `product:${product.id}`,
      title: product.name,
      description: priceLabel
        ? product.name.length > 24
          ? `${product.name} · ${priceLabel}`
          : priceLabel
        : undefined,
    };
  });
  const shown =
    withSearch && rows.length > LIST_LIMIT
      ? [...rows.slice(0, LIST_PRODUCT_LIMIT), { id: 'product:search', title: msg.searchByName }]
      : rows;
  return {
    state: { ...state, step },
    replies: [list(msg.chooseProduct, msg.viewProducts, shown)],
  };
}

const chooseProduct: AskFn = async (state, tools) => {
  const products = ordered(await tools.listProducts(priceCustomer(state)), state.boughtProductIds);
  if (products.length === 0) return { state, replies: [offer(msg.noProductsAvailable)] };
  return showProducts(
    { ...state, productOptions: products },
    'chooseProduct',
    products,
    true,
    tools,
  );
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
  return showProducts(next, 'searchProduct', found, false, tools);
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
  const product =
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
    const { productCandidates: _typed, quote: _quoted, ...kept } = state;
    return nextStep({ ...kept, product: typed }, tools);
  }
  const { productCandidates: _candidates, quote: _quote, ...rest } = state;
  return nextStep({ ...rest, product }, tools);
};

const chooseQuantity: AskFn = async state => ({
  state: { ...state, step: 'chooseQuantity' },
  replies: [
    buttons(msg.chooseQuantity(state.product as Product), [
      { id: 'qty:1', title: '1' },
      { id: 'qty:2', title: '2' },
      { id: 'qty:other', title: msg.otherQuantity },
    ]),
  ],
});

const askQuantity: AskFn = async state => ({
  state: { ...state, step: 'askQuantity' },
  replies: [text(msg.askQuantity)],
});

function setQuantity(state: OrderState, quantity: number, tools: FlowTools): Promise<StepResult> {
  const { quote: _quote, ...rest } = state;
  return nextStep({ ...rest, quantity }, tools);
}

function typedQuantity(raw: string): number | null {
  if (/^\d+$/.test(raw.trim())) return Number(raw) >= 1 ? Number(raw) : null;
  return parseQuantity(raw);
}

const handleChooseQuantity: HandleFn = async (state, input, tools) => {
  const choice = choiceOf(input, 'qty');
  if (choice === 'other') return askQuantity(state, tools);
  if (choice === '1' || choice === '2') return setQuantity(state, Number(choice), tools);
  const raw = textOf(input);
  if (raw === null) return chooseQuantity(state, tools);
  const quantity = typedQuantity(raw);
  if (quantity !== null) return setQuantity(state, quantity, tools);
  if (/\b(?:outra|outro|mais)\b/.test(normalizeText(raw))) return askQuantity(state, tools);
  return freeText(state, raw, tools);
};

const handleAskQuantity: HandleFn = async (state, input, tools) => {
  const raw = textOf(input);
  const quantity = raw === null ? null : typedQuantity(raw);
  if (raw === null || quantity === null) {
    return freeTextOr(state, raw, tools, msg.invalidQuantity);
  }
  return setQuantity(state, quantity, tools);
};

export const asks: Partial<Record<Step, AskFn>> = {
  chooseProduct,
  searchProduct,
  pickProduct,
  chooseQuantity,
  askQuantity,
};

export const handlers: Partial<Record<Step, HandleFn>> = {
  chooseProduct: handleChooseProduct,
  searchProduct: handleSearchProduct,
  pickProduct: handlePickProduct,
  chooseQuantity: handleChooseQuantity,
  askQuantity: handleAskQuantity,
};
