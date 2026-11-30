import type { HandoffReason, HandoffStatus } from '../../modules/handoff/contracts/handoff.types';
import type { AiReason, Builder, CycleContext, Emit } from './demo-types';

export function turnDuration(b: Builder): number {
  const base = b.rng.logNormal(b.day.latencyMedianMs, 0.5);
  return b.rng.chance(0.06) ? base * 4 : base;
}

export function emitAiCall(b: Builder, emit: Emit, at: number, reason: AiReason): void {
  emit(at, {
    name: 'ai_call',
    outcome: b.rng.chance(0.06) ? 'limited' : 'allowed',
    reason,
    amount: b.rng.pick([
      [1, 0.7],
      [2, 0.3],
    ] as const),
  });
}

export function emitRag(b: Builder, emit: Emit, at: number): void {
  const unknown = b.rng.chance(b.day.ragUnknownRate);
  emit(at, {
    name: 'rag',
    outcome: unknown ? 'unknown' : 'answered',
    reason: unknown
      ? b.rng.pick([
          ['no_match', 0.4],
          ['not_in_sources', 0.35],
          ['rejected', 0.1],
          ['unavailable', 0.15],
        ] as const)
      : undefined,
    durationMs: b.rng.logNormal(1_200, 0.5),
  });
}

export function emitHandoff(b: Builder, emit: Emit, reason: HandoffReason, since: number): void {
  const { rng } = b;
  const status: HandoffStatus = rng.pick([
    ['queued', 0.78],
    ['alreadyQueued', 0.06],
    ['active', 0.06],
    ['unavailable', 0.1],
  ] as const);
  emit(since, { name: 'handoff', outcome: status, reason });
  if (status === 'unavailable' || status === 'active') return;
  const handoffId = b.nextId();
  if (rng.chance(0.88)) {
    const wait = rng.logNormal(b.day.waitMedianMs, 0.9);
    const assumedAt = since + wait;
    emit(assumedAt, { name: 'handoff_assumed', handoffId, durationMs: wait });
    if (rng.chance(0.85)) {
      const service = rng.logNormal(8 * 60_000, 0.6);
      emit(assumedAt + service, { name: 'handoff_resolved', handoffId, durationMs: service });
    }
  } else {
    const expiry = rng.int(15, 30) * 60_000;
    emit(since + expiry, { name: 'handoff_expired', handoffId, durationMs: expiry });
  }
}

export function handoff(c: CycleContext, reason: HandoffReason, since: number): void {
  emitHandoff(c.b, c.emit, reason, since);
}
