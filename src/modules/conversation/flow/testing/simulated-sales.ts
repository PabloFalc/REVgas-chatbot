import {
  SaleAlreadyRegisteredError,
  type SaleAttemptStatus,
  type SaleOrder,
  SaleUncertainError,
} from 'src/modules/order/contracts/order.types';
import type { FlowTools } from '../flow.types';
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

export function createSaleLedger(
  failures: Failures,
): (cycleId: string, calls: SaleCall[]) => SaleTools {
  const attempts = new Map<string, Attempt>();
  let nextSale = SALE_ID_START;

  const blockedByOther = (cycleId: string, customerId: number): boolean =>
    [...attempts.entries()].some(
      ([other, attempt]) =>
        other !== cycleId && attempt.customerId === customerId && attempt.status === 'uncertain',
    );

  const rejectRepeated = (cycleId: string, call: SaleCall): void => {
    const existing = attempts.get(cycleId);
    if (existing?.status === 'registered' && existing.saleId !== undefined) {
      call.outcome = 'registered';
      throw new SaleAlreadyRegisteredError(existing.saleId);
    }
    if (existing && existing.status !== 'failed') {
      call.outcome = existing.status;
      throw new SaleUncertainError(`Tentativa ${existing.status} neste ciclo`);
    }
  };

  const register = (cycleId: string, order: SaleOrder, calls: SaleCall[]) => {
    const call: SaleCall = {
      cycleId,
      customerId: order.customerId,
      quantity: order.quantity,
      outcome: 'generic',
    };
    calls.push(call);
    const failure = failures.take('createSale');
    if (failure === 'store') {
      call.outcome = 'store';
      throw failureError('createSale', failure);
    }
    if (blockedByOther(cycleId, order.customerId)) {
      call.outcome = 'blocked';
      throw new SaleUncertainError('Tentativa incerta recente do mesmo cliente');
    }
    rejectRepeated(cycleId, call);
    const attempt: Attempt = { status: 'pending', customerId: order.customerId };
    attempts.set(cycleId, attempt);
    if (failure === null) {
      attempt.status = 'registered';
      attempt.saleId = nextSale++;
      call.outcome = 'registered';
      return attempt.saleId;
    }
    attempt.status = failedStatus(failure);
    call.outcome = attempt.status;
    throw failureError('createSale', failure);
  };

  return (cycleId, calls) => ({
    createSale: async (order: SaleOrder) => register(cycleId, order, calls),
    saleAttemptStatus: async () => {
      const failure = failures.take('saleAttemptStatus');
      if (failure) throw failureError('saleAttemptStatus', failure);
      return attempts.get(cycleId)?.status ?? null;
    },
    markAttemptStale: async () => {
      const attempt = attempts.get(cycleId);
      if (attempt?.status === 'pending') attempt.status = 'uncertain';
    },
  });
}
