import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { BotEventsRepository } from 'src/modules/metrics/bot-events.repository';
import { isOpenAt, nextOpening, type ServiceWindow } from 'src/utils/time/service-hours';
import type {
  HandoffOutcome,
  HandoffRequest,
  HandoffStatus,
  ServiceHoursInfo,
} from './contracts/handoff.types';
import { DeskGateway } from './desk/desk.gateway';
import { warnDesk } from './desk/desk-errors';
import { DeskMirrorService } from './desk/desk-mirror.service';
import { DeskNoticesService, type EmergencyResult } from './desk/desk-notices.service';
import { HandoffRepository } from './handoff.repository';
import { HANDOFF_CLOCK, type HandoffClock, SERVICE_HOURS } from './handoff.tokens';
import { HandoffActiveStateService } from './lifecycle/handoff-active-state.service';
import { HandoffClosing } from './lifecycle/handoff-closing';
import { emitHandoffEvent } from './lifecycle/handoff-metrics';
import { HandoffOpening } from './lifecycle/handoff-opening';
import {
  canLeave,
  isExpired,
  toActive,
  touchAgent,
  withQueueReply,
} from './lifecycle/handoff-state';

export type { EmergencyResult };

@Injectable()
export class HandoffService {
  private readonly clock: HandoffClock;
  private readonly hours: ServiceWindow[];
  private readonly opening: HandoffOpening;
  private readonly closing: HandoffClosing;

  constructor(
    private readonly repo: HandoffRepository,
    private readonly desk: DeskGateway,
    private readonly mirror: DeskMirrorService,
    private readonly active: HandoffActiveStateService,
    private readonly notices: DeskNoticesService,
    private readonly logger: PinoLogger,
    @Optional() @Inject(HANDOFF_CLOCK) clock?: HandoffClock,
    @Optional() @Inject(SERVICE_HOURS) hours?: ServiceWindow[],
    private readonly events?: BotEventsRepository,
  ) {
    this.clock = clock ?? { now: () => new Date() };
    this.hours = hours ?? [];
    this.logger.setContext(HandoffService.name);
    const collaborators = {
      repo,
      desk,
      mirror,
      active,
      notices,
      logger,
      clock: this.clock,
      events,
    };
    this.opening = new HandoffOpening(collaborators);
    this.closing = new HandoffClosing(collaborators);
  }

  serviceHours(): ServiceHoursInfo {
    const now = this.clock.now();
    return {
      open: isOpenAt(this.hours, now),
      nextOpening: nextOpening(this.hours, now),
      windows: this.hours,
    };
  }

  async requestHandoff(request: HandoffRequest): Promise<HandoffOutcome> {
    const { open, nextOpening: opening } = this.serviceHours();
    const outcome = (status: HandoffStatus): HandoffOutcome => ({
      status,
      open,
      nextOpening: opening,
    });
    if (!this.desk.enabled) return outcome('unavailable');
    const { phone } = request;
    try {
      return await this.mirror.retryIfGone(phone, () => this.opening.run(request, outcome));
    } catch (error) {
      this.warn(phone, error, 'Falha ao transferir para o atendente');
      return outcome('unavailable');
    }
  }

  async routeFor(phone: string): Promise<'bot' | 'queued' | 'agent'> {
    const state = await this.active.load(phone);
    if (!state) return 'bot';
    if (state.status === 'opening') return 'bot';
    return state.status === 'active' ? 'agent' : 'queued';
  }

  flagEmergency(phone: string): Promise<EmergencyResult> {
    return this.notices.flagEmergency(phone);
  }

  noteWindowClosed(conversationId: number): Promise<void> {
    return this.notices.noteWindowClosed(conversationId);
  }

  noteWindowClosedFor(phone: string): Promise<void> {
    return this.notices.noteWindowClosedFor(phone);
  }

  notePendingSale(phone: string, saleId: number): Promise<boolean> {
    return this.notices.notePendingSale(phone, saleId);
  }

  async markAgentMessage(
    phone: string,
    conversationId: number,
  ): Promise<{ accepted: boolean; becameActive: boolean }> {
    const ignored = { accepted: false, becameActive: false };
    if (!this.desk.enabled) return ignored;
    const previous = await this.repo.getState(phone);
    if (previous?.conversationId !== conversationId) return ignored;
    const now = this.clock.now();
    if (previous.status === 'active') {
      await this.repo.saveState(phone, touchAgent(previous, now));
      await this.repo.saveThread(phone, { conversationId });
      return { accepted: true, becameActive: false };
    }
    const requestedAt = previous.requestedAt ?? previous.since;
    const handoffId = previous.handoffId ?? randomUUID();
    await this.repo.saveState(phone, toActive(previous, now, handoffId));
    await this.repo.saveThread(phone, { conversationId });
    emitHandoffEvent({
      events: this.events,
      name: 'handoff_assumed',
      state: previous,
      handoffId,
      durationMs: now.getTime() - Date.parse(requestedAt),
    });
    return { accepted: true, becameActive: true };
  }

  async registerQueueReply(phone: string): Promise<number> {
    const state = await this.active.load(phone);
    if (state?.status !== 'queued') return 1;
    const next = withQueueReply(state);
    await this.repo.saveState(phone, next);
    return next.queueReplies ?? 1;
  }

  async canLeaveQueue(phone: string): Promise<boolean> {
    const state = await this.active.load(phone);
    return state?.status === 'queued' && canLeave(state);
  }

  leaveQueue(phone: string): Promise<'left' | 'kept' | 'not_queued'> {
    return this.closing.leaveQueue(phone);
  }

  endFromDesk(phone: string, conversationId: number): Promise<boolean> {
    return this.closing.endFromDesk(phone, conversationId);
  }

  async queueStats(): Promise<{ size: number; oldestAgeMs: number | null }> {
    const now = this.clock.now();
    const queued = (await this.repo.listStates()).filter(
      state => state.status === 'queued' && !isExpired(state, now),
    );
    const ages = queued.map(state =>
      Math.max(0, now.getTime() - Date.parse(state.requestedAt ?? state.since)),
    );
    return { size: queued.length, oldestAgeMs: ages.length ? Math.max(...ages) : null };
  }

  claimDeskMessage(messageId: number): Promise<boolean> {
    return this.repo.claimDeskMessage(messageId);
  }

  releaseDeskMessage(messageId: number): Promise<void> {
    return this.repo.releaseDeskMessage(messageId);
  }

  private warn(phone: string, error: unknown, message: string): void {
    warnDesk(this.logger, phone, error, message);
  }
}
