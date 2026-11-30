import { Injectable, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { env } from 'src/config/env';
import { BotEventsRepository } from 'src/modules/metrics/bot-events.repository';
import { errorName } from 'src/utils/error-name';
import { STALE_ATTEMPT_SECONDS } from '../contracts/order.types';
import { SaleAttemptsRepository } from './sale-attempts.repository';

export const SWEEP_DELAY_MS = STALE_ATTEMPT_SECONDS * 1000;
export const SWEEP_INTERVAL_MS = 5 * 60_000;

@Injectable()
export class SaleAttemptsSweeper implements OnApplicationBootstrap, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private interval?: NodeJS.Timeout;

  constructor(
    private readonly attempts: SaleAttemptsRepository,
    private readonly events: BotEventsRepository,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(SaleAttemptsSweeper.name);
  }

  onApplicationBootstrap(): void {
    if (!env.SCHEDULERS_ENABLED) return;
    this.timer = setTimeout(() => void this.sweep('restart'), SWEEP_DELAY_MS);
    this.timer.unref();
    this.interval = setInterval(() => void this.sweep('stale'), SWEEP_INTERVAL_MS);
    this.interval.unref();
  }

  onModuleDestroy(): void {
    clearTimeout(this.timer);
    clearInterval(this.interval);
    this.timer = undefined;
    this.interval = undefined;
  }

  async sweep(errorKind: 'restart' | 'stale' = 'restart'): Promise<void> {
    try {
      const rows = await this.attempts.sweepStale(errorKind);
      for (const { cycleId, isSimulated } of rows) {
        this.events.record({ name: 'sale_outcome_unknown', cycleId, reason: 'other', isSimulated });
        this.logger.warn(
          { component: 'sale_attempt', event: 'sale_attempt_swept', cycleId, erpSaleId: null },
          errorKind === 'restart'
            ? 'Tentativa pendente marcada como incerta após reinício'
            : 'Tentativa pendente marcada como incerta pela varredura periódica',
        );
      }
    } catch (error) {
      this.logger.error(
        {
          component: 'sale_attempt',
          event: 'sale_attempt_sweep_failed',
          error: errorName(error),
        },
        'Falha ao varrer tentativas pendentes',
      );
    }
  }
}
