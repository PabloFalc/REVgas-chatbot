import type { PinoLogger } from 'nestjs-pino';
import type { HandoffService } from 'src/modules/handoff/handoff.service';
import type { IncomingMessage } from '../contracts/conversation.types';
import { errorInfo } from '../error-info';
import type { OrderState } from '../flow/flow.types';
import { detectEmergency } from '../flow/human-handoff/emergency';
import {
  HANDOFF_CHOICE,
  ORDER_START_CHOICE,
  QUEUE_LEAVE_CHOICE,
  queueNotice,
} from '../flow/human-handoff/handoff';
import { asksForAgent, asksToLeaveQueue } from '../flow/human-handoff/handoff-intent';
import { msg } from '../flow/messages/messages';
import { text } from '../flow/messages/replies';
import type { TurnDeps, TurnInput } from './turn';

type Deps = { handoff: HandoffService; logger: PinoLogger };

export async function leftQueue(
  deps: Deps,
  incoming: IncomingMessage,
  log: object,
): Promise<boolean> {
  const { content } = incoming;
  const asked =
    content.type === 'choice'
      ? content.id === QUEUE_LEAVE_CHOICE
      : content.type === 'text' && asksToLeaveQueue(content.text);
  if (!asked) return false;
  try {
    const outcome = await deps.handoff.leaveQueue(incoming.from);
    if (outcome === 'left') deps.logger.info(log, 'Cliente saiu da fila de atendimento');
    return outcome === 'left';
  } catch (error) {
    deps.logger.warn({ ...log, error: errorInfo(error) }, 'Falha ao tirar o cliente da fila');
    return false;
  }
}

export async function canLeaveQueue(deps: Deps, phone: string, log: object): Promise<boolean> {
  try {
    return await deps.handoff.canLeaveQueue(phone);
  } catch (error) {
    deps.logger.warn({ ...log, error: errorInfo(error) }, 'Falha ao consultar a saída da fila');
    return false;
  }
}

export async function queueWaitingNotice(deps: Deps, phone: string, log: object): Promise<string> {
  try {
    const count = await deps.handoff.registerQueueReply(phone);
    return count > 1 ? msg.handoffQueuedAgain : msg.handoffQueued;
  } catch (error) {
    deps.logger.warn({ ...log, error: errorInfo(error) }, 'Falha ao contar respostas da fila');
    return msg.handoffQueued;
  }
}

export async function waitInQueue(deps: TurnDeps, input: TurnInput, log: object): Promise<void> {
  const { incoming, inbound, saleNotice } = input;
  const phone = incoming.from;
  const raw = inbound.type === 'text' ? inbound.text : null;
  const emergency = raw !== null && detectEmergency(raw);
  const askedAgent =
    emergency ||
    (raw !== null && asksForAgent(raw)) ||
    (incoming.content.type === 'choice' && incoming.content.id === HANDOFF_CHOICE);
  const waiting = askedAgent
    ? msg.handoffAlreadyQueued
    : await queueWaitingNotice(deps, phone, log);
  const leavable = !emergency && (await canLeaveQueue(deps, phone, log));
  const notice = leavable ? queueNotice(waiting) : text(waiting);
  const replies = [...(emergency ? [text(msg.emergency)] : []), notice];
  await deps.sender.sendAll(phone, replies, log);
  if (emergency) await deps.relay.flagEmergency(phone, log);
  const lateNotice = emergency ? await deps.settleSaleNotice(phone, 'queued', log) : [];
  await deps.relay.mirrorQueuedTurn(
    incoming,
    inbound,
    [...saleNotice, ...replies, ...lateNotice],
    log,
  );
}

export type ResumedFromQueue = { turn: IncomingMessage; before: OrderState | null };

export async function resumeFromQueue(
  deps: TurnDeps,
  input: TurnInput,
  log: object,
): Promise<ResumedFromQueue | null> {
  const { incoming } = input;
  if (!(await leftQueue(deps, incoming, log))) {
    await waitInQueue(deps, input, log);
    return null;
  }
  let before: OrderState | null;
  try {
    before = await deps.conversations.loadOrder(incoming.from);
  } catch (error) {
    deps.logger.error({ ...log, error: errorInfo(error) }, 'Falha ao ler o estado da conversa');
    await deps.sender.sendAll(incoming.from, [text(msg.leftQueue), text(msg.unavailable)], log);
    return null;
  }
  const turn = { ...incoming, content: { type: 'choice' as const, id: ORDER_START_CHOICE } };
  return { turn, before };
}
