import { describe, expect, it } from 'vitest';
import { RevgasError } from 'src/core/errors/revgas/revgas.errors';
import { SaleRejectedError } from 'src/modules/order/contracts/order.types';
import { saleOutcomeOf, unknownReason } from 'src/modules/order/sale-outcome';

describe('saleOutcomeOf', () => {
  it('classifica rejeição do ERP como rejected', () => {
    expect(saleOutcomeOf(new SaleRejectedError('x')).status).toBe('rejected');
  });

  it('trata erro desconhecido como resultado incerto', () => {
    expect(saleOutcomeOf(new Error('x'))).toEqual({ status: 'uncertain', errorKind: 'unexpected' });
  });

  it('mantém falha de credencial como failed', () => {
    expect(saleOutcomeOf(new RevgasError('unauthorized', 'x')).status).toBe('failed');
  });
});

describe('unknownReason', () => {
  it('agrupa o que não é timeout, server_error ou invalid_response em other', () => {
    expect(unknownReason('timeout')).toBe('timeout');
    expect(unknownReason('stale')).toBe('other');
  });
});
