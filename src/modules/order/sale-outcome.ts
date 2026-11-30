import {
  RevgasError,
  type RevgasErrorKind,
  RevgasUnknownOutcomeError,
} from 'src/core/errors/revgas/revgas.errors';
import { type SaleAttemptOutcome, SaleRejectedError } from './contracts/order.types';

const REVGAS_SALE_OUTCOME = {
  unauthorized: { status: 'failed', errorKind: 'unauthorized' },
  blocked: { status: 'failed', errorKind: 'blocked' },
  forbidden: { status: 'failed', errorKind: 'forbidden' },
  not_found: { status: 'failed', errorKind: 'not_found' },
  response: { status: 'uncertain', errorKind: 'invalid_response' },
  duplicate: { status: 'uncertain', errorKind: 'duplicate' },
  unavailable: { status: 'uncertain', errorKind: 'unavailable' },
  validation: { status: 'uncertain', errorKind: 'unexpected' },
  unknown_outcome: { status: 'uncertain', errorKind: 'unexpected' },
} satisfies Record<RevgasErrorKind, SaleAttemptOutcome>;

export function saleOutcomeOf(error: unknown): SaleAttemptOutcome {
  if (error instanceof SaleRejectedError) return { status: 'rejected', errorKind: 'validation' };
  if (error instanceof RevgasUnknownOutcomeError) {
    return { status: 'uncertain', errorKind: error.reason };
  }
  if (error instanceof RevgasError) return { ...REVGAS_SALE_OUTCOME[error.kind] };
  return { status: 'uncertain', errorKind: 'unexpected' };
}

export function unknownReason(
  errorKind: SaleAttemptOutcome['errorKind'],
): 'timeout' | 'server_error' | 'invalid_response' | 'other' {
  return errorKind === 'timeout' || errorKind === 'server_error' || errorKind === 'invalid_response'
    ? errorKind
    : 'other';
}
