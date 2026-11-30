import { buildCycle } from './demo-cycle';
import { createRng } from './demo-rng';
import type { Builder, CycleKind, DayContext, DemoData } from './demo-types';

export const DEMO_DAYS = 14;
export const DEMO_SEED = 20260601;

const ID_PREFIX = '0de00de0-0000-4000-8000-';
export const DEMO_ID_MIN = `${ID_PREFIX}000000000000`;
export const DEMO_ID_MAX = `${ID_PREFIX}ffffffffffff`;

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const demoId = (n: number): string => `${ID_PREFIX}${n.toString(16).padStart(12, '0')}`;

const KIND_WEIGHTS: ReadonlyArray<readonly [CycleKind, number]> = [
  ['greeting', 0.12],
  ['early', 0.16],
  ['handoffOnly', 0.07],
  ['abandoned', 0.17],
  ['cancelled', 0.05],
  ['sold', 0.38],
  ['failed', 0.02],
  ['rejected', 0.015],
  ['uncertain', 0.015],
];

const WEEKDAY_FACTOR = [0.7, 1.0, 0.95, 1.0, 1.05, 1.2, 1.3];

function dayWindow(now: number, daysAgo: number): { start: number; end: number } {
  const midnight = now - (now % DAY);
  if (daysAgo > 0) {
    const start = midnight - daysAgo * DAY + 10 * HOUR;
    return { start, end: start + 10 * HOUR };
  }
  return { start: Math.min(midnight + 10 * HOUR, now - 6 * HOUR), end: now - 20 * 60_000 };
}

export function generateDemoData(
  now: Date,
  options: { days?: number; seed?: number } = {},
): DemoData {
  const days = options.days ?? DEMO_DAYS;
  const rng = createRng(options.seed ?? DEMO_SEED);
  let counter = 0;
  const nextId = () => demoId(++counter);
  const data: DemoData = { events: [], sales: [] };

  for (let daysAgo = days - 1; daysAgo >= 0; daysAgo--) {
    const { start, end } = dayWindow(now.getTime(), daysAgo);
    const weekday = new Date(start).getUTCDay();
    const share = Math.min(1, Math.max(0.3, (end - start) / (10 * HOUR)));
    const cycles = Math.round(45 * WEEKDAY_FACTOR[weekday] * (0.8 + 0.4 * rng.next()) * share);
    const day: DayContext = {
      latencyMedianMs: 300 + Math.round(rng.next() * 500),
      waitMedianMs: 45_000 + Math.round(rng.next() * 150_000),
      ragUnknownRate: 0.15 + rng.next() * 0.2,
      windowStart: start,
      windowEnd: end,
    };
    for (let i = 0; i < cycles; i++) {
      const builder: Builder = {
        rng,
        day,
        nextId,
        now: now.getTime(),
        events: [],
        sales: [],
      };
      buildCycle(builder, rng.pick(KIND_WEIGHTS));
      data.events.push(...builder.events);
      data.sales.push(...builder.sales);
    }
  }
  return data;
}
