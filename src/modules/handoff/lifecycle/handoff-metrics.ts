import type { BotEventsRepository } from 'src/modules/metrics/bot-events.repository';
import type { HandoffState } from '../contracts/handoff.types';

export function emitHandoffEvent(
  events: BotEventsRepository | undefined,
  name: 'handoff_assumed' | 'handoff_resolved' | 'handoff_expired' | 'handoff_left',
  state: HandoffState,
  handoffId: string,
  durationMs: number,
): void {
  events?.record({
    name,
    cycleId: state.cycleId,
    handoffId,
    durationMs: Math.max(0, durationMs),
  });
}

export function resolveCycle(
  events: BotEventsRepository | undefined,
  state: HandoffState,
  outcome: 'human_resolved' | 'handoff_expired',
): void {
  if (!state.cycleId) return;
  events?.record({ name: 'conversation_resolved', cycleId: state.cycleId, outcome });
}
