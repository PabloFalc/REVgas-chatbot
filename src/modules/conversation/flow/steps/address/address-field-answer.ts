import type { AddressDraft, AddressField } from 'src/modules/address/contracts/address.types';
import type { FlowTools, HandleFn, OrderState, StepResult } from '../../flow.types';
import { withoutQuestionMode } from '../../routing/repeat-question';
import { choiceOf, textOf } from '../../understanding/input';
import { fixedQuestion } from '../../understanding/question/message-shape';
import { questionSignal } from '../../understanding/question/question-signal';
import { askField, confirmAddress, continueDraft, missingFieldOf } from './address-draft';
import { applyField, splitNumber, unitOnly } from './address-fields';
import { answerStoredQuestion, questionInAddress } from './address-question';

interface FieldAnswer {
  state: OrderState;
  draft: AddressDraft;
  field: AddressField;
  raw: string;
}

async function numberWithQuestion(
  state: OrderState,
  draft: AddressDraft,
  raw: string,
  tools: FlowTools,
): Promise<StepResult | null> {
  const split = splitNumber(raw.trim());
  if (!split?.complement) return null;
  const { complement } = split;
  if (!fixedQuestion(complement) && questionSignal(complement) === 'none') return null;
  const withNumber = { ...draft, number: split.number };
  return questionInAddress(
    { ...state, draftAddress: withNumber, missingField: missingFieldOf(withNumber) },
    complement,
    tools,
  );
}

async function answerCompleteDraft(
  state: OrderState,
  draft: AddressDraft,
  choice: string | null,
  tools: FlowTools,
): Promise<StepResult> {
  const current = withoutQuestionMode(state);
  if (choice === 'question')
    return answerStoredQuestion(state, tools, next => confirmAddress(next, tools));
  if (choice === 'address' && state.ambiguousText) {
    const complement = [draft.complement, state.ambiguousText].filter(Boolean).join(', ');
    return confirmAddress({ ...current, draftAddress: { ...draft, complement } }, tools);
  }
  return confirmAddress(current, tools);
}

async function typedFieldAnswer(
  { state, draft, field, raw }: FieldAnswer,
  tools: FlowTools,
): Promise<StepResult | null> {
  const fixed = fixedQuestion(raw);
  if (field === 'number' && !fixed) {
    const withQuestion = await numberWithQuestion(state, draft, raw, tools);
    if (withQuestion) return withQuestion;
    const number = applyField(draft, field, raw);
    if (number) return continueDraft(withoutQuestionMode(state), number, tools);
  }
  return questionInAddress(state, raw, tools);
}

export const handleAskAddressField: HandleFn = async (state, input, tools) => {
  const draft = state.draftAddress ?? {};
  const field = state.missingField ?? missingFieldOf(draft);
  const current = withoutQuestionMode(state);
  const choice = choiceOf(input, 'ambiguous');
  if (!field) return answerCompleteDraft(state, draft, choice, tools);
  if (choice === 'question')
    return answerStoredQuestion(state, tools, next => askField(next, field));
  const raw = choice === 'address' ? (state.ambiguousText ?? null) : textOf(input);
  if (raw === null) return askField(current, field);
  const unit = field === 'number' ? unitOnly(current, draft, raw) : null;
  if (unit) return unit;
  if (choice !== 'address') {
    const typed = await typedFieldAnswer({ state, draft, field, raw }, tools);
    if (typed) return typed;
  }
  const updated = applyField(draft, field, raw);
  if (!updated) return askField(current, field);
  return continueDraft(current, updated, tools);
};
