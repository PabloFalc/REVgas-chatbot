import { parseJsonOrText } from 'src/integrations/shared/parse-json';
import { describe, expect, it } from 'vitest';

describe('parseJsonOrText', () => {
  it('devolve o JSON quando é válido e o texto quando não é', () => {
    expect(parseJsonOrText('{"a":1}')).toEqual({ a: 1 });
    expect(parseJsonOrText('<html>erro</html>')).toBe('<html>erro</html>');
    expect(parseJsonOrText('')).toBe('');
  });
});
