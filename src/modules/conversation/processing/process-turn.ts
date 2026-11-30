import type { ConversationRoute } from '../delivery/sale-notice';
import { errorInfo } from '../error-info';
import type { OrderState } from '../flow/flow.types';
import { detectEmergency } from '../flow/human-handoff/emergency';
import { msg } from '../flow/messages/messages';
import { text } from '../flow/messages/replies';
import { agentTurn } from './agent-turn';
import { botTurn } from './bot-turn';
import { toDeskInbound } from './incoming';
import { resumeFromQueue } from './queue';
import type { TurnDeps, TurnInput } from './turn';

export async function processTurn(
  deps: TurnDeps,
  incoming: TurnInput['incoming'],
  startedAt: number,
  log: object,
): Promise<void> {
  const phone = incoming.from;
  const inbound = toDeskInbound(incoming.content);
  const context = await loadContext(deps, phone, log);
  if (context === null) {
    await deps.sender.sendAll(phone, [text(msg.unavailable)], log);
    return;
  }
  const urgent = inbound.type === 'text' && detectEmergency(inbound.text);
  const deferNotice = urgent && context.route !== 'agent';
  const saleNotice = deferNotice ? [] : await deps.settleSaleNotice(phone, context.route, log);
  if (context.route === 'agent') {
    await agentTurn({
      deps,
      phone,
      inbound,
      emergency: urgent,
      log,
    });
    return;
  }
  const input: TurnInput = { incoming, inbound, saleNotice, deferNotice, startedAt };
  if (context.route === 'bot') {
    await botTurn({
      deps,
      input,
      turn: incoming,
      before: context.before,
      confirmation: [],
      log,
    });
    return;
  }
  const resumed = await resumeFromQueue(deps, input, log);
  if (resumed === null) return;
  await botTurn({
    deps,
    input,
    turn: resumed.turn,
    before: resumed.before,
    confirmation: [text(msg.leftQueue)],
    log,
  });
}

async function loadContext(
  deps: TurnDeps,
  phone: string,
  log: object,
): Promise<{ route: ConversationRoute; before: OrderState | null } | null> {
  try {
    const route = await deps.handoff.routeFor(phone);
    const before = route === 'bot' ? await deps.conversations.loadOrder(phone) : null;
    return { route, before };
  } catch (error) {
    deps.logger.error({ ...log, error: errorInfo(error) }, 'Falha ao ler o estado da conversa');
    return null;
  }
}
