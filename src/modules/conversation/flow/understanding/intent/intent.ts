import type {
  Interpretation,
  InterpretationTopic,
} from 'src/modules/assistant/contracts/assistant.types';
import type { Reply, ReplyOption } from '../../../contracts/conversation.types';
import type { FlowRoute } from '../../../contracts/flow-route';
import type { FlowTools, OrderState, StepResult } from '../../flow.types';
import { orderStatus } from '../../global-commands/order-status';
import {
  handoffButton,
  offer,
  orderStartButton,
  resumeOrderButton,
} from '../../human-handoff/handoff';
import { msg } from '../../messages/messages';
import { BUTTONS_BODY_LIMIT, buttons, text } from '../../messages/replies';
import { repeatQuestion } from '../../routing/repeat-question';
import {
  type Answer,
  capabilitiesAnswer,
  hoursAnswer,
  knowledgeAnswer,
  notSold,
  offering,
  paymentsAnswer,
  plain,
  priceAnswer,
} from './intent-answers';

export const OFFENSE_AFTER = 2;

const ANSWER_ROUTES: FlowRoute[] = [
  'invite',
  'capabilities',
  'hours',
  'payments',
  'knowledge',
  'price',
  'delivery_fee',
];

const QUESTION_ROUTES: Partial<Record<InterpretationTopic, FlowRoute>> = {
  invite: 'invite',
  capabilities: 'capabilities',
  hours: 'hours',
  payments: 'payments',
};

export function intentRoute(result: Interpretation): FlowRoute {
  switch (result.intent) {
    case 'question':
      return (result.topic && QUESTION_ROUTES[result.topic]) || 'knowledge';
    case 'price':
      return result.topic === 'delivery_fee' ? 'delivery_fee' : 'price';
    case 'handoff':
      return 'offer_agent';
    case 'off_topic':
    case 'offense':
    case 'order':
    case 'order_status':
      return result.intent;
    default:
      return 'not_understood';
  }
}

export function isAnswerRoute(result: Interpretation): boolean {
  return ANSWER_ROUTES.includes(intentRoute(result));
}

async function answerFor(
  state: OrderState | null,
  result: Interpretation,
  raw: string,
  tools: FlowTools,
): Promise<Answer | null> {
  switch (intentRoute(result)) {
    case 'invite':
      return plain(msg.questionInvite);
    case 'capabilities':
      return capabilitiesAnswer(tools);
    case 'hours':
      return hoursAnswer(tools);
    case 'payments':
      return paymentsAnswer(tools);
    case 'knowledge':
      return knowledgeAnswer(raw, tools);
    case 'price':
      return priceAnswer(result, tools);
    case 'delivery_fee':
      return offering(msg.deliveryFee);
    case 'offer_agent':
      return offering(msg.offerAgent);
    case 'off_topic':
      return plain(msg.offTopicRefusal);
    case 'offense':
      return (await tools.registerOffense()) >= OFFENSE_AFTER
        ? offering(msg.offense)
        : plain(msg.offense);
    case 'order':
      return notSold(state, result, tools);
    default:
      return null;
  }
}

export async function routeIntent(
  state: OrderState | null,
  result: Interpretation,
  raw: string,
  tools: FlowTools,
): Promise<StepResult | null> {
  if (result.intent === 'order_status') return orderStatus(state, tools);
  const answer = await answerFor(state, result, raw, tools);
  if (!answer) return null;
  if (state && !isAnswerRoute(result)) {
    return repeatQuestion(state, tools, answer.offer ? offer(answer.body) : text(answer.body));
  }
  if (state) {
    const options = answer.offer ? [handoffButton(), resumeOrderButton()] : [resumeOrderButton()];
    return {
      state: { ...state, questionModeSince: tools.now().toISOString() },
      replies: answerReplies(answer.body, options, msg.afterLongAnswer),
    };
  }
  const options = answer.offer ? [handoffButton(), orderStartButton()] : [orderStartButton()];
  const prompt = answer.offer ? msg.wantAgentOrOrder : msg.wantToOrder;
  return { state: null, replies: answerReplies(answer.body, options, prompt) };
}

function answerReplies(body: string, options: ReplyOption[], prompt: string): Reply[] {
  if (body.length <= BUTTONS_BODY_LIMIT) return [buttons(body, options)];
  return [text(body), buttons(prompt, options)];
}
