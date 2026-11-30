import { Injectable } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { env } from 'src/config/env';
import { errorName } from 'src/utils/error-name';
import { maskPhone } from 'src/utils/personal-data/mask';
import { AddressService } from '../../address/address.service';
import { AiUsageRepository } from '../../assistant/ai-usage.repository';
import { AssistantGateway } from '../../assistant/assistant.gateway';
import { CatalogRepository } from '../../catalog/catalog.repository';
import type { BasePrice, PriceCustomer } from '../../catalog/contracts/catalog.types';
import { CustomerRepository } from '../../customer/customer.repository';
import { HandoffService } from '../../handoff/handoff.service';
import { KnowledgeService } from '../../knowledge/knowledge.service';
import { BotEventsRepository } from '../../metrics/bot-events.repository';
import type { MetricEvent } from '../../metrics/contracts/metrics.types';
import { OrderService } from '../../order/order.service';
import type { FlowTools, OrderState } from '../flow/flow.types';
import { ConversationRepository } from '../state/conversation.repository';
import { customerTools } from './flow-tools-customer';
import { identityTools } from './flow-tools-identity';
import { resolvedOutcome, type Track } from './flow-tools-metrics';

const INTERPRET_COST = 1;
const QUESTION_COST = 2;
const ADDRESS_COST = 1;
const NAME_COST = 1;

type LookupTools = Pick<
  FlowTools,
  | 'addressFromCep'
  | 'knowledgeTopics'
  | 'basePrices'
  | 'listProducts'
  | 'listPaymentOptions'
  | 'quote'
>;
type AiTools = Pick<FlowTools, 'addressFromText' | 'interpret' | 'readName' | 'answerQuestion'>;
type OrderTools = Pick<
  FlowTools,
  'latestOrderStatus' | 'createSale' | 'saleAttemptStatus' | 'markAttemptStale' | 'findRecentSale'
>;
type HandoffTools = Pick<FlowTools, 'requestHandoff' | 'serviceHours'>;

@Injectable()
export class FlowToolsService {
  constructor(
    private readonly customers: CustomerRepository,
    private readonly catalog: CatalogRepository,
    private readonly orders: OrderService,
    private readonly addresses: AddressService,
    private readonly assistant: AssistantGateway,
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
      ...customerTools(this.customers, this.logger, track),
      ...identityTools(this.conversations, phone, track),
      ...this.lookupTools(),
      ...this.aiTools(phone, cycleId, track),
      ...this.orderTools(cycleId, track),
      ...this.handoffTools(cycleId, track),
      checkpoint: save,
      storePhone: env.STORE_PHONE,
      demo: this.orders.simulated,
      mvpNotice: env.MVP_NOTICE,
      now: () => new Date(),
    };
  }

  private lookupTools(): LookupTools {
    return {
      addressFromCep: cep => this.addresses.fromCep(cep),
      knowledgeTopics: () => this.knowledge.topics(),
      basePrices: customer => this.basePrices(customer),
      listProducts: customer => this.catalog.listProducts(customer),
      listPaymentOptions: () => this.catalog.listPaymentOptions(),
      quote: (customer, productId, paymentType, quantity, options) =>
        this.catalog.quote(customer, productId, paymentType, quantity, options),
    };
  }

  private aiTools(phone: string, cycleId: string | undefined, track: Track): AiTools {
    return {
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
    };
  }

  private orderTools(cycleId: string | undefined, track: Track): OrderTools {
    return {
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
    };
  }

  private handoffTools(cycleId: string | undefined, track: Track): HandoffTools {
    return {
      requestHandoff: async request => {
        const outcome = await this.handoff.requestHandoff({ ...request, cycleId });
        track({ name: 'handoff', reason: request.reason, outcome: outcome.status });
        return outcome;
      },
      serviceHours: async () => this.handoff.serviceHours(),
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
