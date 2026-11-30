import { RevgasError, RevgasValidationError } from 'src/core/errors/revgas/revgas.errors';
import { registrationFailureReason } from 'src/modules/customer/registration-failure';
import { describe, expect, it } from 'vitest';

describe('registrationFailureReason', () => {
  it('devolve o kind do erro da RevGás', () => {
    expect(registrationFailureReason(new RevgasError('unavailable', 'fora do ar', 503))).toBe(
      'unavailable',
    );
    expect(registrationFailureReason(new RevgasValidationError('inválido'))).toBe('validation');
  });

  it('devolve unexpected para erro que não vem da RevGás', () => {
    expect(registrationFailureReason(new Error('ECONNRESET'))).toBe('unexpected');
    expect(registrationFailureReason('falhou')).toBe('unexpected');
  });
});
