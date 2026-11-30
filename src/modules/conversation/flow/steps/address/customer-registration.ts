import type { Address } from 'src/modules/address/contracts/address.types';
import {
  CpfTakenError,
  CustomerRejectedError,
} from 'src/modules/customer/contracts/customer.types';
import { onlyDigits } from 'src/utils/personal-data/cpf';
import { normalizeText } from 'src/utils/text';
import {
  type FlowInput,
  type FlowTools,
  type OrderState,
  type StepResult,
  ToolError,
} from '../../flow.types';
import { handoffButton, identityHandoff, STEP_LABELS } from '../../human-handoff/handoff';
import { msg } from '../../messages/messages';
import { buttons, text } from '../../messages/replies';
import { choiceOf } from '../../understanding/input';

type Customer = OrderState['customer'];

export type Registration = { customer: Customer } | { result: StepResult };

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
): Promise<Customer | null> {
  const cpf = onlyDigits(state.customer.cpf ?? '');
  if (!state.registerPending || !cpf) return null;
  const matches = (await tools.findCustomers(phone)).filter(candidate => candidate.cpf === cpf);
  if (matches.length !== 1) return null;
  return { id: matches[0].id, name: state.customer.name, tagId: matches[0].tagId };
}

async function recoverFromFailedRegistration(
  error: unknown,
  state: OrderState,
  phone: string,
  tools: FlowTools,
): Promise<Registration> {
  const cause = error instanceof ToolError ? error.cause : error;
  if (cause instanceof CustomerRejectedError) {
    return { result: await registerRejected(state, phone, tools) };
  }
  if (!(cause instanceof CpfTakenError)) {
    if (!(error instanceof ToolError)) throw error;
    throw new ToolError(cause, { state: { ...state, registerPending: true } });
  }
  const found = await registeredBefore(state, phone, tools);
  if (!found) {
    return { result: await identityHandoff(state, phone, tools, { state: null, summary: null }) };
  }
  return { customer: found };
}

async function createCustomer(
  state: OrderState,
  phone: string,
  address: Address,
  tools: FlowTools,
): Promise<Registration> {
  const { customer } = state;
  try {
    const created = await tools.createCustomer({
      phone,
      name: customer.name ?? '',
      cpf: customer.cpf ?? '',
      address,
    });
    return { customer: { id: created.id, name: customer.name, tagId: created.tagId } };
  } catch (error) {
    return recoverFromFailedRegistration(error, state, phone, tools);
  }
}

export async function registerIfNew(
  state: OrderState,
  phone: string,
  address: Address,
  tools: FlowTools,
): Promise<Registration> {
  if (state.customer.id !== undefined) return { customer: state.customer };
  const registration = await createCustomer(state, phone, address, tools);
  if ('result' in registration) return registration;
  await markNewCustomerVerified(phone, registration.customer.id, tools);
  return registration;
}

export function wantsToFixData(state: OrderState, input: FlowInput, raw: string | null): boolean {
  if (state.customer.id !== undefined || state.registerAttempts === undefined) return false;
  if (choiceOf(input, 'register') === 'fix') return true;
  return raw !== null && /\bcorrig/.test(normalizeText(raw));
}

export function restartRegistration(state: OrderState): StepResult {
  const { registerPending: _pending, ...rest } = state;
  return { state: { ...rest, step: 'askName', customer: {} }, replies: [text(msg.askName)] };
}
