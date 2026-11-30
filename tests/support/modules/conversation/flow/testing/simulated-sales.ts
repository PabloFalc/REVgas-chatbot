import type { FlowTools } from 'src/modules/conversation/flow/flow.types';
import {
  SaleAlreadyRegisteredError,
  type SaleAttemptStatus,
  type SaleOrder,
  SaleUncertainError,
} from 'src/modules/order/contracts/order.types';
import type { FailureMode } from './arbitraries';
import { type Failures, failureError } from './simulated-failures';

export type SaleOutcome = 'registered' | SaleAttemptStatus | 'store' | 'generic' | 'blocked';

export interface SaleCall {
  cycleId: string;
  customerId: number;
  quantity: number;
  outcome: SaleOutcome;
}

interface Attempt {
  status: SaleAttemptStatus;
  customerId: number;
  saleId?: number;
}

type SaleTools = Pick<FlowTools, 'createSale' | 'saleAttemptStatus' | 'markAttemptStale'>;

const SALE_ID_START = 4500;

function failedStatus(failure: FailureMode): SaleAttemptStatus {
  if (failure === 'rejected') return 'rejected';
  return failure === 'failed' ? 'failed' : 'uncertain';
}

function blockedByOther(
  attempts: Map<string, Attempt>,
  cycleId: string,
  customerId: number,
): boolean {
  return [...attempts.entries()].some(
    ([other, attempt]) =>
      other !== cycleId && attempt.customerId === customerId && attempt.status === 'uncertain',
  );
}

function rejectRepeated(existing: Attempt | undefined, call: SaleCall): void {
  if (existing?.status === 'registered' && existing.saleId !== undefined) {
    call.outcome = 'registered';
    throw new SaleAlreadyRegisteredError(existing.saleId);
  }
  if (existing && existing.status !== 'failed') {
    call.outcome = existing.status;
    throw new SaleUncertainError(`Tentativa ${existing.status} neste ciclo`);
  }
}

class SaleLedger {
  private readonly attempts = new Map<string, Attempt>();
  private nextSale = SALE_ID_START;

  constructor(private readonly failures: Failures) {}

  toolsFor(cycleId: string, calls: SaleCall[]): SaleTools {
    return {
      createSale: async (order: SaleOrder) => this.register(cycleId, order, calls),
      saleAttemptStatus: async () => {
        const failure = this.failures.take('saleAttemptStatus');
        if (failure) throw failureError('saleAttemptStatus', failure);
        return this.attempts.get(cycleId)?.status ?? null;
      },
      markAttemptStale: async () => {
        const attempt = this.attempts.get(cycleId);
        if (attempt?.status === 'pending') attempt.status = 'uncertain';
      },
    };
  }

  private register(cycleId: string, order: SaleOrder, calls: SaleCall[]): number {
    const call: SaleCall = {
      cycleId,
      customerId: order.customerId,
      quantity: order.quantity,
      outcome: 'generic',
    };
    calls.push(call);
    const failure = this.failures.take('createSale');
    if (failure === 'store') {
      call.outcome = 'store';
      throw failureError('createSale', failure);
    }
    if (blockedByOther(this.attempts, cycleId, order.customerId)) {
      call.outcome = 'blocked';
      throw new SaleUncertainError('Tentativa incerta recente do mesmo cliente');
    }
    rejectRepeated(this.attempts.get(cycleId), call);
    return this.record(cycleId, order, call, failure);
  }

  private record(
    cycleId: string,
    order: SaleOrder,
    call: SaleCall,
    failure: FailureMode | null,
  ): number {
    const attempt: Attempt = { status: 'pending', customerId: order.customerId };
    this.attempts.set(cycleId, attempt);
    if (failure === null) {
      attempt.status = 'registered';
      attempt.saleId = this.nextSale++;
      call.outcome = 'registered';
      return attempt.saleId;
    }
    attempt.status = failedStatus(failure);
    call.outcome = attempt.status;
    throw failureError('createSale', failure);
  }
}

export function createSaleLedger(
  failures: Failures,
): (cycleId: string, calls: SaleCall[]) => SaleTools {
  const ledger = new SaleLedger(failures);
  return (cycleId, calls) => ledger.toolsFor(cycleId, calls);
}
