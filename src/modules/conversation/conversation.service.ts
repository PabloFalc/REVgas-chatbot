import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { RevgasError } from 'src/core/erros/revgas/revgas.errors';
import { WhatsappError, type WhatsappErrorKind } from 'src/core/erros/whatsapp/whatsapp.errors';
import type {
  InboundMessageEvent,
  StatusEvent,
  WebhookEvent,
} from 'src/integrations/whatsapp/webhook/webhook.schemas';
import type { DeskInbound } from 'src/modules/handoff/contracts/handoff.types';
import { DeskMirrorService, type ForwardResult } from 'src/modules/handoff/desk-mirror.service';
import { type EmergencyResult, HandoffService } from 'src/modules/handoff/handoff.service';
import { maskPhone } from 'src/utils/mask';
import { BotEventsRepository } from '../metrics/bot-events.repository';
import type { MetricEvent } from '../metrics/contracts/metrics.types';
import type {
  IncomingContent,
  IncomingMessage,
  Reply,
  SaleNotice,
} from './contracts/conversation.types';
import { ConversationRepository, type LockOutcome } from './conversation.repository';
import { WINDOW_CLOSED_CODE } from './desk-events.service';
import { isAcknowledgement } from './flow/closing';
import { detectEmergency } from './flow/emergency';
import { runFlow } from './flow/flow';
import { CPF_STEPS, type OrderState, type StepResult, type ToolError } from './flow/flow.types';
import {
  asksForAgent,
  asksToLeaveQueue,
  HANDOFF_CHOICE,
  ORDER_START_CHOICE,
  QUEUE_LEAVE_CHOICE,
  queueNotice,
} from './flow/handoff';
import { isStepChoice } from './flow/input';
import { msg } from './flow/messages';
import { QUESTION_NUDGE_AFTER_MS, REMINDER_AFTER_MS } from './flow/reminder';
import { text } from './flow/replies';
import { FlowToolsService } from './flow-tools';
import { MessagingGateway } from './messaging.gateway';
import { replyText } from './reply-text';

function toIncoming(event: InboundMessageEvent): IncomingMessage {
  const { content } = event;
  return {
    id: event.id,
    from: event.from,
    name: event.name,
    content:
      content.type === 'text'
        ? { type: 'text', text: content.text }
        : content.type === 'reply'
          ? { type: 'choice', id: content.replyId, title: content.title }
          : { type: 'unsupported', originalType: content.originalType },
  };
}

function toDeskInbound(content: IncomingContent): DeskInbound {
  if (content.type === 'text') return { type: 'text', text: content.text };
  if (content.type === 'choice') return { type: 'choice', title: content.title ?? content.id };
  return { type: 'unsupported', originalType: content.originalType };
}

const DIGITS_ONLY = /^\d[\d\s.-]*$/;

function isSensitiveTurn(inbound: DeskInbound, before: OrderState | null): boolean {
  if (before !== null) return CPF_STEPS.includes(before.step);
  return inbound.type === 'text' && DIGITS_ONLY.test(inbound.text.trim());
}

const RETRY_DELAY_MS = 1_000;
const TRANSIENT_KINDS = new Set<WhatsappErrorKind>([
  'unavailable',
  'rate_limited',
  'unknown_outcome',
]);

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

function isTransient(error: unknown): boolean {
  return error instanceof WhatsappError && TRANSIENT_KINDS.has(error.kind);
}

function canRetryLater(error: unknown): boolean {
  if (isTransient(error)) return true;
  return (
    error instanceof WhatsappError && error.kind === 'rejected' && error.code === WINDOW_CLOSED_CODE
  );
}

function failureReason(error: unknown): WhatsappErrorKind | 'unexpected' {
  return error instanceof WhatsappError ? error.kind : 'unexpected';
}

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

type Delivery = { cycleId?: string; saleId?: number };
type SendFailure = { error: unknown; attempts: number };

function errorInfo(error: unknown) {
  if (error instanceof WhatsappError) {
    return { kind: error.kind, status: error.status, code: error.code };
  }
  if (error instanceof RevgasError) return { kind: error.kind, status: error.status };
  return { kind: 'unexpected', name: error instanceof Error ? error.name : typeof error };
}

@Injectable()
export class ConversationService {
  private readonly answered = new WeakSet<object>();

  constructor(
    private readonly conversations: ConversationRepository,
    private readonly messaging: MessagingGateway,
    private readonly flowTools: FlowToolsService,
    private readonly handoff: HandoffService,
    private readonly deskMirror: DeskMirrorService,
    private readonly logger: PinoLogger,
    private readonly events: BotEventsRepository,
  ) {
    this.logger.setContext(ConversationService.name);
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

    try {
      await this.messaging.markAsRead(event.id);
    } catch (error) {
      this.logger.warn({ ...log, error: errorInfo(error) }, 'Falha ao marcar mensagem como lida');
    }

    const incoming = toIncoming(event);
    let started = false;
    let outcome: LockOutcome<void>;
    try {
      outcome = await this.conversations.withPhoneLock(event.from, async () => {
        started = true;
        const inbound = toDeskInbound(incoming.content);
        const context = await this.loadContext(event.from, log);
        if (context === null) {
          await this.sendAll(event.from, [text(msg.unavailable)], log);
          return;
        }
        const urgent = inbound.type === 'text' && detectEmergency(inbound.text);
        const deferNotice = urgent && context.route !== 'agent';
        const saleNotice = deferNotice
          ? []
          : await this.settleSaleNotice(event.from, context.route, log);
        if (context.route === 'agent') {
          const emergency = urgent;
          const claimed = emergency && (await this.conversations.claimEmergencyNotice(event.from));
          const instructed =
            claimed && (await this.sendAll(event.from, [text(msg.emergency)], log));
          if (claimed && !instructed) await this.conversations.releaseEmergencyNotice(event.from);
          await this.forward(event.from, inbound, log);
          if (instructed) await this.mirrorBotReplies(event.from, [text(msg.emergency)], log);
          if (emergency) {
            this.track({ name: 'emergency', reason: 'agent_route' });
            await this.flagEmergency(event.from, log);
          }
          return;
        }
        let turn = incoming;
        let before = context.before;
        const confirmation: Reply[] = [];
        if (context.route === 'queued') {
          if (!(await this.leftQueue(incoming, log))) {
            await this.waitInQueue(incoming, inbound, saleNotice, log);
            return;
          }
          try {
            before = await this.conversations.loadOrder(event.from);
          } catch (error) {
            this.logger.error(
              { ...log, error: errorInfo(error) },
              'Falha ao ler o estado da conversa',
            );
            await this.sendAll(event.from, [text(msg.leftQueue), text(msg.unavailable)], log);
            return;
          }
          turn = { ...incoming, content: { type: 'choice', id: ORDER_START_CHOICE } };
          confirmation.push(text(msg.leftQueue));
        }
        if (before === null && (await this.isAckAfterSale(turn, log))) {
          const replies = [text(msg.saleAck)];
          await this.sendAll(event.from, replies, log);
          this.track({ name: 'turn', durationMs: Date.now() - startedAt });
          await this.mirror(
            incoming,
            inbound,
            [...saleNotice, ...replies],
            before,
            { state: null, replies },
            log,
          );
          return;
        }
        if (before === null && (await this.isExpiredChoice(turn, log))) {
          confirmation.push(text(msg.orderExpired));
        }
        const advanced = await this.advance(turn, before, log);
        const { result, cycleId } = advanced;
        const replies = [...confirmation, ...advanced.replies];
        await this.sendAll(event.from, replies, log, { cycleId, saleId: result.saleId });
        const lateNotice = deferNotice ? await this.settleSaleNotice(event.from, 'bot', log) : [];
        this.track({
          name: 'turn',
          cycleId,
          prevStep: before?.step,
          step: result.state?.step,
          durationMs: Date.now() - startedAt,
        });
        await this.mirror(
          incoming,
          inbound,
          [...saleNotice, ...replies, ...lateNotice],
          before,
          result,
          log,
        );
      });
    } catch (error) {
      if (started) {
        if (!this.answered.has(log)) {
          await this.sendAll(event.from, [text(msg.unavailable)], log).catch(() => undefined);
        }
        throw error;
      }
      this.logger.error({ ...log, error: errorInfo(error) }, 'Falha ao obter o lock do telefone');
      await this.conversations.releaseMessage(event.id);
      await this.sendAll(event.from, [text(msg.unavailable)], log);
      return;
    }
    if (!outcome.ran) {
      this.logger.warn(log, 'Lock do telefone não liberou a tempo; mensagem não processada');
      await this.conversations.releaseMessage(event.id);
      await this.sendAll(event.from, [text(msg.busy)], log);
    }
  }

  private async loadContext(
    phone: string,
    log: object,
  ): Promise<{ route: 'bot' | 'queued' | 'agent'; before: OrderState | null } | null> {
    try {
      const route = await this.handoff.routeFor(phone);
      const before = route === 'bot' ? await this.conversations.loadOrder(phone) : null;
      return { route, before };
    } catch (error) {
      this.logger.error({ ...log, error: errorInfo(error) }, 'Falha ao ler o estado da conversa');
      return null;
    }
  }

  private async isAckAfterSale(incoming: IncomingMessage, log: object): Promise<boolean> {
    if (!isAcknowledgement(incoming.content)) return false;
    try {
      const recent = await this.conversations.hasRecentSale(incoming.from);
      if (recent) this.logger.info(log, 'Aceno logo depois da venda; pedido não aberto');
      return recent;
    } catch (error) {
      this.logger.warn({ ...log, error: errorInfo(error) }, 'Falha ao ler a venda recente');
      return false;
    }
  }

  private async isExpiredChoice(incoming: IncomingMessage, log: object): Promise<boolean> {
    const { content } = incoming;
    if (content.type !== 'choice' || !isStepChoice(content.id)) return false;
    try {
      return !(await this.conversations.hasRecentSale(incoming.from));
    } catch (error) {
      this.logger.warn({ ...log, error: errorInfo(error) }, 'Falha ao ler a venda recente');
      return false;
    }
  }

  private async markRecentSale(phone: string, log: object): Promise<void> {
    try {
      await this.conversations.markRecentSale(phone);
    } catch (error) {
      this.logger.warn({ ...log, error: errorInfo(error) }, 'Falha ao marcar a venda recente');
    }
  }

  private async leftQueue(incoming: IncomingMessage, log: object): Promise<boolean> {
    const { content } = incoming;
    const asked =
      content.type === 'choice'
        ? content.id === QUEUE_LEAVE_CHOICE
        : content.type === 'text' && asksToLeaveQueue(content.text);
    if (!asked) return false;
    try {
      const outcome = await this.handoff.leaveQueue(incoming.from);
      if (outcome === 'left') this.logger.info(log, 'Cliente saiu da fila de atendimento');
      return outcome === 'left';
    } catch (error) {
      this.logger.warn({ ...log, error: errorInfo(error) }, 'Falha ao tirar o cliente da fila');
      return false;
    }
  }

  private async waitInQueue(
    incoming: IncomingMessage,
    inbound: DeskInbound,
    saleNotice: Reply[],
    log: object,
  ): Promise<void> {
    const phone = incoming.from;
    const raw = inbound.type === 'text' ? inbound.text : null;
    const emergency = raw !== null && detectEmergency(raw);
    const askedAgent =
      emergency ||
      (raw !== null && asksForAgent(raw)) ||
      (incoming.content.type === 'choice' && incoming.content.id === HANDOFF_CHOICE);
    const waiting = askedAgent ? msg.handoffAlreadyQueued : await this.queueNotice(phone, log);
    const leavable = !emergency && (await this.canLeaveQueue(phone, log));
    const notice = leavable ? queueNotice(waiting) : text(waiting);
    const replies = [...(emergency ? [text(msg.emergency)] : []), notice];
    await this.sendAll(phone, replies, log);
    if (emergency) await this.flagEmergency(phone, log);
    const lateNotice = emergency ? await this.settleSaleNotice(phone, 'queued', log) : [];
    try {
      await this.deskMirror.recordTurn({
        phone,
        name: incoming.name,
        inbound,
        sensitive: isSensitiveTurn(inbound, null),
        botMessages: [...saleNotice, ...replies, ...lateNotice].map(replyText),
        newCycle: false,
        ended: false,
      });
    } catch (error) {
      this.logger.warn({ ...log, error: errorInfo(error) }, 'Falha ao espelhar a conversa');
    }
  }

  private async canLeaveQueue(phone: string, log: object): Promise<boolean> {
    try {
      return await this.handoff.canLeaveQueue(phone);
    } catch (error) {
      this.logger.warn({ ...log, error: errorInfo(error) }, 'Falha ao consultar a saída da fila');
      return false;
    }
  }

  private async queueNotice(phone: string, log: object): Promise<string> {
    try {
      const count = await this.handoff.registerQueueReply(phone);
      return count > 1 ? msg.handoffQueuedAgain : msg.handoffQueued;
    } catch (error) {
      this.logger.warn({ ...log, error: errorInfo(error) }, 'Falha ao contar respostas da fila');
      return msg.handoffQueued;
    }
  }

  private async forward(phone: string, inbound: DeskInbound, log: object): Promise<void> {
    try {
      const result = await this.deskMirror.forwardToAgent(phone, inbound);
      if (result === 'delivered') this.logger.info(log, 'Mensagem repassada ao atendente');
      else this.logger.warn(log, FORWARD_NOT_DELIVERED[result]);
      if (result === 'failed') this.track({ name: 'desk_forward_failed', reason: 'message' });
    } catch (error) {
      this.logger.warn({ ...log, error: errorInfo(error) }, 'Falha ao repassar ao atendente');
    }
  }

  private async mirrorBotReplies(phone: string, replies: Reply[], log: object): Promise<void> {
    try {
      await this.deskMirror.mirrorOutgoing(phone, replies.map(replyText));
    } catch (error) {
      this.logger.warn({ ...log, error: errorInfo(error) }, 'Falha ao espelhar a resposta do bot');
    }
  }

  private async flagEmergency(phone: string, log: object): Promise<void> {
    try {
      const result = await this.handoff.flagEmergency(phone);
      if (result === 'delivered') this.logger.info(log, 'Emergência avisada ao atendente');
      else this.logger.warn(log, EMERGENCY_NOT_NOTIFIED[result]);
      if (result === 'failed') this.track({ name: 'desk_forward_failed', reason: 'emergency' });
    } catch (error) {
      this.logger.warn({ ...log, error: errorInfo(error) }, 'Falha ao avisar a emergência');
    }
  }

  private async mirror(
    incoming: IncomingMessage,
    inbound: DeskInbound,
    replies: Reply[],
    before: OrderState | null,
    result: StepResult,
    log: object,
  ): Promise<void> {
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

  private async sendAll(
    to: string,
    replies: Reply[],
    log: object,
    delivery: Delivery = {},
  ): Promise<boolean> {
    for (const [index, reply] of replies.entries()) {
      const failure = await this.sendWithRetry(to, reply, log);
      if (failure === null) continue;
      this.logger.error(
        { ...log, reply: reply.type, attempts: failure.attempts, error: errorInfo(failure.error) },
        'Falha ao responder no WhatsApp',
      );
      this.track({
        name: 'reply_failed',
        cycleId: delivery.cycleId,
        reason: failureReason(failure.error),
        amount: failure.attempts,
      });
      if (delivery.saleId !== undefined && canRetryLater(failure.error)) {
        await this.keepSaleNotice(
          to,
          { saleId: delivery.saleId, replies: replies.slice(index) },
          log,
        );
      }
      return false;
    }
    return true;
  }

  private async sendWithRetry(to: string, reply: Reply, log: object): Promise<SendFailure | null> {
    try {
      await this.messaging.send(to, reply);
      this.answered.add(log);
      return null;
    } catch (error) {
      if (!isTransient(error)) return { error, attempts: 1 };
      this.logger.warn(
        { ...log, reply: reply.type, error: errorInfo(error) },
        'Falha transitória ao responder no WhatsApp; tentando de novo',
      );
    }
    await sleep(RETRY_DELAY_MS);
    try {
      await this.messaging.send(to, reply);
      this.answered.add(log);
      return null;
    } catch (error) {
      return { error, attempts: 2 };
    }
  }

  private async keepSaleNotice(phone: string, notice: SaleNotice, log: object): Promise<void> {
    try {
      await this.conversations.saveSaleNotice(phone, notice);
      this.logger.info(
        { ...log, saleId: notice.saleId },
        'Aviso da venda guardado para a próxima mensagem',
      );
    } catch (error) {
      this.logger.error(
        { ...log, saleId: notice.saleId, error: errorInfo(error) },
        'Falha ao guardar o aviso da venda',
      );
    }
  }

  private async settleSaleNotice(
    phone: string,
    route: 'bot' | 'queued' | 'agent',
    log: object,
  ): Promise<Reply[]> {
    let notice: SaleNotice | null;
    try {
      notice = await this.conversations.loadSaleNotice(phone);
    } catch (error) {
      this.logger.warn(
        { ...log, error: errorInfo(error) },
        'Falha ao ler o aviso de venda pendente',
      );
      return [];
    }
    if (notice === null) return [];
    if (route === 'agent') {
      if (!(await this.handoff.notePendingSale(phone, notice.saleId))) return [];
    } else if (!(await this.sendAll(phone, notice.replies, log))) {
      return [];
    }
    try {
      await this.conversations.clearSaleNotice(phone);
      this.logger.info(
        { ...log, saleId: notice.saleId, route },
        'Aviso de venda pendente resolvido',
      );
    } catch (error) {
      this.logger.warn(
        { ...log, saleId: notice.saleId, error: errorInfo(error) },
        'Falha ao apagar o aviso de venda pendente',
      );
    }
    return route === 'agent' ? [] : notice.replies;
  }

  private async advance(
    incoming: IncomingMessage,
    before: OrderState | null,
    log: object,
  ): Promise<{ replies: Reply[]; result: StepResult; cycleId: string }> {
    const phone = incoming.from;
    const cycleId = before?.cycleId ?? randomUUID();
    const tools = this.flowTools.forPhone(
      phone,
      state => this.conversations.saveOrder(phone, { ...state, cycleId }),
      cycleId,
    );
    const result = await runFlow(
      before,
      { phone, content: incoming.content },
      tools,
      (error: ToolError) => {
        this.logger.warn(
          {
            ...log,
            cause: error.cause instanceof Error ? error.cause.name : typeof error.cause,
          },
          'Falha em ferramenta do fluxo',
        );
      },
    );

    if (result.saleId !== undefined) {
      this.logger.info(
        {
          component: 'conversation',
          phone: maskPhone(phone),
          messageId: incoming.id,
          saleId: result.saleId,
        },
        'Venda criada',
      );
      await this.markRecentSale(phone, log);
    }

    if (result.state) result.state = { ...result.state, cycleId };
    const now = new Date();
    const saved = await this.persist(phone, result.state, now, log);
    await this.updateReminder(phone, result.state, now, log);

    this.logger.info(
      {
        ...log,
        input: incoming.content.type,
        stepBefore: before?.step ?? null,
        stepAfter: result.state?.step ?? null,
        replies: result.replies.length,
      },
      'Fluxo de pedido avançou',
    );
    if (!saved && result.saleId === undefined) {
      return { replies: [text(msg.unavailable)], result, cycleId };
    }
    return { replies: result.replies, result, cycleId };
  }

  private async persist(
    phone: string,
    state: OrderState | null,
    now: Date,
    log: object,
  ): Promise<boolean> {
    try {
      if (state === null) {
        await this.conversations.clearOrder(phone);
      } else {
        await this.conversations.saveOrder(phone, { ...state, lastInboundAt: now.toISOString() });
      }
      return true;
    } catch (error) {
      this.logger.error(
        { ...log, error: errorInfo(error) },
        'Falha ao gravar o pedido depois do fluxo',
      );
      return false;
    }
  }

  private async updateReminder(
    phone: string,
    state: OrderState | null,
    now: Date,
    log: object,
  ): Promise<void> {
    try {
      if (state === null) {
        await this.conversations.cancelReminder(phone);
      } else {
        const delay = state.questionModeSince ? QUESTION_NUDGE_AFTER_MS : REMINDER_AFTER_MS;
        await this.conversations.scheduleReminder(phone, new Date(now.getTime() + delay));
      }
    } catch (error) {
      this.logger.error({ ...log, error: errorInfo(error) }, 'Falha ao atualizar o lembrete');
    }
  }

  private track(event: MetricEvent): void {
    this.events.record(event);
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
