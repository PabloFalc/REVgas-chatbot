import type { Address } from 'src/modules/address/contracts/address.types';
import type { AskFn, FlowTools, HandleFn, OrderState, Step, StepResult } from '../../flow.types';
import { msg } from '../../messages/messages';
import { buttons, list } from '../../messages/replies';
import { nextStep } from '../../routing/next-step';
import { freeText, reaskAmbiguous } from '../../understanding/free-text';
import { choiceOf, textOf } from '../../understanding/input';
import { matchOption } from '../../understanding/options/option-match';
import { isOwnAddressAnswer, mentionsOwnAddress } from '../../understanding/options/own-address';
import { yesNo } from '../../understanding/options/typed-answers';
import { askNewAddress } from './new-address';

const BUTTON_LIMIT = 2;
const LIST_ADDRESS_LIMIT = 9;

function numbered(addresses: Address[]): string {
  return addresses.map((address, index) => `${index + 1}. ${msg.addressFull(address)}`).join('\n');
}

export const chooseAddress: AskFn = async state => {
  const addresses = state.addresses ?? [];
  const next = { ...state, step: 'chooseAddress' as Step };
  if (addresses.length <= BUTTON_LIMIT) {
    const options = addresses.map((_address, index) => ({
      id: `address:${index}`,
      title: msg.addressOption(index + 1),
    }));
    const body = `${msg.chooseAddress}\n${numbered(addresses)}`;
    return {
      state: next,
      replies: [buttons(body, [...options, { id: 'address:new', title: msg.otherAddress }])],
    };
  }
  const rows = [
    ...addresses.slice(0, LIST_ADDRESS_LIMIT).map((address, index) => ({
      id: `address:${index}`,
      title: msg.addressLabel(address),
      description: msg.addressFull(address),
    })),
    { id: 'address:new', title: msg.otherAddress },
  ];
  return { state: next, replies: [list(msg.chooseAddress, msg.viewAddresses, rows)] };
};

function typedAddress(raw: string, addresses: Address[]) {
  return matchOption(raw, [
    ...addresses.map((address, index) => ({
      id: String(index),
      labels: [msg.addressLabel(address), msg.addressOption(index + 1)],
    })),
    {
      id: 'new',
      labels: [msg.otherAddress, 'novo endereco', 'endereco diferente', 'diferente', 'nenhum'],
      ordinal: false,
    },
  ]);
}

async function readTypedAddress(
  state: OrderState,
  raw: string,
  tools: FlowTools,
): Promise<StepResult> {
  const addresses = state.addresses ?? [];
  const only = addresses.length === 1 ? addresses[0] : null;
  const answer = yesNo(raw);
  if (only && (answer === 'yes' || isOwnAddressAnswer(raw))) {
    return nextStep({ ...state, address: only }, tools);
  }
  if (answer === 'no') return askNewAddress(state, tools);
  const typed = typedAddress(raw, addresses);
  if (typed.kind === 'match') {
    if (typed.id === 'new') return askNewAddress(state, tools);
    const address = addresses[Number(typed.id)];
    if (address) return nextStep({ ...state, address }, tools);
  }
  if (typed.kind === 'ambiguous' || answer === 'yes' || isOwnAddressAnswer(raw)) {
    return reaskAmbiguous(state, tools);
  }
  if (only && mentionsOwnAddress(raw)) {
    const withAddress = { ...state, address: only };
    const useIt = () => nextStep(withAddress, tools);
    return freeText(withAddress, raw, tools, {
      whenNothingApplied: useIt,
      whenNotUnderstood: useIt,
    });
  }
  return freeText(state, raw, tools);
}

export const handleChooseAddress: HandleFn = async (state, input, tools) => {
  const choice = choiceOf(input, 'address');
  if (choice === 'new') return askNewAddress(state, tools);
  if (choice !== null && /^\d+$/.test(choice)) {
    const address = state.addresses?.[Number(choice)];
    if (address) return nextStep({ ...state, address }, tools);
  }
  const raw = textOf(input);
  if (raw !== null) return readTypedAddress(state, raw, tools);
  return chooseAddress(state, tools);
};
