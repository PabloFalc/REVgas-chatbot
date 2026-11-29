import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { PinoLogger } from 'nestjs-pino';
import { env } from 'src/config/env';
import { DRIZZLE } from 'src/infra/database/drizzle-client';
import type * as schema from 'src/infra/database/schemas';
import { botEvents } from 'src/infra/database/schemas/metrics/bot-events.table';
import { resolveRevgasConfig } from 'src/integrations/revgas/shared/revgas.config';
import { errorName } from 'src/utils/error-name';
import type { MetricEvent } from './contracts/metrics.types';

@Injectable()
export class BotEventsRepository {
  private readonly isSimulated = resolveRevgasConfig(env).mode !== 'live';

  constructor(
    @Inject(DRIZZLE) private readonly db: NodePgDatabase<typeof schema>,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(BotEventsRepository.name);
  }

  record(event: MetricEvent): void {
    if (!env.METRICS_ENABLED) return;
    try {
      void this.db
        .insert(botEvents)
        .values({ ...event, isSimulated: this.isSimulated, occurredAt: new Date() })
        .catch((error: unknown) => this.warn(error));
    } catch (error) {
      this.warn(error);
    }
  }

  async prune(): Promise<void> {
    if (!env.METRICS_ENABLED) return;
    await this.db
      .delete(botEvents)
      .where(
        sql`${botEvents.occurredAt} < now() - make_interval(days => ${env.METRICS_RETENTION_DAYS})`,
      );
  }

  private warn(error: unknown): void {
    this.logger.warn({ error: errorName(error) }, 'Falha ao gravar métrica');
  }
}
