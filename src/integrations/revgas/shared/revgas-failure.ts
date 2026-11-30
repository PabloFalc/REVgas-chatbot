import {
  isRetryableStatus,
  mapRevgasError,
  type RevgasError,
  RevgasUnavailableError,
  RevgasUnknownOutcomeError,
} from '../../../core/errors/revgas/revgas.errors';
import type { HttpOutcome } from '../../shared/http-outcome';

export type RevgasFailure = Exclude<HttpOutcome, { kind: 'response'; ok: true }>;

export function isTransientFailure(outcome: RevgasFailure): boolean {
  if (outcome.kind === 'failure') return true;
  return isRetryableStatus(outcome.status, outcome.body);
}

export function failureError(outcome: RevgasFailure, retryable: boolean): RevgasError {
  if (outcome.kind === 'response') return responseError(outcome, retryable);
  if (!retryable) {
    return new RevgasUnknownOutcomeError(
      outcome.timedOut
        ? 'RevGás request timed out; the operation outcome is unknown'
        : 'RevGás network error; the operation outcome is unknown',
      outcome.timedOut ? 'timeout' : 'network',
    );
  }
  return new RevgasUnavailableError(
    outcome.timedOut ? 'RevGás request timed out' : 'RevGás network error',
  );
}

function responseError(
  outcome: Extract<RevgasFailure, { kind: 'response' }>,
  retryable: boolean,
): RevgasError {
  if (!retryable && outcome.status >= 500) {
    return new RevgasUnknownOutcomeError(
      'RevGás server error on a write; the operation outcome is unknown',
      'server_error',
    );
  }
  return mapRevgasError(outcome.status, outcome.body);
}
