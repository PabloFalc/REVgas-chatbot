import { describe, expect, it } from 'vitest';
import { MASK, maskDocument, maskPhone, maskPiiInText } from 'src/utils/personal-data/mask';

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

describe('maskPiiInText', () => {
  it('mascara sequências de 10 a 15 dígitos e mantém o resto do texto', () => {
    expect(maskPiiInText('key conversation:emergency:5500000000000 in use')).toBe(
      'key conversation:emergency:*******0000 in use',
    );
  });

  it('não mexe em números curtos nem em sequências longas demais', () => {
    expect(maskPiiInText('porta 6379 código 123456789')).toBe('porta 6379 código 123456789');
    expect(maskPiiInText('1234567890123456')).toBe('1234567890123456');
  });

  it('mascara telefone com separadores, parênteses e +', () => {
    expect(maskPiiInText('falha +55 (00) 00000-0000 fim')).toBe('falha *******0000 fim');
    expect(maskPiiInText('(00) 00000-0000')).toBe('*******0000');
    expect(maskPiiInText('00 00000-0000')).toBe('*******0000');
    expect(maskPiiInText('+55-00-0000-0000')).toBe('*******0000');
    expect(maskPiiInText('fixo (00)0000-0000.')).toBe('fixo *******0000.');
  });

  it('mascara CPF com pontuação', () => {
    expect(maskPiiInText('cliente 000.000.000-00 não achado')).toBe('cliente ***00 não achado');
  });

  it('não mascara data, timestamp, UUID nem id numérico curto', () => {
    const textos = [
      '2026-01-02',
      '2026-01-02T03:04:05.678Z',
      '2026-01-02 03:04:05',
      '01-02 0304',
      '123e4567-e89b-12d3-a456-426614174000',
      'pedido 12345 usuário 987654',
      'v1.2.3 porta 6379 17:30:00',
      'hh 10.200.300 rota /a/12-34',
    ];
    for (const texto of textos) expect(maskPiiInText(texto)).toBe(texto);
  });
});
