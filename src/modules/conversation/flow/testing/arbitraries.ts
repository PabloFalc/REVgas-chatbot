import { FREE_TEXTS, GLOBAL_COMMANDS, STATIC_CHOICES } from './entry-pools';

export type Rng = () => number;

export function mulberry32(seed: number): Rng {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function integer(rng: Rng, min: number, max: number): number {
  return min + Math.floor(rng() * (max - min + 1));
}

export function oneOf<T>(rng: Rng, items: readonly T[]): T {
  return items[integer(rng, 0, items.length - 1)];
}

export function weighted<T>(rng: Rng, options: readonly (readonly [number, T])[]): T {
  const total = options.reduce((sum, [weight]) => sum + weight, 0);
  let cursor = rng() * total;
  for (const [weight, value] of options) {
    cursor -= weight;
    if (cursor < 0) return value;
  }
  return options[options.length - 1][1];
}

export const FAILABLE_TOOLS = [
  'findCustomers',
  'createCustomer',
  'customerHistory',
  'listProducts',
  'listPaymentOptions',
  'quote',
  'addressFromCep',
  'addressFromText',
  'interpret',
  'readName',
  'answerQuestion',
  'saleAttemptStatus',
  'findRecentSale',
  'checkpoint',
  'requestHandoff',
  'createSale',
] as const;

export type FailableTool = (typeof FAILABLE_TOOLS)[number];

export const SALE_FAILURES = ['uncertain', 'rejected', 'failed', 'store', 'generic'] as const;

export type FailureMode = 'generic' | (typeof SALE_FAILURES)[number];

export type CycleReference = 'current' | 'previous' | 'unknown';

export type Entry =
  | { kind: 'text'; text: string }
  | { kind: 'choice'; id: string }
  | { kind: 'pick'; index: number }
  | { kind: 'confirm'; revision: number; cycle: CycleReference }
  | { kind: 'unsupported' }
  | { kind: 'fail'; tool: FailableTool; mode: FailureMode }
  | { kind: 'expire' };

export interface Sequence {
  knownCustomer: boolean;
  entries: Entry[];
}

export const MAX_SEQUENCE_LENGTH = 30;

export const KNOWN_CHOICE_IDS: readonly string[] = STATIC_CHOICES;

function textEntry(rng: Rng): Entry {
  const pool = weighted(rng, [
    [3, FREE_TEXTS],
    [1, GLOBAL_COMMANDS],
  ]);
  return { kind: 'text', text: oneOf(rng, pool) };
}

function failEntry(rng: Rng): Entry {
  const tool = rng() < 0.3 ? 'createSale' : oneOf(rng, FAILABLE_TOOLS);
  const mode = tool === 'createSale' ? oneOf(rng, SALE_FAILURES) : 'generic';
  return { kind: 'fail', tool, mode };
}

export function randomEntry(rng: Rng): Entry {
  return weighted<() => Entry>(rng, [
    [
      34,
      () => ({
        kind: 'pick',
        index: weighted(rng, [
          [7, 0],
          [2, 1],
          [1, 2],
        ]),
      }),
    ],
    [28, () => textEntry(rng)],
    [10, () => ({ kind: 'choice', id: oneOf(rng, STATIC_CHOICES) })],
    [
      9,
      () => ({
        kind: 'confirm',
        revision: integer(rng, 1, 4),
        cycle: weighted<CycleReference>(rng, [
          [5, 'current'],
          [3, 'previous'],
          [1, 'unknown'],
        ]),
      }),
    ],
    [2, () => ({ kind: 'unsupported' })],
    [9, () => failEntry(rng)],
    [3, () => ({ kind: 'expire' })],
  ])();
}

export function randomSequence(rng: Rng): Sequence {
  const length = integer(rng, 1, MAX_SEQUENCE_LENGTH);
  const entries: Entry[] = [];
  for (let index = 0; index < length; index++) entries.push(randomEntry(rng));
  return { knownCustomer: rng() < 0.7, entries };
}
