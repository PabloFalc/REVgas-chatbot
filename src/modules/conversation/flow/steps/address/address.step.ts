import type { Address } from 'src/modules/address/contracts/address.types';
import { normalizeText } from 'src/utils/text';
import {
  type AskFn,
  type FlowInput,
  type FlowTools,
  type HandleFn,
  type OrderState,
  type Step,
  type StepResult,
  ToolError,
} from '../../flow.types';
import { msg } from '../../messages/messages';
import { text } from '../../messages/replies';
import { nextStep } from '../../routing/next-step';
import { freeText, keepOfferedProduct } from '../../understanding/free-text';
import { choiceOf, textOf } from '../../understanding/input';
import { yesNo } from '../../understanding/options/typed-answers';
import { askAddressField, confirmAddress, withoutDraft } from './address-draft';
import { handleAskAddressField } from './address-field-answer';
import { chooseAddress, handleChooseAddress } from './address-selection';
import { registerIfNew, restartRegistration, wantsToFixData } from './customer-registration';
import { askNewAddress, handleAskNewAddress } from './new-address';

async function answerBeforeSaving(
  state: OrderState,
  input: FlowInput,
  tools: FlowTools,
): Promise<StepResult | null> {
  const raw = textOf(input);
  if (
    raw !== null &&
    /\bcorrig/.test(normalizeText(raw)) &&
    /\bendereco/.test(normalizeText(raw))
  ) {
    return askNewAddress(withoutDraft(state), tools);
  }
  if (wantsToFixData(state, input, raw)) return restartRegistration(state);
  const choice = choiceOf(input, 'address');
  if (choice === 'retype') return askNewAddress(withoutDraft(state), tools);
  if (raw === null)
    return choice !== 'ok' || !state.draftAddress ? confirmAddress(state, tools) : null;
  const answer = yesNo(raw);
  if (answer === 'no' || /\bcorrig|\bdigit/.test(normalizeText(raw))) {
    return askNewAddress(withoutDraft(state), tools);
  }
  if (answer !== 'yes' || !state.draftAddress) return freeText(state, raw, tools);
  return null;
}

async function advanceToProduct(
  state: OrderState,
  customer: OrderState['customer'],
  address: Address,
  tools: FlowTools,
): Promise<StepResult> {
  const advanced: OrderState = { ...withoutDraft(state), customer, address };
  try {
    return await nextStep(await keepOfferedProduct(advanced, tools), tools);
  } catch (error) {
    if (error instanceof ToolError) {
      return {
        state: { ...advanced, step: 'chooseProduct' },
        replies: [text(msg.unavailable)],
      };
    }
    throw error;
  }
}

const handleConfirmAddress: HandleFn = async (state, input, tools) => {
  const answered = await answerBeforeSaving(state, input, tools);
  if (answered) return answered;
  const address = state.draftAddress as Address;
  const registration = await registerIfNew(state, input.phone, address, tools);
  if ('result' in registration) return registration.result;
  return advanceToProduct(state, registration.customer, address, tools);
};

export const asks: Partial<Record<Step, AskFn>> = {
  chooseAddress,
  askNewAddress,
  askAddressField,
  confirmAddress,
};

export const handlers: Partial<Record<Step, HandleFn>> = {
  chooseAddress: handleChooseAddress,
  askNewAddress: handleAskNewAddress,
  askAddressField: handleAskAddressField,
  confirmAddress: handleConfirmAddress,
};
