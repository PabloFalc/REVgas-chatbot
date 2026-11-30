import type { Interpretation } from 'src/modules/assistant/contracts/assistant.types';
import type { FlowRoute } from '../contracts/flow-route';
import { detectEmergency } from './emergency';
import { asksForAgent } from './handoff';
import { isCapabilitiesQuestion } from './understanding/capabilities';
import { intentRoute } from './understanding/intent';
import { MIN_CONFIDENCE } from './understanding/interpretation-context';
import { hasProfanity } from './understanding/profanity';
import { isQuestionInvite } from './understanding/question-invite';

export async function routeOfText(
  raw: string,
  interpret: () => Promise<Interpretation | null>,
): Promise<FlowRoute> {
  if (detectEmergency(raw)) return 'emergency';
  if (hasProfanity(raw)) return 'offense';
  if (asksForAgent(raw)) return 'transfer';
  if (isQuestionInvite(raw)) return 'invite';
  if (isCapabilitiesQuestion(raw)) return 'capabilities';
  const result = await interpret();
  if (!result || result.confidence < MIN_CONFIDENCE) return 'not_understood';
  return intentRoute(result);
}
