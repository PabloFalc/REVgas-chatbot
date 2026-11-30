import { describe, expect, it } from 'vitest';
import { MASK, maskDocument, maskPhone, maskPhonesInText } from './mask';

describe('maskPhone', () => {
  it('mostra só os 4 últimos dígitos', () => {
    expect(maskPhone('5586999991234')).toBe('*******1234');
    expect(maskPhone(5586999991234)).toBe('*******1234');
  });

  it('esconde tudo quando o valor é curto', () => {
    expect(maskPhone('123')).toBe(MASK);
    expect(maskPhone('')).toBe(MASK);
  });
});

describe('maskDocument', () => {
  it('mostra só os 2 últimos dígitos do CPF/CNPJ', () => {
    expect(maskDocument('12345678901')).toBe('***01');
  });

  it('esconde tudo quando o valor é curto', () => {
    expect(maskDocument('1')).toBe(MASK);
  });
});

describe('maskPhonesInText', () => {
  it('mascara sequências de 10 a 15 dígitos e mantém o resto do texto', () => {
    expect(maskPhonesInText('key conversation:emergency:5500000000000 in use')).toBe(
      'key conversation:emergency:*******0000 in use',
    );
  });

  it('não mexe em números curtos nem em sequências longas demais', () => {
    expect(maskPhonesInText('porta 6379 código 123456789')).toBe('porta 6379 código 123456789');
    expect(maskPhonesInText('1234567890123456')).toBe('1234567890123456');
  });
});
