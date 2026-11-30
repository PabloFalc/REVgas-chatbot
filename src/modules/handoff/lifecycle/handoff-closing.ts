import { randomUUID } from 'node:crypto';
import { LEFT_NOTE } from '../contracts/handoff-note';
import { warnDesk } from '../desk/desk-errors';
import type { HandoffCollaborators } from './handoff-collaborators';
import { emitHandoffEvent, resolveCycle } from './handoff-metrics';
import { canLeave } from './handoff-state';

export class HandoffClosing {
  constructor(private readonly deps: HandoffCollaborators) {}

  async leaveQueue(phone: string): Promise<'left' | 'kept' | 'not_queued'> {
    const { repo, desk, mirror, active, logger, events, clock } = this.deps;
    const state = await active.load(phone);
    if (state?.status !== 'queued') return 'not_queued';
    if (!canLeave(state)) return 'kept';
    const now = clock.now();
    if (desk.enabled) {
      try {
        await desk.postNote(state.conversationId, LEFT_NOTE);
        await desk.setStatus(state.conversationId, 'resolved');
      } catch (error) {
        await mirror.forgetIfGone(phone, error);
        warnDesk(logger, phone, error, 'Falha ao resolver o ticket de quem saiu da fila');
      }
    }
    await repo.clearState(phone);
    await repo.clearThread(phone);
    emitHandoffEvent({
      events,
      name: 'handoff_left',
      state,
      handoffId: state.handoffId ?? randomUUID(),
      durationMs: now.getTime() - Date.parse(state.requestedAt ?? state.since),
    });
    return 'left';
  }

  async endFromDesk(phone: string, conversationId: number): Promise<boolean> {
    const { repo, events, clock } = this.deps;
    const state = await repo.getState(phone);
    const matched = state?.conversationId === conversationId;
    if (state && matched) {
      if (state.status === 'active') {
        const resolvedAt = clock.now();
        const assumedAt = Date.parse(state.assumedAt ?? state.since);
        emitHandoffEvent({
          events,
          name: 'handoff_resolved',
          state,
          handoffId: state.handoffId ?? randomUUID(),
          durationMs: resolvedAt.getTime() - assumedAt,
        });
      }
      resolveCycle(events, state, 'human_resolved');
      await repo.clearState(phone);
    }
    const thread = await repo.getThread(phone);
    if (thread?.conversationId === conversationId) await repo.clearThread(phone);
    return matched;
  }
}
