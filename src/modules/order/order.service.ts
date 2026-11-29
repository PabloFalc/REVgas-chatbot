import { Injectable } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { env } from 'src/config/env';
import {
  RevgasError,
  type RevgasErrorKind,
  RevgasUnknownOutcomeError,
} from 'src/core/erros/revgas/revgas.errors';
import { resolveRevgasConfig } from 'src/integrations/revgas/shared/revgas.config';
import { toCents } from 'src/utils/money';
import type { MetricEvent } from '../metrics/contracts/metrics.types';
import {
  type CustomerSegment,
  type OrderStatus,
  type SaleAttemptOutcome,
  type SaleAttemptStatus,
  SaleAttemptStoreError,
  type SaleOrder,
  SaleRejectedError,
} from './contracts/order.types';
import { OrderRepository } from './order.repository';
import { SaleAttemptsRepository } from './sale-attempts.repository';

type Track = (event: MetricEvent) => void;

const REVGAS_SALE_OUTCOME = {
  unauthorized: { status: 'failed', errorKind: 'unauthorized' },
  blocked: { status: 'failed', errorKind: 'blocked' },
  forbidden: { status: 'failed', errorKind: 'forbidden' },
  not_found: { status: 'failed', errorKind: 'not_found' },
  response: { status: 'uncertain', errorKind: 'invalid_response' },
  duplicate: { status: 'uncertain', errorKind: 'duplicate' },
  unavailable: { status: 'uncertain', errorKind: 'unavailable' },
  validation: { status: 'uncertain', errorKind: 'unexpected' },
  unknown_outcome: { status: 'uncertain', errorKind: 'unexpected' },
} satisfies Record<RevgasErrorKind, SaleAttemptOutcome>;

function saleOutcomeOf(error: unknown): SaleAttemptOutcome {
  if (error instanceof SaleRejectedError) return { status: 'rejected', errorKind: 'validation' };
  if (error instanceof RevgasUnknownOutcomeError) {
    return { status: 'uncertain', errorKind: error.reason };
  }
  if (error instanceof RevgasError) return { ...REVGAS_SALE_OUTCOME[error.kind] };
  return { status: 'uncertain', errorKind: 'unexpected' };
}

function unknownReason(
  errorKind: SaleAttemptOutcome['errorKind'],
): 'timeout' | 'server_error' | 'invalid_response' | 'other' {
  return errorKind === 'timeout' || errorKind === 'server_error' || errorKind === 'invalid_response'
    ? errorKind
    : 'other';
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}

@Injectable()
export class OrderService {
  private readonly isSimulated = resolveRevgasConfig(env).mode !== 'live';

  constructor(
    private readonly orders: OrderRepository,
    private readonly attempts: SaleAttemptsRepository,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(OrderService.name);
  }

  latestOrderStatus(customerId: number, now: Date): Promise<OrderStatus | null> {
    return this.orders.latestOrderStatus(customerId, now);
  }

  async createSale(
    order: SaleOrder,
    { cycleId, segment }: { cycleId: string | undefined; segment: CustomerSegment },
    track: Track,
  ): Promise<number> {
    if (!cycleId) {
      throw new SaleAttemptStoreError('Tentativa de venda sem ciclo');
    }
    try {
      await this.attempts.begin({
        cycleId,
        customerId: order.customerId,
        totalCents: toCents(order.total),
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
  }

  async findRecentSale(order: SaleOrder, since: Date, track: Track): Promise<number | null> {
    const sale = await this.orders.findRecentSale(order, since);
    if (sale !== null) track({ name: 'sale', outcome: 'created', reason: 'recovered' });
    return sale;
  }

  async attemptStatus(cycleId: string | undefined): Promise<SaleAttemptStatus | null> {
    return cycleId ? this.attempts.statusOf(cycleId) : null;
  }

  async markAttemptStale(cycleId: string | undefined, track: Track): Promise<void> {
    if (!cycleId || !(await this.markStale(cycleId))) return;
    track({
      name: 'sale_outcome_unknown',
      reason: unknownReason('stale'),
      isSimulated: this.isSimulated,
    });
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
}
