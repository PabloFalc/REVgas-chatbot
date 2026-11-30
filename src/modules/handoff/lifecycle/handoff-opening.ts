import { randomUUID } from 'node:crypto';
import { hideCpfs } from 'src/utils/personal-data/cpf';
import { maskPhone } from 'src/utils/personal-data/mask';
import type {
  HandoffOutcome,
  HandoffRequest,
  HandoffState,
  HandoffStatus,
} from '../contracts/handoff.types';
import { handoffNote } from '../contracts/handoff-note';
import { errorKind, isGone, isUnknownOutcome, warnDesk } from '../desk/desk-errors';
import type { HandoffCollaborators } from './handoff-collaborators';
import { toOpening, toQueued } from './handoff-state';
import { ticketMetaFor } from './needs-human';

type TicketOpening = 'opened' | 'refused' | 'uncertain';

export class HandoffOpening {
  constructor(private readonly deps: HandoffCollaborators) {}

  async run(
    request: HandoffRequest,
    outcome: (status: HandoffStatus) => HandoffOutcome,
  ): Promise<HandoffOutcome> {
    const { repo, desk, active, notices, events } = this.deps;
    const { phone } = request;
    const state = await active.load(phone);
    if (state && request.reason === 'emergency') await notices.announceEmergency(phone, state);
    if (state?.status === 'queued') return outcome('alreadyQueued');
    if (state?.status === 'active') return outcome('active');
    const reused = state?.status === 'opening';
    const attempt = reused
      ? await this.protectEmergency(phone, state, request)
      : await this.startAttempt(phone, request);
    const { conversationId } = attempt;
    const opened = await this.openTicket(phone, conversationId, reused);
    if (opened === 'refused') {
      events?.record({ name: 'desk_forward_failed', reason: 'handoff' });
      if (!reused) await this.dropState(phone);
      return outcome('unavailable');
    }
    if (opened === 'uncertain') {
      events?.record({ name: 'desk_forward_failed', reason: 'handoff_uncertain' });
      return outcome('unavailable');
    }
    const queued = toQueued(attempt, request.reason);
    const reason = queued.reason === 'emergency' ? 'emergency' : request.reason;
    await repo.saveState(phone, queued);
    try {
      await desk.postNote(conversationId, hideCpfs(handoffNote(reason, request.summary)));
    } catch (error) {
      if (isGone(error)) throw error;
      this.warn(phone, error, 'Falha ao anotar o ticket; handoff mantido na fila');
    }
    const { label, priority } = ticketMetaFor(reason);
    await this.tag(phone, () => desk.setLabel(conversationId, label), 'a etiqueta');
    await this.tag(phone, () => desk.setPriority(conversationId, priority), 'a prioridade');
    return outcome('queued');
  }

  private async protectEmergency(
    phone: string,
    state: HandoffState,
    request: HandoffRequest,
  ): Promise<HandoffState> {
    if (request.reason !== 'emergency' || state.reason === 'emergency') return state;
    const protectedState = { ...state, reason: request.reason };
    await this.deps.repo.saveState(phone, protectedState);
    return protectedState;
  }

  private async startAttempt(phone: string, request: HandoffRequest): Promise<HandoffState> {
    const attempt = toOpening({
      conversationId: await this.deps.mirror.ensureThread(phone),
      reason: request.reason,
      now: this.deps.clock.now(),
      handoffId: randomUUID(),
      cycleId: request.cycleId,
    });
    await this.deps.repo.saveState(phone, attempt);
    return attempt;
  }

  private async openTicket(
    phone: string,
    conversationId: number,
    reused: boolean,
  ): Promise<TicketOpening> {
    const { desk, logger } = this.deps;
    try {
      await desk.setStatus(conversationId, 'open');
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
      await desk.setStatus(conversationId, 'open');
      return 'opened';
    } catch (error) {
      if (isGone(error)) throw error;
      logger.error(
        { component: 'handoff', from: maskPhone(phone), error: errorKind(error) },
        'Resultado incerto ao abrir o ticket; fila não afirmada ao cliente',
      );
      return 'uncertain';
    }
  }

  private async dropState(phone: string): Promise<void> {
    try {
      await this.deps.repo.clearState(phone);
    } catch (error) {
      this.deps.logger.error(
        { component: 'handoff', from: maskPhone(phone), error: errorKind(error) },
        'Falha ao limpar o estado da fila; estado pode ter ficado opening sem ticket aberto',
      );
      this.deps.events?.record({ name: 'desk_forward_failed', reason: 'handoff_cleanup' });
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

  private warn(phone: string, error: unknown, message: string): void {
    warnDesk(this.deps.logger, phone, error, message);
  }
}
