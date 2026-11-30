import { RevgasError, type RevgasErrorKind } from 'src/core/errors/revgas/revgas.errors';

export function registrationFailureReason(error: unknown): RevgasErrorKind | 'unexpected' {
  return error instanceof RevgasError ? error.kind : 'unexpected';
}
