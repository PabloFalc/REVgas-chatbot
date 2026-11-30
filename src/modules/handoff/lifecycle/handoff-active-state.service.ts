import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { BotEventsRepository } from 'src/modules/metrics/bot-events.repository';
import type { HandoffState } from '../contracts/handoff.types';
import { EXPIRED_NOTE } from '../contracts/handoff-note';
import { DeskGateway } from '../desk/desk.gateway';
import { warnDesk } from '../desk/desk-errors';
import { HandoffRepository } from '../handoff.repository';
import { HANDOFF_CLOCK, type HandoffClock } from '../handoff.tokens';
import { emitHandoffEvent, resolveCycle } from './handoff-metrics';
import { isExpired } from './handoff-state';

@Injectable()
export class HandoffActiveStateService {
  private readonly clock: HandoffClock;

  constructor(
    private readonly repo: HandoffRepository,
    private readonly desk: DeskGateway,
    private readonly logger: PinoLogger,
    @Optional() @Inject(HANDOFF_CLOCK) clock?: HandoffClock,
    private readonly events?: BotEventsRepository,
  ) {
    this.clock = clock ?? { now: () => new Date() };
    this.logger.setContext(HandoffActiveStateService.name);
  }

  async load(phone: string): Promise<HandoffState | null> {
    const state = await this.repo.getState(phone);
    if (!state) return null;
    const now = this.clock.now();
    if (!isExpired(state, now)) return state;
    emitHandoffEvent({
      events: this.events,
      name: 'handoff_expired',
      state,
      handoffId: state.handoffId ?? randomUUID(),
      durationMs: now.getTime() - Date.parse(state.requestedAt ?? state.since),
    });
    resolveCycle(this.events, state, 'handoff_expired');
    if (this.desk.enabled) {
      try {
        await this.desk.postNote(state.conversationId, EXPIRED_NOTE);
        await this.desk.setStatus(state.conversationId, 'resolved');
      } catch (error) {
        warnDesk(this.logger, phone, error, 'Falha ao resolver handoff expirado');
      }
    }
    await this.repo.clearState(phone);
    await this.repo.clearThread(phone);
    return null;
  }
}
