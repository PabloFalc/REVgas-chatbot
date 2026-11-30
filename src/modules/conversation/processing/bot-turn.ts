import type { IncomingMessage, Reply } from '../contracts/conversation.types';
import type { OrderState } from '../flow/flow.types';
import { msg } from '../flow/messages/messages';
import { text } from '../flow/messages/replies';
import { advanceOrder } from './advance-order';
import { isAckAfterSale, isExpiredChoice } from './recent-sale';
import type { TurnDeps, TurnInput } from './turn';

async function ackAfterSale(deps: TurnDeps, input: TurnInput, log: object): Promise<void> {
  const { incoming, inbound, saleNotice, startedAt } = input;
  const replies = [text(msg.saleAck)];
  await deps.sender.sendAll(incoming.from, replies, log);
  deps.events.record({ name: 'turn', durationMs: Date.now() - startedAt });
  await deps.relay.mirrorTurn(
    {
      incoming,
      inbound,
      replies: [...saleNotice, ...replies],
      before: null,
      result: { state: null, replies },
    },
    log,
  );
}

type BotTurnInput = {
  deps: TurnDeps;
  input: TurnInput;
  turn: IncomingMessage;
  before: OrderState | null;
  confirmation: Reply[];
  log: object;
};

export async function botTurn({
  deps,
  input,
  turn,
  before,
  confirmation,
  log,
}: BotTurnInput): Promise<void> {
  const { incoming, inbound, saleNotice, deferNotice, startedAt } = input;
  if (before === null && (await isAckAfterSale(deps, turn, log))) {
    await ackAfterSale(deps, input, log);
    return;
  }
  const prefix = [...confirmation];
  if (before === null && (await isExpiredChoice(deps, turn, log))) {
    prefix.push(text(msg.orderExpired));
  }
  const { result, cycleId, replies: advancedReplies } = await advanceOrder(deps, turn, before, log);
  const replies = [...prefix, ...advancedReplies];
  await deps.sender.sendAll(incoming.from, replies, log, { cycleId, saleId: result.saleId });
  const lateNotice = deferNotice ? await deps.settleSaleNotice(incoming.from, 'bot', log) : [];
  deps.events.record({
    name: 'turn',
    cycleId,
    prevStep: before?.step,
    step: result.state?.step,
    durationMs: Date.now() - startedAt,
  });
  await deps.relay.mirrorTurn(
    { incoming, inbound, replies: [...saleNotice, ...replies, ...lateNotice], before, result },
    log,
  );
}
