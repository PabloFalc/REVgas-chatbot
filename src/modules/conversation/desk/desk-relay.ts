import type { PinoLogger } from 'nestjs-pino';
import type { DeskInbound } from 'src/modules/handoff/contracts/handoff.types';
import type {
  DeskMirrorService,
  ForwardResult,
} from 'src/modules/handoff/desk/desk-mirror.service';
import type { EmergencyResult, HandoffService } from 'src/modules/handoff/handoff.service';
import type { BotEventsRepository } from '../../metrics/bot-events.repository';
import type { IncomingMessage, Reply } from '../contracts/conversation.types';
import { errorInfo } from '../error-info';
import { CPF_STEPS, type OrderState, type StepResult } from '../flow/flow.types';
import { replyText } from '../reply-text';

const DIGITS_ONLY = /^\d[\d\s.-]*$/;

const FORWARD_NOT_DELIVERED: Record<Exclude<ForwardResult, 'delivered'>, string> = {
  failed: 'Mensagem do cliente não chegou ao atendente',
  no_active_conversation: 'Mensagem do cliente não repassada: sem conversa ativa no atendimento',
  desk_disabled: 'Mensagem do cliente não repassada: atendimento desligado',
};

const EMERGENCY_NOT_NOTIFIED: Record<Exclude<EmergencyResult, 'delivered'>, string> = {
  failed: 'Emergência não chegou ao atendente',
  no_active_conversation: 'Emergência não avisada: sem conversa ativa no atendimento',
  desk_disabled: 'Emergência não avisada: atendimento desligado',
};

export type MirroredTurn = {
  incoming: IncomingMessage;
  inbound: DeskInbound;
  replies: Reply[];
  before: OrderState | null;
  result: StepResult;
};

function isSensitiveTurn(inbound: DeskInbound, before: OrderState | null): boolean {
  if (before !== null) return CPF_STEPS.includes(before.step);
  return inbound.type === 'text' && DIGITS_ONLY.test(inbound.text.trim());
}

export class DeskRelay {
  constructor(
    private readonly handoff: HandoffService,
    private readonly deskMirror: DeskMirrorService,
    private readonly events: BotEventsRepository,
    private readonly logger: PinoLogger,
  ) {}

  async forward(phone: string, inbound: DeskInbound, log: object): Promise<void> {
    try {
      const result = await this.deskMirror.forwardToAgent(phone, inbound);
      if (result === 'delivered') this.logger.info(log, 'Mensagem repassada ao atendente');
      else this.logger.warn(log, FORWARD_NOT_DELIVERED[result]);
      if (result === 'failed') {
        this.events.record({ name: 'desk_forward_failed', reason: 'message' });
      }
    } catch (error) {
      this.logger.warn({ ...log, error: errorInfo(error) }, 'Falha ao repassar ao atendente');
    }
  }

  async mirrorBotReplies(phone: string, replies: Reply[], log: object): Promise<void> {
    try {
      await this.deskMirror.mirrorOutgoing(phone, replies.map(replyText));
    } catch (error) {
      this.logger.warn({ ...log, error: errorInfo(error) }, 'Falha ao espelhar a resposta do bot');
    }
  }

  async flagEmergency(phone: string, log: object): Promise<void> {
    try {
      const result = await this.handoff.flagEmergency(phone);
      if (result === 'delivered') this.logger.info(log, 'Emergência avisada ao atendente');
      else this.logger.warn(log, EMERGENCY_NOT_NOTIFIED[result]);
      if (result === 'failed') {
        this.events.record({ name: 'desk_forward_failed', reason: 'emergency' });
      }
    } catch (error) {
      this.logger.warn({ ...log, error: errorInfo(error) }, 'Falha ao avisar a emergência');
    }
  }

  async mirrorTurn(turn: MirroredTurn, log: object): Promise<void> {
    const { incoming, inbound, replies, before, result } = turn;
    try {
      await this.deskMirror.recordTurn({
        phone: incoming.from,
        name: incoming.name,
        inbound,
        sensitive: isSensitiveTurn(inbound, before),
        botMessages: replies.map(replyText),
        newCycle: before === null,
        ended: result.state === null,
        saleId: result.saleId,
      });
    } catch (error) {
      this.logger.warn({ ...log, error: errorInfo(error) }, 'Falha ao espelhar a conversa');
    }
  }

  async mirrorQueuedTurn(
    incoming: IncomingMessage,
    inbound: DeskInbound,
    replies: Reply[],
    log: object,
  ): Promise<void> {
    try {
      await this.deskMirror.recordTurn({
        phone: incoming.from,
        name: incoming.name,
        inbound,
        sensitive: isSensitiveTurn(inbound, null),
        botMessages: replies.map(replyText),
        newCycle: false,
        ended: false,
      });
    } catch (error) {
      this.logger.warn({ ...log, error: errorInfo(error) }, 'Falha ao espelhar a conversa');
    }
  }
}
