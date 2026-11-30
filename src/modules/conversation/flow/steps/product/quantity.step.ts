import type { Product } from 'src/modules/catalog/contracts/catalog.types';
import { normalizeText } from 'src/utils/text';
import type { AskFn, FlowTools, HandleFn, OrderState, Step, StepResult } from '../../flow.types';
import { msg } from '../../messages/messages';
import { buttons, text } from '../../messages/replies';
import { nextStep } from '../../routing/next-step';
import { freeText, freeTextOr } from '../../understanding/free-text';
import { choiceOf, textOf } from '../../understanding/input';
import { parseQuantity } from '../../understanding/options/typed-answers';

const chooseQuantity: AskFn = async state => ({
  state: { ...state, step: 'chooseQuantity' },
  replies: [
    buttons(msg.chooseQuantity(state.product as Product), [
      { id: 'qty:1', title: '1' },
      { id: 'qty:2', title: '2' },
      { id: 'qty:other', title: msg.otherQuantity },
    ]),
  ],
});

const askQuantity: AskFn = async state => ({
  state: { ...state, step: 'askQuantity' },
  replies: [text(msg.askQuantity)],
});

function setQuantity(state: OrderState, quantity: number, tools: FlowTools): Promise<StepResult> {
  const { quote: _quote, ...rest } = state;
  return nextStep({ ...rest, quantity }, tools);
}

function typedQuantity(raw: string): number | null {
  if (/^\d+$/.test(raw.trim())) return Number(raw) >= 1 ? Number(raw) : null;
  return parseQuantity(raw);
}

const handleChooseQuantity: HandleFn = async (state, input, tools) => {
  const choice = choiceOf(input, 'qty');
  if (choice === 'other') return askQuantity(state, tools);
  if (choice === '1' || choice === '2') return setQuantity(state, Number(choice), tools);
  const raw = textOf(input);
  if (raw === null) return chooseQuantity(state, tools);
  const quantity = typedQuantity(raw);
  if (quantity !== null) return setQuantity(state, quantity, tools);
  if (/\b(?:outra|outro|mais)\b/.test(normalizeText(raw))) return askQuantity(state, tools);
  return freeText(state, raw, tools);
};

const handleAskQuantity: HandleFn = async (state, input, tools) => {
  const raw = textOf(input);
  const quantity = raw === null ? null : typedQuantity(raw);
  if (raw === null || quantity === null) {
    return freeTextOr(state, raw, tools, msg.invalidQuantity);
  }
  return setQuantity(state, quantity, tools);
};

export const asks: Partial<Record<Step, AskFn>> = {
  chooseQuantity,
  askQuantity,
};

export const handlers: Partial<Record<Step, HandleFn>> = {
  chooseQuantity: handleChooseQuantity,
  askQuantity: handleAskQuantity,
};
