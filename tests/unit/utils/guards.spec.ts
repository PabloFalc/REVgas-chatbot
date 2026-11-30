import { isRecord, isTimeoutError } from 'src/utils/guards';
import { describe, expect, it } from 'vitest';

describe('isRecord', () => {
  it('aceita objetos e arrays, recusa null e primitivos', () => {
    expect(isRecord({})).toBe(true);
    expect(isRecord([])).toBe(true);
    expect(isRecord(null)).toBe(false);
    expect(isRecord('x')).toBe(false);
  });
});

describe('isTimeoutError', () => {
  it('reconhece o erro de AbortSignal.timeout', () => {
    const timeout = new Error('expirou');
    timeout.name = 'TimeoutError';
    expect(isTimeoutError(timeout)).toBe(true);
    expect(isTimeoutError(new TypeError('fetch failed'))).toBe(false);
    expect(isTimeoutError('TimeoutError')).toBe(false);
  });
});
