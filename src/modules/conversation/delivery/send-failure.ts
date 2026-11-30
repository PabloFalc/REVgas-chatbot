import { WhatsappError, type WhatsappErrorKind } from 'src/core/errors/whatsapp/whatsapp.errors';
import { WINDOW_CLOSED_CODE } from '../desk/desk-events.service';

export const RETRY_DELAY_MS = 1_000;

const TRANSIENT_KINDS = new Set<WhatsappErrorKind>([
  'unavailable',
  'rate_limited',
  'unknown_outcome',
]);

export function isTransient(error: unknown): boolean {
  return error instanceof WhatsappError && TRANSIENT_KINDS.has(error.kind);
}

export function canRetryLater(error: unknown): boolean {
  if (isTransient(error)) return true;
  return (
    error instanceof WhatsappError && error.kind === 'rejected' && error.code === WINDOW_CLOSED_CODE
  );
}

export function failureReason(error: unknown): WhatsappErrorKind | 'unexpected' {
  return error instanceof WhatsappError ? error.kind : 'unexpected';
}
