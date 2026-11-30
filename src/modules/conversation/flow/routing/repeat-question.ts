import type { Reply } from '../../contracts/conversation.types';
import type { FlowTools, OrderState, StepResult } from '../flow.types';
import { asks } from '../steps/registry';

export function withoutQuestionMode(state: OrderState): OrderState {
  const { questionModeSince: _since, ambiguousText: _text, ...rest } = state;
  return rest;
}

export async function repeatQuestion(
  state: OrderState,
  tools: FlowTools,
  first: Reply,
): Promise<StepResult> {
  const current = withoutQuestionMode(state);
  const ask = asks[current.step];
  if (!ask) return { state: current, replies: [first] };
  const asked = await ask(current, tools);
  return { state: asked.state, replies: [first, ...asked.replies] };
}
