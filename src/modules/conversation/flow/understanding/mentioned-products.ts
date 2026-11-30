import type { Product } from 'src/modules/catalog/contracts/catalog.types';
import { normalizeText } from 'src/utils/text';

const ITEM_LIMIT = 30;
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
