import type { Interpretation } from 'src/modules/assistant/contracts/assistant.types';
import { removeCpfMentions, removeLongDigitRuns } from 'src/utils/personal-data/cpf';
import type { Reply } from '../../contracts/conversation.types';
import {
  CPF_STEPS,
  type FlowTools,
  type OrderState,
  type Step,
  type StepResult,
} from '../flow.types';
import { offer } from '../human-handoff/handoff';
import { msg } from '../messages/messages';
import { text } from '../messages/replies';
import { nextStep } from '../routing/next-step';
import { repeatQuestion } from '../routing/repeat-question';
import { asks } from '../steps/registry';
import { applyInterpretation, type Catalog } from './apply-interpretation';
import { notedReplies } from './first-message';
import { routeIntent } from './intent/intent';
import { contextOf, loadCatalog, MIN_CONFIDENCE } from './interpretation-context';
import { fixedQuestion, shouldInterpret } from './question/message-shape';

const CPF_STEP_DIGITS = 3;
export const STUCK_AFTER = 3;
const IDENTIFICATION_STEPS: Step[] = ['askName', 'askCpf', 'askCpfPrefix', 'confirmCpf'];
const MONEY_STEPS: Step[] = ['askChangeAmount'];

function spokenText(state: OrderState, raw: string): string {
  if (!CPF_STEPS.includes(state.step)) return raw;
  return removeLongDigitRuns(removeCpfMentions(raw), CPF_STEP_DIGITS).replace(/\s+/g, ' ').trim();
}

export async function keepOfferedProduct(state: OrderState, tools: FlowTools): Promise<OrderState> {
  if (!state.product && !state.productCandidates) return state;
  const offered = await tools.listProducts({ id: state.customer.id, tagId: state.customer.tagId });
  const ids = new Set(offered.map(item => item.id));
  const next: OrderState = { ...state };

  if (next.product && !ids.has(next.product.id)) {
    delete next.product;
    delete next.quantity;
    delete next.quote;
  }
  if (next.productCandidates) {
    const left = next.productCandidates.filter(item => ids.has(item.id));
    if (left.length === 1 && !next.product) {
      next.product = left[0];
      delete next.productCandidates;
    } else if (left.length > 1) {
      next.productCandidates = left;
    } else {
      delete next.productCandidates;
    }
  }
  return next;
}

export interface FreeTextOptions {
  whenNothingApplied?: () => Promise<StepResult>;
  whenNotUnderstood?: () => Promise<StepResult>;
  fallback?: string | Reply;
}

function replyOf(fallback: string | Reply): Reply {
  return typeof fallback === 'string' ? text(fallback) : fallback;
}

async function misunderstood(
  state: OrderState,
  tools: FlowTools,
  fallback?: string | Reply,
  whenNotUnderstood?: () => Promise<StepResult>,
): Promise<StepResult> {
  if (whenNotUnderstood) return whenNotUnderstood();
  tools.track({ name: 'not_understood', step: state.step });
  const count = await tools.registerMisunderstood();
  if (count < STUCK_AFTER && fallback !== undefined) {
    return { state, replies: [replyOf(fallback)], misunderstood: true };
  }
  const first = count >= STUCK_AFTER ? offer(msg.stuck) : text(msg.notUnderstoodAt(state.step));
  const result = await repeatQuestion(state, tools, first);
  return { ...result, misunderstood: true };
}

export async function reaskAmbiguous(state: OrderState, tools: FlowTools): Promise<StepResult> {
  const count = await tools.registerMisunderstood();
  const first = count >= STUCK_AFTER ? offer(msg.stuck) : text(msg.ambiguousChoice);
  const result = await repeatQuestion(state, tools, first);
  return { ...result, misunderstood: true };
}

function readingFor(state: OrderState, result: Interpretation): Interpretation {
  if (!MONEY_STEPS.includes(state.step)) return result;
  const { quantity: _quantity, ...rest } = result;
  return rest;
}

async function routeFixedQuestion(
  state: OrderState,
  spoken: string,
  tools: FlowTools,
): Promise<StepResult | null> {
  const fixed = fixedQuestion(spoken);
  if (!fixed) return null;
  return routeIntent(state, fixed, spoken, tools);
}

interface AppliedReading {
  state: OrderState;
  result: Interpretation;
  catalog: Catalog;
  applied: NonNullable<ReturnType<typeof applyInterpretation>>;
}

async function continueAfterApplied(
  { state, result, catalog, applied }: AppliedReading,
  tools: FlowTools,
): Promise<StepResult> {
  const revised = state.revision !== undefined && applied.changedFields.length > 0;
  const toNext: OrderState = revised
    ? { ...applied.state, revision: (state.revision ?? 1) + 1 }
    : applied.state;
  if (revised) tools.track({ name: 'summary_changed', fields: applied.changedFields });

  const ask = asks[state.step];
  const next =
    IDENTIFICATION_STEPS.includes(state.step) && ask
      ? await ask(toNext, tools)
      : await nextStep(toNext, tools);
  if (revised && next.state?.step === 'summary') {
    const noted = notedReplies(result, catalog, []);
    return { ...next, replies: [...noted, text(msg.summaryUpdated), ...next.replies] };
  }
  const noted = notedReplies(result, catalog, applied.notes);
  return { ...next, replies: [...noted, ...next.replies] };
}

export async function freeText(
  state: OrderState,
  raw: string,
  tools: FlowTools,
  options: FreeTextOptions = {},
): Promise<StepResult> {
  const { whenNothingApplied, whenNotUnderstood, fallback } = options;
  const spoken = spokenText(state, raw);
  const answeredFixed = await routeFixedQuestion(state, spoken, tools);
  if (answeredFixed) return answeredFixed;
  if (state.step === 'confirmCpf') return misunderstood(state, tools, fallback, whenNotUnderstood);
  const catalog = await loadCatalog(state, tools);
  const interpreted = await tools.interpret(spoken, contextOf(catalog, state));
  if (!interpreted || interpreted.confidence < MIN_CONFIDENCE) {
    return misunderstood(state, tools, fallback, whenNotUnderstood);
  }
  const result = readingFor(state, interpreted);

  if (result.intent === 'other' && whenNothingApplied) return whenNothingApplied();
  const routed = await routeIntent(state, result, spoken, tools);
  if (routed) return routed;

  const applied = result.intent === 'order' ? applyInterpretation(state, result, catalog) : null;
  if (!applied) return misunderstood(state, tools, fallback, whenNotUnderstood);
  return continueAfterApplied({ state, result, catalog, applied }, tools);
}

export function freeTextOr(
  state: OrderState,
  raw: string | null,
  tools: FlowTools,
  fallback: string | Reply,
): Promise<StepResult> {
  if (raw !== null && shouldInterpret(raw)) return freeText(state, raw, tools, { fallback });
  return Promise.resolve({ state, replies: [replyOf(fallback)] });
}
