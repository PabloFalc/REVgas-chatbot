import { describe, expect, it } from 'vitest';
import { redactPii } from 'src/config/plugins/log-redaction';
import { maskLogLine } from 'src/config/plugins/mask-log-line';

describe('maskLogLine', () => {
  it('preserva inteiros acima de MAX_SAFE_INTEGER', () => {
    const line =
      '{"level":30,"saleId":9007199254740993,"outro":-12345678901234567890,"msg":"ok"}\n';

    expect(maskLogLine(line, redactPii)).toBe(line);
  });

  it('preserva inteiros grandes e ainda mascara telefone e CPF', () => {
    const line =
      '{"id":9007199254740993,"phone":"00000000000","msg":"cpf 000.000.000-00 fone 5500000000000"}\n';

    const out = maskLogLine(line, redactPii);

    expect(out).toContain('"id":9007199254740993');
    expect(out).not.toContain('000.000.000-00');
    expect(out).not.toContain('5500000000000');
    expect(out).not.toContain('"00000000000"');
  });

  it('não altera números seguros nem decimais', () => {
    const line = '{"a":123,"b":1.5,"c":1e3,"d":9007199254740991}\n';

    expect(JSON.parse(maskLogLine(line, redactPii))).toEqual({
      a: 123,
      b: 1.5,
      c: 1000,
      d: 9007199254740991,
    });
  });

  it('mantém intacta uma string igual ao marcador interno, sem inteiro grande', () => {
    const line = '{"a":"__big_int_0__"}\n';

    expect(maskLogLine(line, redactPii)).toBe(line);
  });

  it('mantém a string igual ao marcador e preserva o inteiro grande real', () => {
    const line = '{"a":"__big_int_0__","b":"__big_int_7__","id":9007199254740993}\n';

    expect(maskLogLine(line, redactPii)).toBe(line);
  });
});
