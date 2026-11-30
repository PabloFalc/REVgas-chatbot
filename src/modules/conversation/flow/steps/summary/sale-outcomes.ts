import type {
  HandoffOrderSummary,
  HandoffOutcome,
} from 'src/modules/handoff/contracts/handoff.types';
import {
  type AskFn,
  type FlowTools,
  type OrderState,
  type StepResult,
  ToolError,
} from '../../flow.types';
import { handoff, handoffButton, handoffSummary } from '../../human-handoff/handoff';
import { msg } from '../../messages/messages';
import { buttons, text } from '../../messages/replies';

export const saleFailed: AskFn = async state => ({
  state: { ...state, step: 'saleFailed' },
  replies: [buttons(msg.saleFailed, [{ id: 'retry:sale', title: msg.retry }, handoffButton()])],
});

function uncertainSummary(state: OrderState): HandoffOrderSummary | null {
  const summary = handoffSummary(state);
  if (!summary) return null;
  const { customerName: _customerName, address: _address, ...rest } = summary;
  return rest;
}

async function requestUncertainHandoff(
  creating: OrderState,
  tools: FlowTools,
): Promise<HandoffOutcome> {
  try {
    return await tools.requestHandoff({
      phone: tools.phone,
      reason: 'sale_uncertain',
      summary: uncertainSummary(creating),
    });
  } catch (error) {
    if (error instanceof ToolError)
      return { status: 'unavailable', open: false, nextOpening: null };
    throw error;
  }
}

export async function saleUncertain(state: OrderState, tools: FlowTools): Promise<StepResult> {
  const creating: OrderState = { ...state, step: 'creatingSale' };
  const outcome = await requestUncertainHandoff(creating, tools);
  if (outcome.status === 'unavailable') {
    return {
      state: creating,
      replies: [text(msg.saleUncertainNoAgent), text(msg.talkToStore(tools.storePhone))],
    };
  }
  const replies = [text(msg.saleUncertain)];
  if (outcome.status === 'queued' && !outcome.open) {
    replies.push(text(msg.handoffClosed(outcome.nextOpening)));
  }
  return { state: creating, replies };
}

export async function saleRejected(state: OrderState, tools: FlowTools): Promise<StepResult> {
  const result = await handoff(state, tools.phone, 'sale_rejected', tools);
  return { state: null, replies: [text(msg.saleRejected), ...result.replies] };
}
