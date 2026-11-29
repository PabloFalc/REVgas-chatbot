import { Injectable } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { env } from 'src/config/env';
import { RevgasError, RevgasUnknownOutcomeError } from 'src/core/erros/revgas/revgas.errors';
import { resolveRevgasConfig } from 'src/integrations/revgas/shared/revgas.config';
import { maskPhone } from 'src/utils/mask';
import { AddressService } from '../address/address.service';
import { AiUsageRepository } from '../assistant/ai-usage.repository';
import { AssistantService } from '../assistant/assistant.service';
import { CatalogRepository } from '../catalog/catalog.repository';
import { CpfTakenError, CustomerRejectedError } from '../customer/contracts/customer.types';
import { CustomerRepository } from '../customer/customer.repository';
import { HandoffService } from '../handoff/handoff.service';
import { KnowledgeService } from '../knowledge/knowledge.service';
import { BotEventsRepository } from '../metrics/bot-events.repository';
import type { MetricEvent } from '../metrics/contracts/metrics.types';
import {
  type SaleAttemptOutcome,
  SaleAttemptStoreError,
  SaleRejectedError,
} from '../order/contracts/order.types';
import { OrderRepository } from '../order/order.repository';
import { SaleAttemptsRepository } from '../order/sale-attempts.repository';
import { ConversationRepository } from './conversation.repository';
import type { FlowTools, OrderState } from './flow/flow.types';
import { MAX_CPF_ATTEMPTS } from './flow/flow.types';
import { STUCK_AFTER } from './flow/free-text';
import { OFFENSE_AFTER } from './flow/intent';

const INTERPRET_COST = 1;
const QUESTION_COST = 2;
const ADDRESS_COST = 1;
const NAME_COST = 1;

function saleOutcomeOf(error: unknown): SaleAttemptOutcome {
  if (error instanceof SaleRejectedError) return { status: 'rejected', errorKind: 'validation' };
  if (error instanceof RevgasUnknownOutcomeError) {
    return { status: 'uncertain', errorKind: error.reason };
  }
  if (error instanceof RevgasError) {
    switch (error.kind) {
      case 'unauthorized':
      case 'blocked':
      case 'forbidden':
      case 'not_found':
        return { status: 'failed', errorKind: error.kind };
      case 'response':
        return { status: 'uncertain', errorKind: 'invalid_response' };
      case 'duplicate':
      case 'unavailable':
        return { status: 'uncertain', errorKind: error.kind };
    }
  }
  return { status: 'uncertain', errorKind: 'unexpected' };
}

function unknownReason(
  errorKind: SaleAttemptOutcome['errorKind'],
): 'timeout' | 'server_error' | 'invalid_response' | 'other' {
  return errorKind === 'timeout' || errorKind === 'server_error' || errorKind === 'invalid_response'
    ? errorKind
    : 'other';
}

function resolvedOutcome(event: MetricEvent): 'registered' | 'cancelled' | null {
  if (event.name === 'order_cancelled') return 'cancelled';
  if (event.name === 'sale' && event.outcome === 'created') return 'registered';
  return null;
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}

@Injectable()
export class FlowToolsService {
  private readonly isSimulated = resolveRevgasConfig(env).mode !== 'live';

  constructor(
    private readonly customers: CustomerRepository,
    private readonly catalog: CatalogRepository,
    private readonly orders: OrderRepository,
    private readonly addresses: AddressService,
    private readonly assistant: AssistantService,
    private readonly conversations: ConversationRepository,
    private readonly handoff: HandoffService,
    private readonly knowledge: KnowledgeService,
    private readonly aiUsage: AiUsageRepository,
    private readonly logger: PinoLogger,
    private readonly events: BotEventsRepository,
    private readonly attempts: SaleAttemptsRepository,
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
      basePrices: customer => this.catalog.basePrices(customer),
      listProducts: customer => this.catalog.listProducts(customer),
      listPaymentOptions: () => this.catalog.listPaymentOptions(),
      quote: (customer, productId, paymentType, quantity) =>
        this.catalog.quote(customer, productId, paymentType, quantity),
      latestOrderStatus: async (customerId, now) => {
        const status = await this.orders.latestOrderStatus(customerId, now);
        track({ name: 'order_status', outcome: status ? 'found' : 'none' });
        return status;
      },
      createSale: async (order, { segment }) => {
        if (!cycleId) {
          throw new SaleAttemptStoreError('Tentativa de venda sem ciclo');
        }
        try {
          await this.attempts.begin({
            cycleId,
            customerId: order.customerId,
            totalCents: Math.round(order.total * 100),
            productCode: String(order.productId),
            paymentMethodCode: order.paymentType,
            customerSegment: segment,
            isSimulated: this.isSimulated,
          });
        } catch (error) {
          if (error instanceof SaleAttemptStoreError) {
            this.logger.error(
              {
                component: 'sale_attempt',
                event: 'sale_attempt_store_failed',
                cycleId,
                error: errorName(error.cause ?? error),
              },
              'Falha ao gravar a tentativa de venda',
            );
          }
          throw error;
        }
        let sale: number;
        try {
          sale = await this.orders.createSale(order);
        } catch (error) {
          track({
            name: 'sale',
            outcome: error instanceof SaleRejectedError ? 'rejected' : 'failed',
            reason: error instanceof RevgasError ? error.kind : 'unexpected',
          });
          const outcome = saleOutcomeOf(error);
          if (outcome.status === 'uncertain') {
            track({
              name: 'sale_outcome_unknown',
              reason: unknownReason(outcome.errorKind),
              isSimulated: this.isSimulated,
            });
          }
          await this.finishAttempt(cycleId, outcome);
          throw error;
        }
        track({ name: 'sale', outcome: 'created', reason: 'direct' });
        await this.finishAttempt(cycleId, { status: 'registered', erpSaleId: sale });
        return sale;
      },
      saleAttemptStatus: async () => (cycleId ? this.attempts.statusOf(cycleId) : null),
      markAttemptStale: async () => {
        if (!cycleId || !(await this.markStale(cycleId))) return;
        track({
          name: 'sale_outcome_unknown',
          reason: unknownReason('stale'),
          isSimulated: this.isSimulated,
        });
      },
      findRecentSale: async (order, since) => {
        const sale = await this.orders.findRecentSale(order, since);
        if (sale !== null) track({ name: 'sale', outcome: 'created', reason: 'recovered' });
        return sale;
      },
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

  private trackCustomerFailure(error: unknown, track: (event: MetricEvent) => void): void {
    if (error instanceof CpfTakenError) {
      track({ name: 'customer_registration', outcome: 'duplicate' });
      return;
    }
    if (error instanceof CustomerRejectedError) {
      track({ name: 'customer_registration', outcome: 'rejected' });
      return;
    }
    const reason = error instanceof RevgasError ? error.kind : 'unexpected';
    track({ name: 'customer_registration', outcome: 'failed', reason });
    this.logger.warn(
      { component: 'customer', event: 'customer_registration_failed', reason },
      'Falha ao cadastrar o cliente na RevGás',
    );
  }

  private track(event: MetricEvent): void {
    this.events.record(event);
  }

  private async finishAttempt(cycleId: string, outcome: SaleAttemptOutcome): Promise<void> {
    try {
      await this.attempts.finish(cycleId, outcome);
    } catch (error) {
      this.logger.error(
        {
          component: 'sale_attempt',
          event: 'sale_attempt_finish_failed',
          cycleId,
          status: outcome.status,
          saleId: outcome.erpSaleId,
          error: errorName(error),
        },
        'Falha ao gravar o resultado da tentativa de venda',
      );
    }
  }

  private async markStale(cycleId: string): Promise<boolean> {
    try {
      const marked = await this.attempts.markStale(cycleId);
      if (marked) {
        this.logger.warn(
          { component: 'sale_attempt', event: 'sale_attempt_stale', cycleId, erpSaleId: null },
          'Tentativa pendente antiga marcada como incerta',
        );
      }
      return marked;
    } catch (error) {
      this.logger.error(
        {
          component: 'sale_attempt',
          event: 'sale_attempt_stale_failed',
          cycleId,
          error: errorName(error),
        },
        'Falha ao marcar a tentativa pendente como incerta',
      );
      return false;
    }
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
