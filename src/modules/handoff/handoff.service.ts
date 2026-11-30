import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { BotEventsRepository } from 'src/modules/metrics/bot-events.repository';
import { hideCpfs } from 'src/utils/cpf';
import { maskPhone } from 'src/utils/mask';
import { isOpenAt, nextOpening, type ServiceWindow } from 'src/utils/service-hours';
import type {
  HandoffOutcome,
  HandoffRequest,
  HandoffState,
  HandoffStatus,
  ServiceHoursInfo,
} from './contracts/handoff.types';
import { handoffNote, LEFT_NOTE } from './contracts/handoff-note';
import { DeskGateway } from './desk.gateway';
import { errorKind, isGone, isUnknownOutcome, warnDesk } from './desk-errors';
import { DeskMirrorService } from './desk-mirror.service';
import { DeskNoticesService, type EmergencyResult } from './desk-notices.service';
import { HandoffRepository } from './handoff.repository';
import { HANDOFF_CLOCK, type HandoffClock, SERVICE_HOURS } from './handoff.tokens';
import { HandoffActiveStateService } from './handoff-active-state.service';
import { emitHandoffEvent, resolveCycle } from './handoff-metrics';
import {
  canLeave,
  isExpired,
  toActive,
  toOpening,
  toQueued,
  touchAgent,
  withQueueReply,
} from './handoff-state';
import { ticketMetaFor } from './needs-human';

export type { EmergencyResult };

@Injectable()
export class HandoffService {
  private readonly clock: HandoffClock;
  private readonly hours: ServiceWindow[];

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
      return await this.mirror.retryIfGone(phone, () => this.handoff(request, outcome));
    } catch (error) {
      this.warn(phone, error, 'Falha ao transferir para o atendente');
      return outcome('unavailable');
    }
  }

  private async handoff(
    request: HandoffRequest,
    outcome: (status: HandoffStatus) => HandoffOutcome,
  ): Promise<HandoffOutcome> {
    const { phone } = request;
    const state = await this.active.load(phone);
    if (state && request.reason === 'emergency') await this.notices.announceEmergency(phone, state);
    if (state?.status === 'queued') return outcome('alreadyQueued');
    if (state?.status === 'active') return outcome('active');
    const reused = state?.status === 'opening';
    const attempt = reused
      ? await this.protectEmergency(phone, state, request)
      : await this.startAttempt(phone, request);
    const { conversationId } = attempt;
    const opened = await this.openTicket(phone, conversationId, reused);
    if (opened === 'refused') {
      this.events?.record({ name: 'desk_forward_failed', reason: 'handoff' });
      if (!reused) await this.dropState(phone);
      return outcome('unavailable');
    }
    if (opened === 'uncertain') {
      this.events?.record({ name: 'desk_forward_failed', reason: 'handoff_uncertain' });
      return outcome('unavailable');
    }
    const queued = toQueued(attempt, request.reason);
    const reason = queued.reason === 'emergency' ? 'emergency' : request.reason;
    await this.repo.saveState(phone, queued);
    try {
      await this.desk.postNote(conversationId, hideCpfs(handoffNote(reason, request.summary)));
    } catch (error) {
      if (isGone(error)) throw error;
      this.warn(phone, error, 'Falha ao anotar o ticket; handoff mantido na fila');
    }
    const { label, priority } = ticketMetaFor(reason);
    await this.tag(phone, () => this.desk.setLabel(conversationId, label), 'a etiqueta');
    await this.tag(phone, () => this.desk.setPriority(conversationId, priority), 'a prioridade');
    return outcome('queued');
  }

  private async protectEmergency(
    phone: string,
    state: HandoffState,
    request: HandoffRequest,
  ): Promise<HandoffState> {
    if (request.reason !== 'emergency' || state.reason === 'emergency') return state;
    const protectedState = { ...state, reason: request.reason };
    await this.repo.saveState(phone, protectedState);
    return protectedState;
  }

  private async startAttempt(phone: string, request: HandoffRequest): Promise<HandoffState> {
    const attempt = toOpening({
      conversationId: await this.mirror.ensureThread(phone),
      reason: request.reason,
      now: this.clock.now(),
      handoffId: randomUUID(),
      cycleId: request.cycleId,
    });
    await this.repo.saveState(phone, attempt);
    return attempt;
  }

  private async openTicket(
    phone: string,
    conversationId: number,
    reused: boolean,
  ): Promise<'opened' | 'refused' | 'uncertain'> {
    try {
      await this.desk.setStatus(conversationId, 'open');
      return 'opened';
    } catch (error) {
      if (isGone(error)) throw error;
      if (!isUnknownOutcome(error)) {
        this.warn(
          phone,
          error,
          reused
            ? 'Falha ao abrir o ticket; a tentativa anterior segue pendente e o estado foi mantido'
            : 'Falha ao abrir o ticket; o ticket não foi aberto para o atendente',
        );
        return 'refused';
      }
    }
    try {
      await this.desk.setStatus(conversationId, 'open');
      return 'opened';
    } catch (error) {
      if (isGone(error)) throw error;
      this.logger.error(
        { component: 'handoff', from: maskPhone(phone), error: errorKind(error) },
        'Resultado incerto ao abrir o ticket; fila não afirmada ao cliente',
      );
      return 'uncertain';
    }
  }

  private async dropState(phone: string): Promise<void> {
    try {
      await this.repo.clearState(phone);
    } catch (error) {
      this.logger.error(
        { component: 'handoff', from: maskPhone(phone), error: errorKind(error) },
        'Falha ao limpar o estado da fila; estado pode ter ficado opening sem ticket aberto',
      );
      this.events?.record({ name: 'desk_forward_failed', reason: 'handoff_cleanup' });
    }
  }

  private async tag(phone: string, apply: () => Promise<void>, what: string): Promise<void> {
    try {
      await apply();
    } catch (error) {
      if (isGone(error)) throw error;
      this.warn(phone, error, `Falha ao aplicar ${what} no ticket; handoff mantido na fila`);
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
    emitHandoffEvent(
      this.events,
      'handoff_assumed',
      previous,
      handoffId,
      now.getTime() - Date.parse(requestedAt),
    );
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

  async leaveQueue(phone: string): Promise<'left' | 'kept' | 'not_queued'> {
    const state = await this.active.load(phone);
    if (state?.status !== 'queued') return 'not_queued';
    if (!canLeave(state)) return 'kept';
    const now = this.clock.now();
    if (this.desk.enabled) {
      try {
        await this.desk.postNote(state.conversationId, LEFT_NOTE);
        await this.desk.setStatus(state.conversationId, 'resolved');
      } catch (error) {
        await this.mirror.forgetIfGone(phone, error);
        this.warn(phone, error, 'Falha ao resolver o ticket de quem saiu da fila');
      }
    }
    await this.repo.clearState(phone);
    await this.repo.clearThread(phone);
    emitHandoffEvent(
      this.events,
      'handoff_left',
      state,
      state.handoffId ?? randomUUID(),
      now.getTime() - Date.parse(state.requestedAt ?? state.since),
    );
    return 'left';
  }

  async endFromDesk(phone: string, conversationId: number): Promise<boolean> {
    const state = await this.repo.getState(phone);
    const matched = state?.conversationId === conversationId;
    if (state && matched) {
      if (state.status === 'active') {
        const resolvedAt = this.clock.now();
        const assumedAt = Date.parse(state.assumedAt ?? state.since);
        emitHandoffEvent(
          this.events,
          'handoff_resolved',
          state,
          state.handoffId ?? randomUUID(),
          resolvedAt.getTime() - assumedAt,
        );
      }
      resolveCycle(this.events, state, 'human_resolved');
      await this.repo.clearState(phone);
    }
    const thread = await this.repo.getThread(phone);
    if (thread?.conversationId === conversationId) await this.repo.clearThread(phone);
    return matched;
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
