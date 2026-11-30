import type { DeskInbound } from 'src/modules/handoff/contracts/handoff.types';
import { msg } from '../flow/messages/messages';
import { text } from '../flow/messages/replies';
import type { TurnDeps } from './turn';

type AgentTurnInput = {
  deps: TurnDeps;
  phone: string;
  inbound: DeskInbound;
  emergency: boolean;
  log: object;
};

export async function agentTurn({
  deps,
  phone,
  inbound,
  emergency,
  log,
}: AgentTurnInput): Promise<void> {
  const { conversations, sender, relay } = deps;
  const claimed = emergency && (await conversations.claimEmergencyNotice(phone));
  const instructed = claimed && (await sender.sendAll(phone, [text(msg.emergency)], log));
  if (claimed && !instructed) await conversations.releaseEmergencyNotice(phone);
  await relay.forward(phone, inbound, log);
  if (instructed) await relay.mirrorBotReplies(phone, [text(msg.emergency)], log);
  if (emergency) {
    deps.events.record({ name: 'emergency', reason: 'agent_route' });
    await relay.flagEmergency(phone, log);
  }
}
