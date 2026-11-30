export const HANDOFF_CLOCK = Symbol('HANDOFF_CLOCK');
export const SERVICE_HOURS = Symbol('SERVICE_HOURS');

export interface HandoffClock {
  now(): Date;
}
