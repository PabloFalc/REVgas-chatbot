import type { PinoLogger } from 'nestjs-pino';
import { sleep } from 'src/utils/time/sleep';
import type { BotEventsRepository } from '../../metrics/bot-events.repository';
import type { Reply } from '../contracts/conversation.types';
import { errorInfo } from '../error-info';
import type { MessagingGateway } from '../messaging.gateway';
import type { ConversationRepository } from '../state/conversation.repository';
import { keepSaleNotice } from './sale-notice';
import { canRetryLater, failureReason, isTransient, RETRY_DELAY_MS } from './send-failure';

export type Delivery = { cycleId?: string; saleId?: number };
type SendFailure = { error: unknown; attempts: number };

export class ReplySender {
  private readonly answered = new WeakSet<object>();

  constructor(
    private readonly messaging: MessagingGateway,
    private readonly conversations: ConversationRepository,
    private readonly events: BotEventsRepository,
    private readonly logger: PinoLogger,
  ) {}

  hasAnswered(log: object): boolean {
    return this.answered.has(log);
  }

  async sendAll(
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
      this.events.record({
        name: 'reply_failed',
        cycleId: delivery.cycleId,
        reason: failureReason(failure.error),
        amount: failure.attempts,
      });
      if (delivery.saleId !== undefined && canRetryLater(failure.error)) {
        const notice = { saleId: delivery.saleId, replies: replies.slice(index) };
        const deps = { conversations: this.conversations, logger: this.logger };
        await keepSaleNotice(deps, to, notice, log);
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
}
