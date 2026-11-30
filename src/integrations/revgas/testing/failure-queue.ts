import {
  mapRevgasError,
  RevgasResponseError,
  RevgasUnavailableError,
  RevgasUnknownOutcomeError,
} from '../../../core/errors/revgas/revgas.errors';
import { FailureQueue } from '../../testing/failure-queue';

export type RevgasFailureKind =
  | 'timeout'
  | 'network'
  | 'duplicate'
  | 'validation'
  | 'rate_limited'
  | 'server_error'
  | 'no_data'
  | 'invalid_schema';

export type RevgasAccess = 'read' | 'write';

const RESPONSE_BY_KIND: Partial<Record<RevgasFailureKind, { status: number; body: unknown }>> = {
  duplicate: { status: 409, body: { message: 'duplicate object' } },
  validation: { status: 422, body: { message: 'validation error' } },
  rate_limited: { status: 429, body: { message: 'rate limited' } },
  server_error: { status: 503, body: { message: 'server error' } },
};

function errorFor(kind: RevgasFailureKind, access: RevgasAccess): Error {
  const write = access === 'write';
  switch (kind) {
    case 'timeout':
      return write
        ? new RevgasUnknownOutcomeError(
            'RevGás request timed out; the operation outcome is unknown',
            'timeout',
          )
        : new RevgasUnavailableError('RevGás request timed out');
    case 'network':
      return write
        ? new RevgasUnknownOutcomeError(
            'RevGás network error; the operation outcome is unknown',
            'network',
          )
        : new RevgasUnavailableError('RevGás network error');
    case 'no_data':
      return new RevgasResponseError(
        'RevGás response does not match the expected schema',
        [{ path: 'id', message: 'Invalid input: expected number, received undefined' }],
        200,
      );
    case 'invalid_schema':
      return new RevgasResponseError(
        'RevGás response does not match the expected schema',
        [{ path: 'id', message: 'Invalid input: expected number, received string' }],
        200,
      );
    default: {
      const { status, body } = RESPONSE_BY_KIND[kind] as { status: number; body: unknown };
      if (write && status >= 500) {
        return new RevgasUnknownOutcomeError(
          'RevGás server error on a write; the operation outcome is unknown',
          'server_error',
        );
      }
      return mapRevgasError(status, body);
    }
  }
}

export class RevgasFailures extends FailureQueue<RevgasFailureKind> {
  trip(access: RevgasAccess, shape: 'item' | 'list' = 'item'): boolean {
    const kind = this.take();
    if (kind === undefined) {
      return false;
    }
    if (kind === 'no_data' && shape === 'list') {
      return true;
    }
    throw errorFor(kind, access);
  }
}

export abstract class FailingFake {
  protected readonly failures = new RevgasFailures();

  failNext(kind: RevgasFailureKind, times = 1): void {
    this.failures.failNext(kind, times);
  }

  clearFailures(): void {
    this.failures.clearFailures();
  }
}
