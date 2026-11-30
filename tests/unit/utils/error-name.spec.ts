import { describe, expect, it } from 'vitest';
import { errorName } from 'src/utils/error-name';

describe('errorName', () => {
  it('devolve o name de Error e o typeof do resto', () => {
    class BoomError extends Error {
      override name = 'BoomError';
    }
    expect(errorName(new BoomError('x'))).toBe('BoomError');
    expect(errorName(new TypeError('x'))).toBe('TypeError');
    expect(errorName('texto')).toBe('string');
    expect(errorName(undefined)).toBe('undefined');
    expect(errorName(null)).toBe('object');
  });
});
