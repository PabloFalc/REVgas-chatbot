import { handoff, turnDuration } from './demo-emitters';
import type { CycleContext, DemoSaleAttempt } from './demo-types';

const DEMO_CUSTOMER_ID = 0;
const PRODUCT = { code: '900000101', unitCents: 12_500 };

type SaleAttemptBase = Omit<DemoSaleAttempt, 'status' | 'errorKind'>;

export function emitSale(
  c: CycleContext,
  kind: 'sold' | 'failed' | 'rejected' | 'uncertain',
): void {
  const { rng } = c.b;
  const saleAt = c.at + rng.logNormal(15_000, 0.5);
  const quantity = rng.pick([
    [1, 0.7],
    [2, 0.2],
    [3, 0.1],
  ] as const);
  const attempt: SaleAttemptBase = {
    cycleId: c.cycleId,
    customerId: DEMO_CUSTOMER_ID,
    totalCents: PRODUCT.unitCents * quantity,
    productCode: PRODUCT.code,
    paymentMethodCode: c.payment,
    customerSegment: c.segment,
    isSimulated: true,
    createdAt: new Date(saleAt),
  };
  if (kind === 'sold') emitSold(c, attempt, saleAt);
  else if (kind === 'failed') emitFailed(c, attempt, saleAt);
  else if (kind === 'rejected') emitRejected(c, attempt, saleAt);
  else emitUncertain(c, attempt, saleAt);
}

function emitSold(c: CycleContext, attempt: SaleAttemptBase, saleAt: number): void {
  const { b } = c;
  c.emit(saleAt, {
    name: 'sale',
    outcome: 'created',
    reason: b.rng.chance(0.04) ? 'recovered' : 'direct',
  });
  c.emit(saleAt + 50, { name: 'turn', prevStep: c.lastStep, durationMs: turnDuration(b) });
  b.sales.push({ ...attempt, status: 'registered', errorKind: null });
  if (b.rng.chance(0.04)) handoff(c, 'sale_cancellation', saleAt + 120_000);
}

function emitFailed(c: CycleContext, attempt: SaleAttemptBase, saleAt: number): void {
  c.emit(saleAt, { name: 'sale', outcome: 'failed', reason: 'unavailable' });
  c.b.sales.push({ ...attempt, status: 'failed', errorKind: 'server_error' });
  handoff(c, 'sale_failed', saleAt + 1_000);
}

function emitRejected(c: CycleContext, attempt: SaleAttemptBase, saleAt: number): void {
  c.emit(saleAt, { name: 'sale', outcome: 'rejected', reason: 'unexpected' });
  c.b.sales.push({ ...attempt, status: 'rejected', errorKind: 'validation' });
  handoff(c, 'sale_rejected', saleAt + 1_000);
}

function emitUncertain(c: CycleContext, attempt: SaleAttemptBase, saleAt: number): void {
  c.emit(saleAt, { name: 'sale', outcome: 'failed', reason: 'unknown_outcome' });
  c.emit(saleAt + 10, { name: 'sale_outcome_unknown', reason: 'timeout', isSimulated: true });
  c.b.sales.push({ ...attempt, status: 'uncertain', errorKind: 'timeout' });
  handoff(c, 'sale_uncertain', saleAt + 1_000);
}
