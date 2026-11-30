import { Injectable } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { errorName } from 'src/utils/error-name';
import { maskPhone } from 'src/utils/personal-data/mask';
import type { HandoffState } from '../contracts/handoff.types';
import { EMERGENCY_NOTE, pendingSaleNote, WINDOW_CLOSED_NOTE } from '../contracts/handoff-note';
import { HandoffRepository } from '../handoff.repository';
import { HandoffActiveStateService } from '../lifecycle/handoff-active-state.service';
import { canLeave } from '../lifecycle/handoff-state';
import { DeskGateway } from './desk.gateway';
import { errorKind, isGone, warnDesk } from './desk-errors';
import { DeskMirrorService, type ForwardResult } from './desk-mirror.service';

export type EmergencyResult = ForwardResult;

@Injectable()
export class DeskNoticesService {
  constructor(
    private readonly repo: HandoffRepository,
    private readonly desk: DeskGateway,
    private readonly mirror: DeskMirrorService,
    private readonly active: HandoffActiveStateService,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(DeskNoticesService.name);
  }

  async announceEmergency(phone: string, state: HandoffState): Promise<boolean> {
    if (state.status === 'queued' && canLeave(state)) {
      try {
        await this.repo.saveState(phone, { ...state, emergency: true });
      } catch (error) {
        this.logger.warn(
          { component: 'handoff', from: maskPhone(phone), error: errorName(error) },
          'Falha ao proteger o ticket de emergência contra a saída da fila',
        );
      }
    }
    try {
      await this.desk.postNote(state.conversationId, EMERGENCY_NOTE);
      return true;
    } catch (error) {
      this.warn(phone, error, 'Falha ao avisar a emergência ao atendente');
      return false;
    }
  }

  async flagEmergency(phone: string): Promise<EmergencyResult> {
    if (!this.desk.enabled) return 'desk_disabled';
    try {
      const state = await this.active.load(phone);
      if (!state) return 'no_active_conversation';
      const announced = await this.announceEmergency(phone, state);
      await this.markUrgent(phone, state.conversationId);
      return announced ? 'delivered' : 'failed';
    } catch (error) {
      await this.mirror.forgetIfGone(phone, error);
      this.warn(phone, error, 'Falha ao avisar a emergência ao atendente');
      return 'failed';
    }
  }

  async noteWindowClosed(conversationId: number): Promise<void> {
    if (!this.desk.enabled) return;
    try {
      await this.desk.postNote(conversationId, WINDOW_CLOSED_NOTE);
    } catch (error) {
      this.logger.warn(
        { component: 'handoff', error: errorKind(error) },
        'Falha ao avisar a janela de 24 h',
      );
    }
  }

  async noteWindowClosedFor(phone: string): Promise<void> {
    if (!this.desk.enabled) return;
    try {
      const state = await this.repo.getState(phone);
      if (!state) return;
      await this.desk.postNote(state.conversationId, WINDOW_CLOSED_NOTE);
    } catch (error) {
      await this.mirror.forgetIfGone(phone, error);
      this.warn(phone, error, 'Falha ao avisar a janela de 24 h');
    }
  }

  async notePendingSale(phone: string, saleId: number): Promise<boolean> {
    if (!this.desk.enabled) return false;
    try {
      const state = await this.repo.getState(phone);
      if (!state) return false;
      await this.desk.postNote(state.conversationId, pendingSaleNote(saleId));
      return true;
    } catch (error) {
      await this.mirror.forgetIfGone(phone, error);
      this.warn(phone, error, 'Falha ao avisar a venda pendente ao atendente');
      return false;
    }
  }

  private async markUrgent(phone: string, conversationId: number): Promise<void> {
    try {
      await this.desk.setPriority(conversationId, 'urgent');
    } catch (error) {
      if (isGone(error)) throw error;
      this.warn(phone, error, 'Falha ao marcar o ticket como urgente');
    }
  }

  private warn(phone: string, error: unknown, message: string): void {
    warnDesk(this.logger, phone, error, message);
  }
}
