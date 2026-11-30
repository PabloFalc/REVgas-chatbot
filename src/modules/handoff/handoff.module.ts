import { Module } from '@nestjs/common';
import { env } from 'src/config/env';
import { CacheModule } from 'src/infra/cache/cache.module';
import { ChatwootModule } from 'src/integrations/chatwoot/chatwoot.module';
import { MetricsModule } from 'src/modules/metrics/metrics.module';
import { parseServiceHours } from 'src/utils/time/service-hours';
import { DeskGateway } from './desk/desk.gateway';
import { DeskMirrorService } from './desk/desk-mirror.service';
import { DeskNoticesService } from './desk/desk-notices.service';
import { HandoffRepository } from './handoff.repository';
import { HandoffService } from './handoff.service';
import { HANDOFF_CLOCK, SERVICE_HOURS } from './handoff.tokens';
import { HandoffActiveStateService } from './lifecycle/handoff-active-state.service';
import { QueueSnapshotScheduler } from './queue-snapshot.scheduler';

@Module({
  imports: [CacheModule, ChatwootModule, MetricsModule],
  providers: [
    HandoffService,
    HandoffRepository,
    DeskGateway,
    DeskMirrorService,
    DeskNoticesService,
    HandoffActiveStateService,
    QueueSnapshotScheduler,
    { provide: HANDOFF_CLOCK, useValue: { now: () => new Date() } },
    { provide: SERVICE_HOURS, useFactory: () => parseServiceHours(env.SERVICE_HOURS ?? '') },
  ],
  exports: [HandoffService, DeskMirrorService],
})
export class HandoffModule {}
