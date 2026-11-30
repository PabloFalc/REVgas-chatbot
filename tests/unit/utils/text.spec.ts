import { describe, expect, it } from 'vitest';
import { firstName, normalizeText, truncate } from 'src/utils/text';

describe('normalizeText', () => {
  it('tira acento, caixa e espaços das pontas', () => {
    expect(normalizeText('  BOTÕES ')).toBe('botoes');
    expect(normalizeText('Pix à Vista')).toBe('pix a vista');
  });
});

describe('truncate', () => {
  it('corta acima do limite e marca com reticências', () => {
    expect(truncate('abcdef', 3)).toBe('abc…');
  });

  it('mantém textos dentro do limite', () => {
    expect(truncate('abc', 3)).toBe('abc');
  });
});

describe('firstName', () => {
  it.each([
    ['FELIPE DUAN', 'Felipe'],
    ['maria da silva', 'Maria'],
    ['  João   Souza ', 'João'],
    ['Maria', 'Maria'],
    ['ANA-MARIA LIMA', 'Ana-Maria'],
    ["d'ávila costa", "D'Ávila"],
    ['ÉRICA SOUZA', 'Érica'],
  ])('%s -> %s', (name, expected) => {
    expect(firstName(name)).toBe(expected);
  });

  it.each([[''], ['   '], [null], [undefined], ['123 456']])('%j não tem primeiro nome', name => {
    expect(firstName(name)).toBeNull();
  });
});
