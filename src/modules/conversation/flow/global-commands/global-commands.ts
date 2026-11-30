import type { Interpretation } from 'src/modules/assistant/contracts/assistant.types';
import { normalizeText } from 'src/utils/text';
import type { FlowInput, FlowTools, OrderState, StepResult } from '../flow.types';
import { detectEmergency } from '../human-handoff/emergency';
import {
  CANCELLATION_CHOICE,
  cancellationButton,
  HANDOFF_CHOICE,
  handoff,
  handoffReply,
  handoffSummary,
  ORDER_START_CHOICE,
  offer,
  requestReasonFor,
  resumeOrderButton,
} from '../human-handoff/handoff';
import { asksForAgent } from '../human-handoff/handoff-intent';
import { msg } from '../messages/messages';
import { buttons, text as textReply } from '../messages/replies';
import { repeatQuestion, withoutQuestionMode } from '../routing/repeat-question';
import { asks, start } from '../steps';
import { cancelAfterFailedSale, checkSaleAttempt } from '../steps/summary/sale-recovery';
import { discardDraft } from '../steps/summary/summary.step';
import { textOf } from '../understanding/input';
import { routeIntent } from '../understanding/intent/intent';
import { hasProfanity } from '../understanding/profanity';
import { isPausePhrase } from '../understanding/question/question-signal';
import { cancelKind, isGiveUp, isThanks } from './closing';
import { isOrderStatusQuestion, orderStatus } from './order-status';

const DISCOUNT = ['desconto', 'promocao', 'mais barato'];
const OFFENSE: Interpretation = { intent: 'offense', confidence: 1 };

async function safetyCommand(
  state: OrderState | null,
  input: FlowInput,
  raw: string | null,
  tools: FlowTools,
): Promise<StepResult | null> {
  if (raw !== null && detectEmergency(raw)) {
    const outcome = await handoff(state, input.phone, 'emergency', tools);
    return { ...outcome, replies: [textReply(msg.emergency), ...outcome.replies] };
  }
  if (raw !== null && hasProfanity(raw)) return routeIntent(state, OFFENSE, raw, tools);
  return null;
}

async function choiceCommand(
  state: OrderState | null,
  input: FlowInput,
  tools: FlowTools,
): Promise<StepResult | null> {
  if (input.content.type !== 'choice') return null;
  const { id } = input.content;
  if (id === HANDOFF_CHOICE) {
    return handoff(state, input.phone, requestReasonFor(state), tools);
  }
  if (!state && id === 'summary:cancel') {
    return { state: null, replies: [buttons(msg.cancelNeedsAgent, [cancellationButton()])] };
  }
  if (!state && id === CANCELLATION_CHOICE) return forwardCancellation(state, input.phone, tools);
  if (id !== ORDER_START_CHOICE) return null;
  if (!state) return start(input, tools);
  const resumed = withoutQuestionMode(state);
  const ask = asks[resumed.step];
  if (!ask) return { state: resumed, replies: [] };
  return ask(resumed, tools);
}

async function cancelCommand(
  state: OrderState | null,
  phone: string,
  raw: string,
  tools: FlowTools,
): Promise<StepResult | null> {
  const kind = cancelKind(raw);
  const gaveUp = isGiveUp(raw);
  if (kind === null && !gaveUp) return null;
  if (state?.step === 'creatingSale') return checkSaleAttempt(state, tools);
  if (state?.step === 'saleFailed') return cancelAfterFailedSale(state, tools);
  if (kind === 'placed' || (kind === 'order' && !state)) {
    return forwardCancellation(state, phone, tools);
  }
  if (!state) {
    if (gaveUp) return { state: null, replies: [textReply(msg.giveUpIdle)] };
    return { state: null, replies: [buttons(msg.cancelNeedsAgent, [cancellationButton()])] };
  }
  return discardDraft(tools);
}

async function conversationCommand(
  state: OrderState | null,
  phone: string,
  raw: string,
  tools: FlowTools,
): Promise<StepResult | null> {
  if (isThanks(raw)) {
    if (!state) return { state: null, replies: [textReply(msg.farewell)] };
    return repeatQuestion(state, tools, textReply(msg.thanksResume));
  }
  if (state && state.step !== 'creatingSale' && isPausePhrase(raw)) {
    return {
      state: { ...withoutQuestionMode(state), questionModeSince: tools.now().toISOString() },
      replies: [buttons(msg.pauseOrder, [resumeOrderButton()])],
    };
  }
  if (asksForAgent(raw)) return handoff(state, phone, requestReasonFor(state), tools);
  if (isOrderStatusQuestion(raw)) return orderStatus(state, tools);
  if (DISCOUNT.some(word => normalizeText(raw).includes(word))) {
    if (!state) return { state, replies: [textReply(msg.noDiscount)] };
    return repeatQuestion(state, tools, textReply(msg.noDiscount));
  }
  return null;
}

export async function globalCommand(
  state: OrderState | null,
  input: FlowInput,
  tools: FlowTools,
): Promise<StepResult | null> {
  if (input.content.type === 'unsupported') {
    if (!state) return start(input, tools);
    return repeatQuestion(state, tools, offer(msg.textOnly));
  }
  const raw = textOf(input);
  const safety = await safetyCommand(state, input, raw, tools);
  if (safety) return safety;
  const chosen = await choiceCommand(state, input, tools);
  if (chosen) return chosen;
  if (raw === null) return null;
  const cancelled = await cancelCommand(state, input.phone, raw, tools);
  if (cancelled) return cancelled;
  return conversationCommand(state, input.phone, raw, tools);
}

async function forwardCancellation(
  state: OrderState | null,
  phone: string,
  tools: FlowTools,
): Promise<StepResult> {
  const outcome = await tools.requestHandoff({
    phone,
    reason: 'sale_cancellation',
    summary: handoffSummary(state),
  });
  const reply = handoffReply(outcome, tools, 'sale_cancellation');
  if (outcome.status === 'unavailable') return { state, replies: [reply] };
  return { state, replies: [textReply(msg.cancellationForwarded), reply] };
}
