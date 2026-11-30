import type { Interpretation } from 'src/modules/assistant/contracts/assistant.types';
import type { FlowTools, OrderState, StepResult } from '../../flow.types';
import { msg } from '../../messages/messages';
import { buttons } from '../../messages/replies';
import { withoutQuestionMode } from '../../routing/repeat-question';
import { routeIntent } from '../../understanding/intent/intent';
import { interpretQuestion } from '../../understanding/interpretation-context';
import { fixedQuestion } from '../../understanding/question/message-shape';
import { questionSignal } from '../../understanding/question/question-signal';

const KNOWLEDGE_QUESTION: Interpretation = { intent: 'question', confidence: 1 };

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

export async function questionInAddress(
  state: OrderState,
  raw: string,
  tools: FlowTools,
): Promise<StepResult | null> {
  const fixed = fixedQuestion(raw);
  if (fixed) return routeIntent(withoutQuestionMode(state), fixed, raw, tools);
  if (state.questionModeSince || questionSignal(raw) === 'weak') return askIfQuestion(state, raw);
  return null;
}

export async function answerStoredQuestion(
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
