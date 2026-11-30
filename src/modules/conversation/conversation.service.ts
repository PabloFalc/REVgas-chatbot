import { Injectable } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import type {
  InboundMessageEvent,
  StatusEvent,
  WebhookEvent,
} from 'src/integrations/whatsapp/webhook/webhook.schemas';
import { DeskMirrorService } from 'src/modules/handoff/desk/desk-mirror.service';
import { HandoffService } from 'src/modules/handoff/handoff.service';
import { maskPhone } from 'src/utils/personal-data/mask';
import { BotEventsRepository } from '../metrics/bot-events.repository';
import { ReplySender } from './delivery/reply-sender';
import { type ConversationRoute, settleSaleNotice } from './delivery/sale-notice';
import { WINDOW_CLOSED_CODE } from './desk/desk-events.service';
import { DeskRelay } from './desk/desk-relay';
import { errorInfo } from './error-info';
import type { OrderState } from './flow/flow.types';
import { detectEmergency } from './flow/human-handoff/emergency';
import { msg } from './flow/messages/messages';
import { text } from './flow/messages/replies';
import { FlowToolsService } from './flow-tools/flow-tools';
import { MessagingGateway } from './messaging.gateway';
import { agentTurn } from './processing/agent-turn';
import { botTurn } from './processing/bot-turn';
import { toDeskInbound, toIncoming } from './processing/incoming';
import { resumeFromQueue } from './processing/queue';
import type { TurnDeps, TurnInput } from './processing/turn';
import { ConversationRepository, type LockOutcome } from './state/conversation.repository';

@Injectable()
export class ConversationService {
  private readonly deps: TurnDeps;

  constructor(
    private readonly conversations: ConversationRepository,
    private readonly messaging: MessagingGateway,
    flowTools: FlowToolsService,
    private readonly handoff: HandoffService,
    deskMirror: DeskMirrorService,
    private readonly logger: PinoLogger,
    events: BotEventsRepository,
  ) {
    this.logger.setContext(ConversationService.name);
    const sender = new ReplySender(messaging, conversations, events, logger);
    this.deps = {
      conversations,
      flowTools,
      handoff,
      logger,
      events,
      sender,
      relay: new DeskRelay(handoff, deskMirror, events, logger),
      settleSaleNotice: (phone, route, log) =>
        settleSaleNotice(
          {
            conversations,
            handoff,
            logger,
            send: (to, replies, l) => sender.sendAll(to, replies, l),
          },
          phone,
          route,
          log,
        ),
    };
  }

  async handle(events: WebhookEvent[]): Promise<void> {
    for (const event of events) {
      try {
        if (event.kind === 'message') {
          await this.onMessage(event);
        } else {
          await this.onStatus(event);
        }
      } catch (error) {
        this.logger.error(
          { component: 'conversation', messageId: event.id, error: errorInfo(error) },
          'Falha ao processar evento do WhatsApp',
        );
      }
    }
  }

  private async onMessage(event: InboundMessageEvent): Promise<void> {
    const startedAt = Date.now();
    const log = {
      component: 'conversation',
      messageId: event.id,
      from: maskPhone(event.from),
      type: event.content.type,
    };

    if (!(await this.conversations.claimMessage(event.id))) {
      this.logger.debug(log, 'Mensagem repetida ignorada');
      return;
    }

    this.logger.info(log, 'Mensagem recebida');
    await this.markAsRead(event.id, log);

    const incoming = toIncoming(event);
    const { sender } = this.deps;
    let started = false;
    let outcome: LockOutcome<void>;
    try {
      outcome = await this.conversations.withPhoneLock(event.from, () => {
        started = true;
        return this.processTurn(incoming, startedAt, log);
      });
    } catch (error) {
      if (started) {
        if (!sender.hasAnswered(log)) {
          await sender.sendAll(event.from, [text(msg.unavailable)], log).catch(() => undefined);
        }
        throw error;
      }
      this.logger.error({ ...log, error: errorInfo(error) }, 'Falha ao obter o lock do telefone');
      await this.conversations.releaseMessage(event.id);
      await sender.sendAll(event.from, [text(msg.unavailable)], log);
      return;
    }
    if (!outcome.ran) {
      this.logger.warn(log, 'Lock do telefone não liberou a tempo; mensagem não processada');
      await this.conversations.releaseMessage(event.id);
      await sender.sendAll(event.from, [text(msg.busy)], log);
    }
  }

  private async markAsRead(messageId: string, log: object): Promise<void> {
    try {
      await this.messaging.markAsRead(messageId);
    } catch (error) {
      this.logger.warn({ ...log, error: errorInfo(error) }, 'Falha ao marcar mensagem como lida');
    }
  }

  private async processTurn(
    incoming: TurnInput['incoming'],
    startedAt: number,
    log: object,
  ): Promise<void> {
    const phone = incoming.from;
    const inbound = toDeskInbound(incoming.content);
    const context = await this.loadContext(phone, log);
    if (context === null) {
      await this.deps.sender.sendAll(phone, [text(msg.unavailable)], log);
      return;
    }
    const urgent = inbound.type === 'text' && detectEmergency(inbound.text);
    const deferNotice = urgent && context.route !== 'agent';
    const saleNotice = deferNotice
      ? []
      : await this.deps.settleSaleNotice(phone, context.route, log);
    if (context.route === 'agent') {
      await agentTurn(this.deps, phone, inbound, urgent, log);
      return;
    }
    const input: TurnInput = { incoming, inbound, saleNotice, deferNotice, startedAt };
    if (context.route === 'bot') {
      await botTurn(this.deps, input, incoming, context.before, [], log);
      return;
    }
    const resumed = await resumeFromQueue(this.deps, input, log);
    if (resumed === null) return;
    await botTurn(this.deps, input, resumed.turn, resumed.before, [text(msg.leftQueue)], log);
  }

  private async loadContext(
    phone: string,
    log: object,
  ): Promise<{ route: ConversationRoute; before: OrderState | null } | null> {
    try {
      const route = await this.handoff.routeFor(phone);
      const before = route === 'bot' ? await this.conversations.loadOrder(phone) : null;
      return { route, before };
    } catch (error) {
      this.logger.error({ ...log, error: errorInfo(error) }, 'Falha ao ler o estado da conversa');
      return null;
    }
  }

  private async onStatus(event: StatusEvent): Promise<void> {
    const log = {
      component: 'conversation',
      messageId: event.id,
      status: event.status,
      recipient: event.recipient ? maskPhone(event.recipient) : undefined,
    };
    if (event.status === 'failed') {
      this.logger.warn({ ...log, errorCodes: event.errorCodes }, 'Mensagem não entregue');
      if (event.recipient && event.errorCodes.includes(WINDOW_CLOSED_CODE)) {
        await this.handoff.noteWindowClosedFor(event.recipient);
      }
      return;
    }
    this.logger.debug(log, 'Status de mensagem');
  }
}
