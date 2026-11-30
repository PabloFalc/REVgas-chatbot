import type { PinoLogger } from 'nestjs-pino';
import type { BotEventsRepository } from 'src/modules/metrics/bot-events.repository';
import type { DeskGateway } from '../desk/desk.gateway';
import type { DeskMirrorService } from '../desk/desk-mirror.service';
import type { DeskNoticesService } from '../desk/desk-notices.service';
import type { HandoffRepository } from '../handoff.repository';
import type { HandoffClock } from '../handoff.tokens';
import type { HandoffActiveStateService } from './handoff-active-state.service';

export interface HandoffCollaborators {
  repo: HandoffRepository;
  desk: DeskGateway;
  mirror: DeskMirrorService;
  active: HandoffActiveStateService;
  notices: DeskNoticesService;
  logger: PinoLogger;
  clock: HandoffClock;
  events?: BotEventsRepository;
}
