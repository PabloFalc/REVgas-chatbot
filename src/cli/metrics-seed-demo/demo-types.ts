import type { Step } from '../../modules/conversation/flow/flow.types';
import type { MetricEvent } from '../../modules/metrics/contracts/metrics.types';
import type {
  CustomerSegment,
  SaleAttemptErrorKind,
  SaleAttemptInput,
  SaleAttemptStatus,
} from '../../modules/order/contracts/order.types';
import type { Rng } from './demo-rng';

export interface DemoBotEvent {
  event: MetricEvent;
  occurredAt: Date;
}

export interface DemoSaleAttempt extends SaleAttemptInput {
  status: Exclude<SaleAttemptStatus, 'pending'>;
  errorKind: SaleAttemptErrorKind | null;
  createdAt: Date;
}

export interface DemoData {
  events: DemoBotEvent[];
  sales: DemoSaleAttempt[];
}

export type CycleKind =
  | 'greeting'
  | 'early'
  | 'handoffOnly'
  | 'abandoned'
  | 'cancelled'
  | 'sold'
  | 'failed'
  | 'rejected'
  | 'uncertain';

export type AiReason = 'interpret' | 'read_name' | 'address' | 'question';

export interface DayContext {
  latencyMedianMs: number;
  waitMedianMs: number;
  ragUnknownRate: number;
  windowStart: number;
  windowEnd: number;
}

export interface Builder {
  rng: Rng;
  day: DayContext;
  nextId: () => string;
  now: number;
  events: DemoBotEvent[];
  sales: DemoSaleAttempt[];
}

export type Emit = (at: number, event: MetricEvent) => void;

export interface CycleContext {
  b: Builder;
  cycleId: string;
  emit: Emit;
  at: number;
  lastStep: Step;
  segment: CustomerSegment;
  payment: string;
}
