import { Injectable } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { env } from 'src/config/env';
import { resolveRevgasConfig } from 'src/integrations/revgas/shared/revgas.config';
import { errorName } from 'src/utils/error-name';
import { maskPhone } from 'src/utils/mask';
import { AddressService } from '../address/address.service';
import { AiUsageRepository } from '../assistant/ai-usage.repository';
import { AssistantService } from '../assistant/assistant.service';
import { CatalogRepository } from '../catalog/catalog.repository';
import type { BasePrice, PriceCustomer } from '../catalog/contracts/catalog.types';
import { CpfTakenError, CustomerRejectedError } from '../customer/contracts/customer.types';
import { CustomerRepository } from '../customer/customer.repository';
import { registrationFailureReason } from '../customer/registration-failure';
import { HandoffService } from '../handoff/handoff.service';
import { KnowledgeService } from '../knowledge/knowledge.service';
import { BotEventsRepository } from '../metrics/bot-events.repository';
import type { MetricEvent } from '../metrics/contracts/metrics.types';
import { OrderService } from '../order/order.service';
import { ConversationRepository } from './conversation.repository';
import type { FlowTools, OrderState } from './flow/flow.types';
import { MAX_CPF_ATTEMPTS } from './flow/flow.types';
import { STUCK_AFTER } from './flow/free-text';
import { OFFENSE_AFTER } from './flow/intent';

const INTERPRET_COST = 1;
const QUESTION_COST = 2;
const ADDRESS_COST = 1;
const NAME_COST = 1;

function resolvedOutcome(event: MetricEvent): 'registered' | 'cancelled' | null {
  if (event.name === 'order_cancelled') return 'cancelled';
  if (event.name === 'sale' && event.outcome === 'created') return 'registered';
  return null;
}

@Injectable()
export class FlowToolsService {
  private readonly isSimulated = resolveRevgasConfig(env).mode !== 'live';

  constructor(
    private readonly customers: CustomerRepository,
    private readonly catalog: CatalogRepository,
    private readonly orders: OrderService,
    private readonly addresses: AddressService,
    private readonly assistant: AssistantService,
    private readonly conversations: ConversationRepository,
    private readonly handoff: HandoffService,
    private readonly knowledge: KnowledgeService,
    private readonly aiUsage: AiUsageRepository,
    private readonly logger: PinoLogger,
    private readonly events: BotEventsRepository,
  ) {
    this.logger.setContext(FlowToolsService.name);
  }

  forPhone(phone: string, save: (state: OrderState) => Promise<void>, cycleId?: string): FlowTools {
    const track = (event: MetricEvent) => {
      this.track({ ...event, cycleId });
      const outcome = resolvedOutcome(event);
      if (outcome) this.track({ name: 'conversation_resolved', cycleId, outcome });
    };
    return {
      phone,
      cycleId,
      track,
      findCustomers: phone => this.customers.findAllByPhone(phone),
      createCustomer: async input => {
        try {
          const created = await this.customers.create(input);
          track({ name: 'customer_registration', outcome: 'created' });
          return created;
        } catch (error) {
          this.trackCustomerFailure(error, track);
          throw error;
        }
      },
      customerHistory: customerId => this.customers.history(customerId),
      verifiedCustomer: phone => this.conversations.verifiedCustomer(phone),
      markVerified: (phone, customerId) => this.conversations.markVerified(phone, customerId),
      registerCpfMismatch: async phone => {
        const amount = await this.conversations.registerCpfMismatch(phone);
        track({ name: 'cpf', outcome: 'mismatch', amount });
        if (amount >= MAX_CPF_ATTEMPTS) track({ name: 'cpf', outcome: 'blocked', amount });
        return amount;
      },
      isBlocked: async phone => {
        const blocked = await this.conversations.isBlocked(phone);
        if (blocked) track({ name: 'cpf', outcome: 'blocked_hit', amount: MAX_CPF_ATTEMPTS });
        return blocked;
      },
      registerMisunderstood: async () => {
        const count = await this.conversations.registerMisunderstood(phone);
        if (count >= STUCK_AFTER) track({ name: 'handoff_offered', reason: 'stuck' });
        return count;
      },
      resetMisunderstood: () => this.conversations.resetMisunderstood(phone),
      registerOffense: async () => {
        const count = await this.conversations.registerOffense(phone);
        if (count >= OFFENSE_AFTER) track({ name: 'handoff_offered', reason: 'offense' });
        return count;
      },
      addressFromCep: cep => this.addresses.fromCep(cep),
      addressFromText: async text => {
        if (!(await this.withinLimit(phone, ADDRESS_COST, 'address', cycleId))) return null;
        return this.addresses.fromText(text);
      },
      interpret: async (text, context) => {
        if (!(await this.withinLimit(phone, INTERPRET_COST, 'interpret', cycleId))) return null;
        return this.assistant.interpret(text, context);
      },
      readName: async text => {
        if (!(await this.withinLimit(phone, NAME_COST, 'read_name', cycleId))) return null;
        return this.assistant.readName(text);
      },
      answerQuestion: async text => {
        const startedAt = Date.now();
        const answer = (await this.withinLimit(phone, QUESTION_COST, 'question', cycleId))
          ? await this.knowledge.answerQuestion(text)
          : { kind: 'unknown' as const, reason: 'unavailable' as const };
        track({
          name: 'rag',
          outcome: answer.kind,
          reason: answer.kind === 'unknown' ? answer.reason : undefined,
          durationMs: Date.now() - startedAt,
        });
        return answer;
      },
      knowledgeTopics: () => this.knowledge.topics(),
      basePrices: customer => this.basePrices(customer),
      listProducts: customer => this.catalog.listProducts(customer),
      listPaymentOptions: () => this.catalog.listPaymentOptions(),
      quote: (customer, productId, paymentType, quantity, options) =>
        this.catalog.quote(customer, productId, paymentType, quantity, options),
      latestOrderStatus: async (customerId, now) => {
        const status = await this.orders.latestOrderStatus(customerId, now);
        track({ name: 'order_status', outcome: status ? 'found' : 'none' });
        return status;
      },
      createSale: (order, { segment }) =>
        this.orders.createSale(order, { cycleId, segment }, track),
      saleAttemptStatus: () => this.orders.attemptStatus(cycleId),
      markAttemptStale: () => this.orders.markAttemptStale(cycleId, track),
      findRecentSale: (order, since) => this.orders.findRecentSale(order, since, track),
      checkpoint: save,
      requestHandoff: async request => {
        const outcome = await this.handoff.requestHandoff({ ...request, cycleId });
        track({ name: 'handoff', reason: request.reason, outcome: outcome.status });
        return outcome;
      },
      serviceHours: async () => this.handoff.serviceHours(),
      storePhone: env.STORE_PHONE,
      demo: this.isSimulated,
      mvpNotice: env.MVP_NOTICE,
      now: () => new Date(),
    };
  }

  private async basePrices(customer?: PriceCustomer): Promise<BasePrice[]> {
    try {
      return await this.catalog.basePrices(customer);
    } catch (error) {
      this.logger.warn(
        { component: 'catalog', error: errorName(error) },
        'Falha ao consultar preços',
      );
      throw error;
    }
  }

  private trackCustomerFailure(error: unknown, track: (event: MetricEvent) => void): void {
    if (error instanceof CpfTakenError) {
      track({ name: 'customer_registration', outcome: 'duplicate' });
      return;
    }
    if (error instanceof CustomerRejectedError) {
      track({ name: 'customer_registration', outcome: 'rejected' });
      return;
    }
    const reason = registrationFailureReason(error);
    track({ name: 'customer_registration', outcome: 'failed', reason });
    this.logger.warn(
      { component: 'customer', event: 'customer_registration_failed', reason },
      'Falha ao cadastrar o cliente na RevGás',
    );
  }

  private track(event: MetricEvent): void {
    this.events.record(event);
  }

  private async withinLimit(
    phone: string,
    cost: number,
    reason: 'interpret' | 'read_name' | 'address' | 'question',
    cycleId?: string,
  ): Promise<boolean> {
    const allowed = await this.aiUsage.consume(phone, cost);
    this.track({
      name: 'ai_call',
      cycleId,
      outcome: allowed ? 'allowed' : 'limited',
      reason,
      amount: cost,
    });
    if (allowed) return true;
    this.logger.warn(
      { component: 'assistant', phone: maskPhone(phone) },
      'Limite de IA por telefone atingido',
    );
    return false;
  }
}
