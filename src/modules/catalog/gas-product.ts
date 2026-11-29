import { normalizeText } from 'src/utils/text';

const GAS_PREFIX = 'glp';

export function isGasProduct(description: string | null | undefined): boolean {
  return normalizeText(description ?? '').startsWith(GAS_PREFIX);
}
