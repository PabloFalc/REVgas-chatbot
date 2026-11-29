import type { HandoffReason } from './handoff.types';

const LEAVABLE_REASONS: ReadonlySet<HandoffReason> = new Set<HandoffReason>([
  'customer_request',
  'quantity_limit',
  'sale_failed',
]);

export function isLeavableReason(reason: HandoffReason | 'agent'): boolean {
  return LEAVABLE_REASONS.has(reason as HandoffReason);
}
