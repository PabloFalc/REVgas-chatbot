import type { AddressDraft } from 'src/modules/address/contracts/address.types';
import {
  type AskFn,
  type FlowTools,
  type HandleFn,
  type OrderState,
  type StepResult,
  ToolError,
} from '../../flow.types';
import { msg } from '../../messages/messages';
import { text } from '../../messages/replies';
import { withoutQuestionMode } from '../../routing/repeat-question';
import { choiceOf, textOf } from '../../understanding/input';
import { continueDraft } from './address-draft';
import { CEP_PATTERN } from './address-fields';
import { answerStoredQuestion, questionInAddress } from './address-question';

export const askNewAddress: AskFn = async (state, tools) => {
  const { pendingAddressText: pending, ...rest } = state;
  const next: OrderState = { ...rest, step: 'askNewAddress' };
  if (!pending) return { state: next, replies: [text(msg.askNewAddress)] };
  const fromText = await tools.addressFromText(pending);
  if (!fromText) return { state: next, replies: [text(msg.didNotUnderstandAddress)] };
  return continueDraft(next, fromText, tools);
};

async function draftFromCep(
  raw: string,
  tools: FlowTools,
): Promise<AddressDraft | null | 'unavailable'> {
  try {
    return await tools.addressFromCep(raw.replace(/\D/g, ''));
  } catch (error) {
    if (error instanceof ToolError) return 'unavailable';
    throw error;
  }
}

async function readCep(state: OrderState, raw: string, tools: FlowTools): Promise<StepResult> {
  const fromCep = await draftFromCep(raw, tools);
  if (fromCep === 'unavailable') return { state, replies: [text(msg.cepLookupUnavailable)] };
  if (!fromCep) return { state, replies: [text(msg.cepNotFound)] };
  return continueDraft(state, fromCep, tools);
}

async function readNewAddress(
  state: OrderState,
  raw: string,
  tools: FlowTools,
): Promise<StepResult> {
  if (CEP_PATTERN.test(raw)) return readCep(state, raw, tools);
  const fromText = await tools.addressFromText(raw);
  if (!fromText) return { state, replies: [text(msg.didNotUnderstandAddress)] };
  return continueDraft(state, fromText, tools);
}

export const handleAskNewAddress: HandleFn = async (state, input, tools) => {
  const choice = choiceOf(input, 'ambiguous');
  if (choice === 'question')
    return answerStoredQuestion(state, tools, current => askNewAddress(current, tools));
  const current = withoutQuestionMode(state);
  if (choice === 'address' && state.ambiguousText) {
    return readNewAddress(current, state.ambiguousText, tools);
  }
  const raw = textOf(input);
  if (raw === null) return askNewAddress(current, tools);
  if (CEP_PATTERN.test(raw)) return readNewAddress(current, raw, tools);
  const question = await questionInAddress(state, raw, tools);
  return question ?? readNewAddress(current, raw, tools);
};
