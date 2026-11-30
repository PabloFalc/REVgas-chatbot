import type { PinoLogger } from 'nestjs-pino';
import type { DeskInbound } from 'src/modules/handoff/contracts/handoff.types';
import type { HandoffService } from 'src/modules/handoff/handoff.service';
import type { BotEventsRepository } from '../../metrics/bot-events.repository';
import type { IncomingMessage, Reply } from '../contracts/conversation.types';
import type { ReplySender } from '../delivery/reply-sender';
import type { ConversationRoute } from '../delivery/sale-notice';
import type { DeskRelay } from '../desk/desk-relay';
import type { FlowToolsService } from '../flow-tools/flow-tools';
import type { ConversationRepository } from '../state/conversation.repository';

export type TurnDeps = {
  conversations: ConversationRepository;
  flowTools: FlowToolsService;
  handoff: HandoffService;
  logger: PinoLogger;
  events: BotEventsRepository;
  sender: ReplySender;
  relay: DeskRelay;
  settleSaleNotice: (phone: string, route: ConversationRoute, log: object) => Promise<Reply[]>;
};

export type TurnInput = {
  incoming: IncomingMessage;
  inbound: DeskInbound;
  saleNotice: Reply[];
  deferNotice: boolean;
  startedAt: number;
};
