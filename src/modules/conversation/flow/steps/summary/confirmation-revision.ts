import type { FlowTools, OrderState } from '../../flow.types';

const CONFIRM_REVISION = /^confirm:([1-9]\d*)(?::([^:]+))?$/;

export function cycleTag(state: OrderState, tools: FlowTools): string | undefined {
  return (state.cycleId ?? tools.cycleId)?.slice(0, 8);
}

export function confirmId(revision: number, tag: string | undefined): string {
  return tag ? `summary:confirm:${revision}:${tag}` : `summary:confirm:${revision}`;
}

export function confirmedRevision(choice: string, tag: string | undefined): number | null {
  const match = CONFIRM_REVISION.exec(choice);
  if (!match || match[2] !== tag) return null;
  const revision = Number(match[1]);
  return Number.isSafeInteger(revision) ? revision : null;
}

export function nextRevision(state: OrderState): number {
  return (state.revision ?? 1) + 1;
}
