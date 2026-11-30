import { Injectable, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { env } from 'src/config/env';
import { errorName } from 'src/utils/error-name';
import { CatalogRepository } from './catalog.repository';

export const REFRESH_INTERVAL_MS = 30 * 60 * 1000;

@Injectable()
export class CatalogRefresher implements OnApplicationBootstrap, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    private readonly catalog: CatalogRepository,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(CatalogRefresher.name);
  }

  onApplicationBootstrap(): void {
    if (!env.SCHEDULERS_ENABLED) return;
    void this.tick();
    this.timer = setInterval(() => void this.tick(), REFRESH_INTERVAL_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    const startedAt = Date.now();
    try {
      const failed = await this.catalog.refresh();
      const log = { component: 'catalog', durationMs: Date.now() - startedAt };
      if (failed.length > 0) {
        this.logger.warn({ ...log, failed }, 'Catálogo atualizado em parte');
      } else {
        this.logger.info(log, 'Catálogo atualizado');
      }
    } catch (error) {
      this.logger.error(
        { component: 'catalog', error: errorName(error) },
        'Falha ao atualizar o catálogo',
      );
    } finally {
      this.running = false;
    }
  }
}
