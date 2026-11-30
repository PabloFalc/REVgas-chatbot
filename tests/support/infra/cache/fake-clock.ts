import { vi } from 'vitest';

export type FakeClock = {
  now(): number;
  advance(ms: number): void | Promise<void>;
};

export function createManualClock(start = 0): FakeClock {
  let current = start;
  return {
    now: () => current,
    advance: ms => {
      current += ms;
    },
  };
}

export const timerClock: FakeClock = {
  now: () => Date.now(),
  advance: async ms => {
    await vi.advanceTimersByTimeAsync(ms);
  },
};
