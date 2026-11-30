import { isGasProduct } from 'src/modules/catalog/gas-product';
import { describe, expect, it } from 'vitest';

describe('isGasProduct', () => {
  it.each([
    'GLP 13KG NORMAL',
    'GLP 13KG SUPER',
    'GLP 13KG ENVASADO NO BOTIJÃO',
    'GLP 45KG MA',
    'GLP 10KG',
    'GLP 5KG',
    'GLP 90KG',
    'glp 13kg',
    '  Glp 13kg',
  ])('aceita %s', description => {
    expect(isGasProduct(description)).toBe(true);
  });

  it.each(['VASILHAME 13KG NORMAL', 'ÁGUA MINERAL 20L', 'REGULADOR GLP', 'MANGUEIRA PARA GLP', ''])(
    'recusa %s',
    description => {
      expect(isGasProduct(description)).toBe(false);
    },
  );

  it('recusa descrição ausente', () => {
    expect(isGasProduct(undefined)).toBe(false);
    expect(isGasProduct(null)).toBe(false);
  });
});
