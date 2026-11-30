import { isValidCpf, onlyDigits, removeLongDigitRuns } from 'src/utils/personal-data/cpf';
import {
  type AskFn,
  CPF_STEPS,
  type FlowInput,
  type FlowTools,
  type HandleFn,
  type OrderState,
  type Step,
  type StepResult,
} from '../../flow.types';
import { answerOrderStatus } from '../../global-commands/order-status';
import { handoffSummary, identityHandoff } from '../../human-handoff/handoff';
import { checkCpf, type IdentifiedCustomer, resolveIdentity } from '../../identity/identity';
import { msg } from '../../messages/messages';
import { buttons, text } from '../../messages/replies';
import { nextStep } from '../../routing/next-step';
import { freeText, freeTextOr } from '../../understanding/free-text';
import { textOf } from '../../understanding/input';
import { fixedQuestion, looksLikeOrder } from '../../understanding/question/message-shape';
import { nameFromText, parseName } from './customer-name';
import { greeting, welcomeKnown } from './known-customer';

const CPF_LIKE_DIGITS = 9;

function hasCpfLikeDigits(raw: string): boolean {
  return removeLongDigitRuns(raw, CPF_LIKE_DIGITS) !== raw;
}

const OWNER_CHANGED_CHOICE = 'identity:owner-changed';
const IDENTITY_AGENT_CHOICE = 'identity:agent';

const agentOption = { id: IDENTITY_AGENT_CHOICE, title: msg.talkToAgent };
const ownerChangedOption = { id: OWNER_CHANGED_CHOICE, title: msg.ownerChanged };

function askIdentity(state: OrderState): StepResult {
  return { state: { ...state, step: 'confirmCpf', customer: {} }, replies: [text(msg.askFullCpf)] };
}

export async function start(
  input: FlowInput,
  tools: FlowTools,
  seed: Partial<OrderState> = {},
): Promise<StepResult> {
  const identity = await resolveIdentity(input.phone, tools);
  switch (identity.kind) {
    case 'new':
      return {
        state: { step: 'askName', customer: {}, ...seed },
        replies: [text(greeting(msg.welcomeNew, tools))],
      };
    case 'handoff':
      return identityHandoff(null, input.phone, tools);
    case 'verified':
      return welcomeKnown({ step: 'confirmCpf', ...seed, customer: identity.customer }, tools);
    case 'ask':
      return askIdentity({ step: 'confirmCpf', customer: {}, ...seed });
  }
}

const askName: AskFn = async state => ({
  state: { ...state, step: 'askName' },
  replies: [text(msg.askName)],
});

const askCpf: AskFn = async state => ({
  state: { ...state, step: 'askCpf' },
  replies: [text(msg.askCpf)],
});

const confirmCpf: AskFn = async state => askIdentity(state);

const handleAskName: HandleFn = async (state, input, tools) => {
  const raw = textOf(input);
  const name = parseName(raw);
  const acceptName = (valid: string) =>
    askCpf({ ...state, customer: { ...state.customer, name: valid } }, tools);
  if (raw !== null && (looksLikeOrder(raw) || raw.includes('?') || fixedQuestion(raw))) {
    return freeText(state, raw, tools, {
      whenNothingApplied: name ? () => acceptName(name) : undefined,
    });
  }
  const read = raw === null || !raw.trim() ? null : await nameFromText(raw, tools);
  if (!read) return { state, replies: [text(msg.invalidName)] };
  return acceptName(read);
};

const handleAskCpf: HandleFn = async (state, input, tools) => {
  const raw = textOf(input);
  if (raw === null || !isValidCpf(raw)) {
    if (raw !== null && hasCpfLikeDigits(raw)) return { state, replies: [text(msg.invalidCpf)] };
    return freeTextOr(state, raw, tools, msg.invalidCpf);
  }
  return nextStep({ ...state, customer: { ...state.customer, cpf: onlyDigits(raw) } }, tools);
};

function ownerChanged(state: OrderState, tools: FlowTools): Promise<StepResult> {
  tools.track({ name: 'identity_check', outcome: 'owner_changed' });
  const { cycleId, product, quantity } = state;
  const fresh: OrderState = { step: 'askName', customer: {} };
  if (cycleId !== undefined) fresh.cycleId = cycleId;
  if (product !== undefined) fresh.product = product;
  if (quantity !== undefined) fresh.quantity = quantity;
  return askName(fresh, tools);
}

function answerIdentityChoice(
  state: OrderState,
  input: FlowInput,
  tools: FlowTools,
): Promise<StepResult> | null {
  if (input.content.type !== 'choice') return null;
  if (input.content.id === OWNER_CHANGED_CHOICE) return ownerChanged(state, tools);
  if (input.content.id !== IDENTITY_AGENT_CHOICE) return null;
  return identityHandoff(state, input.phone, tools, {
    state: null,
    summary: handoffSummary(state),
    requested: true,
  });
}

async function resumeAfterVerified(
  state: OrderState,
  customer: IdentifiedCustomer,
  tools: FlowTools,
): Promise<StepResult> {
  const { pendingOrderStatus, ...rest } = state;
  const resumeStep = pendingOrderStatus?.resumeStep ?? null;
  if (pendingOrderStatus && (resumeStep === null || !CPF_STEPS.includes(resumeStep))) {
    return answerOrderStatus(state, customer.id, tools);
  }
  const welcome = await welcomeKnown({ ...rest, customer }, tools);
  if (!pendingOrderStatus) return welcome;
  const status = await answerOrderStatus(null, customer.id, tools);
  return { state: welcome.state, replies: [...status.replies, ...welcome.replies] };
}

const handleConfirmCpf: HandleFn = async (state, input, tools) => {
  const chosen = answerIdentityChoice(state, input, tools);
  if (chosen) return chosen;
  const raw = textOf(input);
  if (raw === null || !isValidCpf(raw)) {
    if (raw !== null && hasCpfLikeDigits(raw)) {
      return { state, replies: [buttons(msg.invalidCpf, [agentOption])] };
    }
    return freeTextOr(state, raw, tools, buttons(msg.askFullCpf, [agentOption]));
  }
  const result = await checkCpf(input.phone, raw, tools);
  switch (result.kind) {
    case 'verified':
      return resumeAfterVerified(state, result.customer, tools);
    case 'mismatch':
      return { state, replies: [buttons(msg.cpfMismatch, [ownerChangedOption, agentOption])] };
    case 'invalid':
      return { state, replies: [buttons(msg.invalidCpf, [agentOption])] };
    case 'new':
    case 'ask':
    case 'handoff':
      return identityHandoff(state, input.phone, tools);
  }
};

const handleAskCpfPrefix: HandleFn = async (_state, input, tools) => start(input, tools);

export const asks: Partial<Record<Step, AskFn>> = {
  askName,
  askCpf,
  askCpfPrefix: confirmCpf,
  confirmCpf,
};

export const handlers: Partial<Record<Step, HandleFn>> = {
  askName: handleAskName,
  askCpf: handleAskCpf,
  askCpfPrefix: handleAskCpfPrefix,
  confirmCpf: handleConfirmCpf,
};
