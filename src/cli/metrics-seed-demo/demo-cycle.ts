import type { Step } from '../../modules/conversation/flow/flow.types';
import type { CustomerSegment } from '../../modules/order/contracts/order.types';
import { emitAiCall, emitRag, handoff, turnDuration } from './demo-emitters';
import { aiReasonOf, journeyOf, pathFor } from './demo-journey';
import { emitSale } from './demo-sale';
import type { Builder, CycleContext, CycleKind, DemoBotEvent, Emit } from './demo-types';

export function buildCycle(b: Builder, kind: CycleKind): void {
  const cycleId = b.nextId();
  const { segment, payment, fullPath } = journeyOf(b.rng);
  const cycleEvents: DemoBotEvent[] = [];
  const emit: Emit = (at, event) =>
    cycleEvents.push({ event: { ...event, cycleId }, occurredAt: new Date(at) });

  const path = pathFor(kind, fullPath, b.rng);
  const at = emitTurns({ b, emit, path, kind, segment });
  const cycle: CycleContext = {
    b,
    cycleId,
    emit,
    at,
    lastStep: path[path.length - 1],
    segment,
    payment,
  };
  emitOutcome(cycle, kind);
  commitCycle(b, cycleId, cycleEvents);
}

type EmitTurnsInput = {
  b: Builder;
  emit: Emit;
  path: Step[];
  kind: CycleKind;
  segment: CustomerSegment;
};

function emitTurns({ b, emit, path, kind, segment }: EmitTurnsInput): number {
  const { rng, day } = b;
  let at = day.windowStart + Math.floor(rng.next() * (day.windowEnd - day.windowStart));
  let ragDone = false;
  for (const [index, step] of path.entries()) {
    at += rng.logNormal(25_000, 0.6);
    if (step === 'chooseProduct') emit(at - 1, { name: 'purchase_started', reason: segment });
    const aiReason = aiReasonOf(rng, step);
    if (aiReason) emitAiCall(b, emit, at - rng.int(50, 500), aiReason);
    const midPath = index > 0 && index < path.length - 1;
    if (midPath && !ragDone && rng.chance(0.2) && kind !== 'greeting') {
      ragDone = true;
      emitAiCall(b, emit, at - 700, 'question');
      emitRag(b, emit, at - 300);
    }
    emit(at, {
      name: 'turn',
      prevStep: index > 0 ? path[index - 1] : undefined,
      step,
      durationMs: turnDuration(b),
    });
  }
  return at;
}

function emitOutcome(c: CycleContext, kind: CycleKind): void {
  if (kind === 'greeting') emitGreetingHandoff(c);
  else if (kind === 'early') emitEarlyHandoff(c);
  else if (kind === 'handoffOnly') emitHandoffOnly(c);
  else if (kind === 'cancelled') {
    c.emit(c.at + c.b.rng.logNormal(20_000, 0.5), { name: 'order_cancelled' });
  } else if (kind !== 'abandoned') emitSale(c, kind);
}

function emitGreetingHandoff(c: CycleContext): void {
  if (c.b.rng.chance(0.08)) handoff(c, 'customer_request', c.at + 5_000);
}

function emitEarlyHandoff(c: CycleContext): void {
  const { rng } = c.b;
  if (rng.chance(0.15)) {
    c.emit(c.at + 1_000, {
      name: 'handoff_offered',
      reason: rng.pick([
        ['stuck', 0.7],
        ['offense', 0.3],
      ] as const),
    });
  }
  if (rng.chance(0.12)) handoff(c, 'customer_request', c.at + 5_000);
}

function emitHandoffOnly(c: CycleContext): void {
  const { rng } = c.b;
  const reason = rng.pick([
    ['customer_request', 0.5],
    ['identity_failure', 0.2],
    ['quantity_limit', 0.2],
    ['emergency', 0.1],
  ] as const);
  if (reason === 'quantity_limit') {
    c.emit(c.at + 2_000, {
      name: 'quantity_limit',
      reason: rng.pick([
        ['max', 0.6],
        ['stock', 0.4],
      ] as const),
    });
  }
  if (reason === 'emergency') c.emit(c.at + 2_000, { name: 'emergency', reason: 'agent_route' });
  handoff(c, reason, c.at + 5_000);
}

function commitCycle(b: Builder, cycleId: string, cycleEvents: DemoBotEvent[]): void {
  const latest = Math.max(...cycleEvents.map(item => item.occurredAt.getTime()));
  const limit = b.now - 60_000;
  const shift = latest > limit ? latest - limit : 0;
  for (const item of cycleEvents) {
    b.events.push({ ...item, occurredAt: new Date(item.occurredAt.getTime() - shift) });
  }
  for (const sale of b.sales) {
    if (sale.cycleId === cycleId) sale.createdAt = new Date(sale.createdAt.getTime() - shift);
  }
}
