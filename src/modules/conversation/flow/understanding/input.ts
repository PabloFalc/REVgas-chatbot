import type { FlowInput } from '../flow.types';

export function textOf(input: FlowInput): string | null {
  return input.content.type === 'text' ? input.content.text : null;
}

export function choiceOf(input: FlowInput, prefix: string): string | null {
  if (input.content.type !== 'choice') return null;
  const head = `${prefix}:`;
  return input.content.id.startsWith(head) ? input.content.id.slice(head.length) : null;
}

export function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

const STEP_CHOICE =
  /^(?:address|ambiguous|change|fix|pay|product|qty|register|repeat|retry|summary):/;

export function isStepChoice(id: string): boolean {
  return STEP_CHOICE.test(id) && id !== 'summary:cancel';
}
