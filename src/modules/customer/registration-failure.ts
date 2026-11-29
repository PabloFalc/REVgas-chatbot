import { RevgasError, type RevgasErrorKind } from 'src/core/erros/revgas/revgas.errors';

export function registrationFailureReason(error: unknown): RevgasErrorKind | 'unexpected' {
  return error instanceof RevgasError ? error.kind : 'unexpected';
}
