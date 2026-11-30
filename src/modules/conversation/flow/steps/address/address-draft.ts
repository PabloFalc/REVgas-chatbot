import type {
  Address,
  AddressDraft,
  AddressField,
} from 'src/modules/address/contracts/address.types';
import type { AskFn, FlowTools, OrderState, StepResult } from '../../flow.types';
import { msg } from '../../messages/messages';
import { buttons, text } from '../../messages/replies';

const FIELD_ORDER: AddressField[] = ['street', 'number', 'neighborhood'];

const FIELD_QUESTIONS: Record<AddressField, string> = {
  street: msg.askStreet,
  number: msg.askNumber,
  neighborhood: msg.askNeighborhood,
};

export function missingFieldOf(draft: AddressDraft): AddressField | undefined {
  return FIELD_ORDER.find(field => !draft[field]);
}

export function withoutDraft(state: OrderState): OrderState {
  const { draftAddress: _draft, missingField: _missing, ...rest } = state;
  return rest;
}

export function askField(state: OrderState, field: AddressField): StepResult {
  return {
    state: { ...state, step: 'askAddressField', missingField: field },
    replies: [text(FIELD_QUESTIONS[field])],
  };
}

export const confirmAddress: AskFn = async state => {
  const { missingField: _missing, ...rest } = state;
  return {
    state: { ...rest, step: 'confirmAddress' },
    replies: [
      buttons(msg.confirmAddress(state.draftAddress as Address), [
        { id: 'address:ok', title: msg.addressOk },
        { id: 'address:retype', title: msg.addressRetype },
      ]),
    ],
  };
};

export async function continueDraft(
  state: OrderState,
  draft: AddressDraft,
  tools: FlowTools,
): Promise<StepResult> {
  const next = { ...state, draftAddress: draft };
  const field = missingFieldOf(draft);
  return field ? askField(next, field) : confirmAddress(next, tools);
}

export const askAddressField: AskFn = async (state, tools) => {
  const field = state.missingField ?? missingFieldOf(state.draftAddress ?? {});
  return field ? askField(state, field) : confirmAddress(state, tools);
};
