import type {
  BasePrice,
  PriceCustomer,
  Product,
} from 'src/modules/catalog/contracts/catalog.types';
import { formatMoney } from 'src/utils/money';
import type { FlowTools, OrderState, Step, StepResult } from '../../flow.types';
import { msg } from '../../messages/messages';
import { list } from '../../messages/replies';

export const LIST_LIMIT = 10;
export const LIST_PRODUCT_LIMIT = 9;

export function priceCustomer(state: OrderState): PriceCustomer {
  return { id: state.customer.id, tagId: state.customer.tagId };
}

export function ordered(products: Product[], boughtIds: number[] = []): Product[] {
  const bought = boughtIds
    .map(id => products.find(product => product.id === id))
    .filter((product): product is Product => product !== undefined);
  const boughtSet = new Set(bought.map(product => product.id));
  return [...bought, ...products.filter(product => !boughtSet.has(product.id))];
}

export async function loadOptions(state: OrderState, tools: FlowTools): Promise<Product[]> {
  if (state.productOptions) return state.productOptions;
  const products = await tools.listProducts(priceCustomer(state));
  return ordered(products, state.boughtProductIds);
}

type ShowProductsInput = {
  state: OrderState;
  step: Step;
  products: Product[];
  withSearch: boolean;
  tools: FlowTools;
};

export async function showProducts({
  state,
  step,
  products,
  withSearch,
  tools,
}: ShowProductsInput): Promise<StepResult> {
  const prices: BasePrice[] = await tools.basePrices(priceCustomer(state)).catch(() => []);
  const priceByProduct = new Map(prices.map(price => [price.product.id, price]));
  const rows = products.map(product => {
    const price = priceByProduct.get(product.id);
    const priceLabel = price
      ? `${price.varies ? 'a partir de ' : ''}${formatMoney(price.minPrice)}`
      : undefined;
    const description =
      priceLabel && product.name.length > 24 ? `${product.name} · ${priceLabel}` : priceLabel;
    return { id: `product:${product.id}`, title: product.name, description };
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
