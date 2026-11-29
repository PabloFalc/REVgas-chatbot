import type {
  Address,
  AddressDraft,
  AddressField,
} from 'src/modules/address/contracts/address.types';
import type { Interpretation } from 'src/modules/assistant/contracts/assistant.types';
import {
  CpfTakenError,
  CustomerRejectedError,
} from 'src/modules/customer/contracts/customer.types';
import { onlyDigits } from 'src/utils/cpf';
import { matchOption } from 'src/utils/option-match';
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
} from '../flow.types';
import {
  fixedQuestion,
  freeText,
  interpretQuestion,
  keepOfferedProduct,
  reaskAmbiguous,
} from '../free-text';
import { handoffButton, identityHandoff, STEP_LABELS } from '../handoff';
import { choiceOf, textOf } from '../input';
import { routeIntent } from '../intent';
import { msg } from '../messages';
import { nextStep } from '../next-step';
import { questionSignal } from '../question-signal';
import { withoutQuestionMode } from '../repeat-question';
import { buttons, list, text } from '../replies';
import { isOwnAddressAnswer, mentionsOwnAddress, yesNo } from '../typed-answers';

const CEP_PATTERN = /^\s*\d{5}-?\d{3}\s*$/;
const NUMBER_PATTERN = /^(\d{1,5}(?!\d)[a-zA-Z]?)\s*[,-]?\s*(.*)$/;
const NUMBER_PREFIX = /^(?:n[º°o]?\.?|num\.?|n[uú]mero|é|eh)\s*:?\s*(?=\d)/i;
const NUMBER_LABEL = /^(casa|lote)\s+(?=\d)/i;
const UNIT_LABEL = /^(?:apto|apartamento|ap)\.?\s+(?=\d)/i;
const PHONE_PATTERN = /^\s*(?:\+?55\s*)?\(?\d{2}\)?\s*9?\s*\d{4}[-.\s]?\d{4}\s*$/;
const WORD_PATTERN = /[\p{L}\p{N}]/u;
const NO_NUMBER_PATTERN = /^\s*s\s*\/?\s*n\s*$/i;
const BUTTON_LIMIT = 2;
const LIST_ADDRESS_LIMIT = 9;
const FIELD_ORDER: AddressField[] = ['street', 'number', 'neighborhood'];
const KNOWLEDGE_QUESTION: Interpretation = { intent: 'question', confidence: 1 };

const FIELD_QUESTIONS: Record<AddressField, string> = {
  street: msg.askStreet,
  number: msg.askNumber,
  neighborhood: msg.askNeighborhood,
};

function missingFieldOf(draft: AddressDraft): AddressField | undefined {
  return FIELD_ORDER.find(field => !draft[field]);
}

function numbered(addresses: Address[]): string {
  return addresses.map((address, index) => `${index + 1}. ${msg.addressFull(address)}`).join('\n');
}

function withoutDraft(state: OrderState): OrderState {
  const { draftAddress: _draft, missingField: _missing, ...rest } = state;
  return rest;
}

const chooseAddress: AskFn = async state => {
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

const askNewAddress: AskFn = async (state, tools) => {
  const { pendingAddressText: pending, ...rest } = state;
  const next: OrderState = { ...rest, step: 'askNewAddress' };
  if (!pending) return { state: next, replies: [text(msg.askNewAddress)] };
  const fromText = await tools.addressFromText(pending);
  if (!fromText) return { state: next, replies: [text(msg.didNotUnderstandAddress)] };
  return continueDraft(next, fromText, tools);
};

function askField(state: OrderState, field: AddressField): StepResult {
  return {
    state: { ...state, step: 'askAddressField', missingField: field },
    replies: [text(FIELD_QUESTIONS[field])],
  };
}

const askAddressField: AskFn = async (state, tools) => {
  const field = state.missingField ?? missingFieldOf(state.draftAddress ?? {});
  return field ? askField(state, field) : confirmAddress(state, tools);
};

const confirmAddress: AskFn = async state => {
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

async function continueDraft(
  state: OrderState,
  draft: AddressDraft,
  tools: FlowTools,
): Promise<StepResult> {
  const next = { ...state, draftAddress: draft };
  const field = missingFieldOf(draft);
  return field ? askField(next, field) : confirmAddress(next, tools);
}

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

const handleChooseAddress: HandleFn = async (state, input, tools) => {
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

function askIfQuestion(state: OrderState, raw: string): StepResult {
  return {
    state: { ...state, ambiguousText: raw },
    replies: [
      buttons(msg.askIfQuestion, [
        { id: 'ambiguous:question', title: msg.isQuestion },
        { id: 'ambiguous:address', title: msg.isAddress },
      ]),
    ],
  };
}

async function questionInAddress(
  state: OrderState,
  raw: string,
  tools: FlowTools,
): Promise<StepResult | null> {
  const fixed = fixedQuestion(raw);
  if (fixed) return routeIntent(withoutQuestionMode(state), fixed, raw, tools);
  if (state.questionModeSince || questionSignal(raw) === 'weak') return askIfQuestion(state, raw);
  return null;
}

async function answerStoredQuestion(
  state: OrderState,
  tools: FlowTools,
  reask: (state: OrderState) => Promise<StepResult> | StepResult,
): Promise<StepResult> {
  const stored = state.ambiguousText;
  const current = withoutQuestionMode(state);
  if (!stored) return reask(current);
  const reading =
    fixedQuestion(stored) ??
    (await interpretQuestion(current, stored, tools)) ??
    KNOWLEDGE_QUESTION;
  const answered = await routeIntent(current, reading, stored, tools);
  return answered ?? reask(current);
}

async function readNewAddress(
  state: OrderState,
  raw: string,
  tools: FlowTools,
): Promise<StepResult> {
  if (CEP_PATTERN.test(raw)) {
    let fromCep: AddressDraft | null;
    try {
      fromCep = await tools.addressFromCep(raw.replace(/\D/g, ''));
    } catch (error) {
      if (error instanceof ToolError) return { state, replies: [text(msg.cepLookupUnavailable)] };
      throw error;
    }
    if (!fromCep) return { state, replies: [text(msg.cepNotFound)] };
    return continueDraft(state, fromCep, tools);
  }

  const fromText = await tools.addressFromText(raw);
  if (!fromText) return { state, replies: [text(msg.didNotUnderstandAddress)] };
  return continueDraft(state, fromText, tools);
}

const handleAskNewAddress: HandleFn = async (state, input, tools) => {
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

function splitNumber(value: string): { number: string; complement: string } | null {
  if (UNIT_LABEL.test(value)) return null;
  const bare = value.replace(NUMBER_PREFIX, '').replace(NUMBER_LABEL, '');
  if (CEP_PATTERN.test(bare) || PHONE_PATTERN.test(bare)) return null;
  const match = NUMBER_PATTERN.exec(bare);
  if (!match) return null;
  const complement = match[2].trim();
  return { number: match[1], complement: WORD_PATTERN.test(complement) ? complement : '' };
}

function unitOnly(state: OrderState, draft: AddressDraft, raw: string): StepResult | null {
  const value = raw.trim();
  if (!UNIT_LABEL.test(value)) return null;
  const unit = value.replace(/\s+/g, ' ');
  const complement = [draft.complement, unit].filter(Boolean).join(', ');
  return {
    state: {
      ...state,
      step: 'askAddressField',
      missingField: 'number',
      draftAddress: { ...draft, complement },
    },
    replies: [text(msg.askNumberAfterUnit(unit))],
  };
}

function applyField(draft: AddressDraft, field: AddressField, raw: string): AddressDraft | null {
  const value = raw.trim();
  if (!value) return null;
  if (field !== 'number') return { ...draft, [field]: value };
  if (NO_NUMBER_PATTERN.test(value)) return { ...draft, number: 'S/N' };
  const split = splitNumber(value);
  if (!split) return null;
  const complement = [draft.complement, split.complement].filter(Boolean).join(', ');
  return { ...draft, number: split.number, ...(complement ? { complement } : {}) };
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

const handleAskAddressField: HandleFn = async (state, input, tools) => {
  const draft = state.draftAddress ?? {};
  const field = state.missingField ?? missingFieldOf(draft);
  const current = withoutQuestionMode(state);
  const choice = choiceOf(input, 'ambiguous');
  if (!field) {
    if (choice === 'question')
      return answerStoredQuestion(state, tools, next => confirmAddress(next, tools));
    if (choice === 'address' && state.ambiguousText) {
      const complement = [draft.complement, state.ambiguousText].filter(Boolean).join(', ');
      return confirmAddress({ ...current, draftAddress: { ...draft, complement } }, tools);
    }
    return confirmAddress(current, tools);
  }
  if (choice === 'question')
    return answerStoredQuestion(state, tools, next => askField(next, field));
  const raw = choice === 'address' ? (state.ambiguousText ?? null) : textOf(input);
  if (raw === null) return askField(current, field);
  const unit = field === 'number' ? unitOnly(current, draft, raw) : null;
  if (unit) return unit;
  if (choice !== 'address') {
    const fixed = fixedQuestion(raw);
    if (field === 'number' && !fixed) {
      const withQuestion = await numberWithQuestion(state, draft, raw, tools);
      if (withQuestion) return withQuestion;
    }
    const number = field === 'number' && !fixed ? applyField(draft, field, raw) : null;
    if (number) return continueDraft(current, number, tools);
    const question = await questionInAddress(state, raw, tools);
    if (question) return question;
  }
  const updated = applyField(draft, field, raw);
  if (!updated) return askField(current, field);
  return continueDraft(current, updated, tools);
};

async function markNewCustomerVerified(
  phone: string,
  customerId: number | undefined,
  tools: FlowTools,
): Promise<void> {
  if (customerId === undefined) return;
  try {
    await tools.markVerified(phone, customerId);
  } catch (error) {
    if (!(error instanceof ToolError)) throw error;
  }
}

async function registerRejected(
  state: OrderState,
  phone: string,
  tools: FlowTools,
): Promise<StepResult> {
  const attempts = (state.registerAttempts ?? 0) + 1;
  if (attempts > 1) {
    return identityHandoff(state, phone, tools, {
      state: null,
      summary: {
        stepLabel: STEP_LABELS.confirmAddress,
        identityConfirmed: false,
        newCustomer: true,
      },
    });
  }
  return {
    state: { ...state, step: 'confirmAddress', registerAttempts: attempts },
    replies: [
      buttons(msg.registerFailed, [{ id: 'register:fix', title: msg.fixData }, handoffButton()]),
    ],
  };
}

async function registeredBefore(
  state: OrderState,
  phone: string,
  tools: FlowTools,
): Promise<OrderState['customer'] | null> {
  const cpf = onlyDigits(state.customer.cpf ?? '');
  if (!state.registerPending || !cpf) return null;
  const matches = (await tools.findCustomers(phone)).filter(candidate => candidate.cpf === cpf);
  if (matches.length !== 1) return null;
  return { id: matches[0].id, name: state.customer.name, tagId: matches[0].tagId };
}

function wantsToFixData(state: OrderState, input: FlowInput, raw: string | null): boolean {
  if (state.customer.id !== undefined || state.registerAttempts === undefined) return false;
  if (choiceOf(input, 'register') === 'fix') return true;
  return raw !== null && /\bcorrig/.test(normalizeText(raw));
}

const handleConfirmAddress: HandleFn = async (state, input, tools) => {
  const raw = textOf(input);
  if (
    raw !== null &&
    /\bcorrig/.test(normalizeText(raw)) &&
    /\bendereco/.test(normalizeText(raw))
  ) {
    return askNewAddress(withoutDraft(state), tools);
  }
  if (wantsToFixData(state, input, raw)) {
    const { registerPending: _pending, ...rest } = state;
    return { state: { ...rest, step: 'askName', customer: {} }, replies: [text(msg.askName)] };
  }
  const choice = choiceOf(input, 'address');
  if (choice === 'retype') return askNewAddress(withoutDraft(state), tools);
  if (raw !== null) {
    const answer = yesNo(raw);
    if (answer === 'no' || /\bcorrig|\bdigit/.test(normalizeText(raw))) {
      return askNewAddress(withoutDraft(state), tools);
    }
    if (answer !== 'yes' || !state.draftAddress) return freeText(state, raw, tools);
  } else if (choice !== 'ok' || !state.draftAddress) {
    return confirmAddress(state, tools);
  }

  const address = state.draftAddress as Address;
  let customer = state.customer;
  if (customer.id === undefined) {
    try {
      const created = await tools.createCustomer({
        phone: input.phone,
        name: customer.name ?? '',
        cpf: customer.cpf ?? '',
        address,
      });
      customer = { id: created.id, name: customer.name, tagId: created.tagId };
    } catch (error) {
      const cause = error instanceof ToolError ? error.cause : error;
      if (cause instanceof CustomerRejectedError) {
        return registerRejected(state, input.phone, tools);
      }
      if (!(cause instanceof CpfTakenError)) {
        if (!(error instanceof ToolError)) throw error;
        throw new ToolError(cause, { state: { ...state, registerPending: true } });
      }
      const found = await registeredBefore(state, input.phone, tools);
      if (!found) {
        return identityHandoff(state, input.phone, tools, { state: null, summary: null });
      }
      customer = found;
    }
    await markNewCustomerVerified(input.phone, customer.id, tools);
  }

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
