import type { FlowTools, OrderState, StepResult } from '../flow.types';
import { msg } from '../messages/messages';
import { text } from '../messages/replies';
import { repeatQuestion } from './repeat-question';
import '../steps';

export const REMINDER_AFTER_MS = 600_000;
export const QUESTION_NUDGE_AFTER_MS = 150_000;

export async function reminderFor(state: OrderState, tools: FlowTools): Promise<StepResult | null> {
  const { lastInboundAt, questionModeSince } = state;
  if (state.step === 'creatingSale' || !lastInboundAt) return null;
  if (questionModeSince) {
    const quiet = tools.now().getTime() - new Date(questionModeSince).getTime();
    if (quiet < QUESTION_NUDGE_AFTER_MS) return null;
    return repeatQuestion(state, tools, text(msg.questionNudge));
  }
  if (state.remindedFor === lastInboundAt) return null;
  if (tools.now().getTime() - new Date(lastInboundAt).getTime() < REMINDER_AFTER_MS) return null;
  const result = await repeatQuestion(state, tools, text(msg.reminder));
  return {
    ...result,
    state: result.state && { ...result.state, remindedFor: lastInboundAt },
  };
}
