import { HOUR_MS } from 'src/utils/time/duration';
import type { HandoffReason, HandoffState } from '../contracts/handoff.types';
import { isLeavableReason } from '../contracts/queue-exit';

export const ACTIVE_EXPIRY_MS = 24 * HOUR_MS;
export const QUEUED_EXPIRY_MS = 72 * HOUR_MS;

export function isExpired(state: HandoffState, now: Date): boolean {
  if (state.status === 'active') {
    const last = Date.parse(state.lastAgentAt ?? state.since);
    return now.getTime() - last > ACTIVE_EXPIRY_MS;
  }
  return now.getTime() - Date.parse(state.since) > QUEUED_EXPIRY_MS;
}

export function toOpening(input: {
  conversationId: number;
  reason: HandoffReason;
  now: Date;
  handoffId: string;
  cycleId?: string;
}): HandoffState {
  const requestedAt = input.now.toISOString();
  return {
    status: 'opening',
    conversationId: input.conversationId,
    reason: input.reason,
    since: requestedAt,
    requestedAt,
    handoffId: input.handoffId,
    ...(input.cycleId ? { cycleId: input.cycleId } : {}),
  };
}

export function toQueued(state: HandoffState, reason?: HandoffReason): HandoffState {
  const keep = !reason || state.reason === 'emergency';
  return { ...state, status: 'queued', ...(keep ? {} : { reason }) };
}

export function touchAgent(state: HandoffState, now: Date): HandoffState {
  return { ...state, lastAgentAt: now.toISOString() };
}

export function toActive(state: HandoffState, now: Date, handoffId: string): HandoffState {
  const at = now.toISOString();
  return {
    ...state,
    status: 'active',
    since: at,
    handoffId,
    requestedAt: state.requestedAt ?? state.since,
    assumedAt: at,
    lastAgentAt: at,
  };
}

export function withQueueReply(state: HandoffState): HandoffState {
  return { ...state, queueReplies: (state.queueReplies ?? 0) + 1 };
}

export function canLeave(state: HandoffState): boolean {
  return !state.emergency && isLeavableReason(state.reason);
}
