import type { Step } from '../../modules/conversation/flow/flow.types';
import type { CustomerSegment } from '../../modules/order/contracts/order.types';
import type { Rng } from './demo-rng';
import type { AiReason, CycleKind } from './demo-types';

const NEW_PATH: Step[] = [
  'askName',
  'askCpf',
  'askNewAddress',
  'askAddressField',
  'confirmAddress',
  'chooseProduct',
  'chooseQuantity',
  'choosePayment',
];
const RECURRING_PATH: Step[] = [
  'confirmCpf',
  'chooseAddress',
  'chooseProduct',
  'chooseQuantity',
  'choosePayment',
];

export interface Journey {
  segment: CustomerSegment;
  payment: string;
  fullPath: Step[];
}

export function journeyOf(rng: Rng): Journey {
  const segment: CustomerSegment = rng.pick([
    ['recurring', 0.45],
    ['new', 0.4],
    ['unknown', 0.15],
  ] as const);
  const payment = rng.pick([
    ['PIX', 0.45],
    ['MONEY', 0.35],
    ['VISA', 0.1],
    ['MASTER', 0.1],
  ] as const);
  const fullPath = [...(segment === 'new' ? NEW_PATH : RECURRING_PATH)];
  if (payment === 'MONEY') fullPath.push('askNeedsChange');
  fullPath.push('summary');
  return { segment, payment, fullPath };
}

export function pathFor(kind: CycleKind, fullPath: Step[], rng: Rng): Step[] {
  if (kind === 'greeting') return fullPath.slice(0, 1);
  if (kind === 'early' || kind === 'handoffOnly') {
    return fullPath.slice(0, rng.int(2, fullPath.indexOf('chooseProduct')));
  }
  if (kind === 'abandoned') {
    const stopAt = rng.pick([
      ['chooseProduct', 0.2],
      ['chooseQuantity', 0.3],
      ['choosePayment', 0.25],
      ['summary', 0.25],
    ] as const);
    return fullPath.slice(0, fullPath.indexOf(stopAt) + 1);
  }
  return fullPath;
}

export function aiReasonOf(rng: Rng, step: Step): AiReason | false {
  if (step === 'askName') return rng.chance(0.6) && 'read_name';
  if (step === 'askNewAddress' || step === 'askAddressField') return rng.chance(0.5) && 'address';
  return rng.chance(0.08) && 'interpret';
}
