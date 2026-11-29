import { Inject, Injectable } from '@nestjs/common';
import { env } from '../../../config/env';
import type { IHealthChecks } from '../contracts/health.interface';
import type { HealthCheckResult } from '../schemas/health.schemas';
import { HealthRegistryService } from './registry.service';

@Injectable()
export class MemoryHealthService implements IHealthChecks {
  readonly name: string = 'Memory';

  constructor(@Inject(HealthRegistryService) private readonly registry: HealthRegistryService) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  check(): HealthCheckResult {
    const start = Date.now();

    try {
      const memory = process.memoryUsage();

      const usage = Math.max(
        memory.heapUsed / env.PRESSURE_MAX_HEAP_BYTES,
        memory.rss / env.PRESSURE_MAX_RSS_BYTES,
      );

      let status: 'ok' | 'warning' | 'error';

      if (usage < 0.7) {
        status = 'ok';
      } else if (usage <= 0.9) {
        status = 'warning';
      } else {
        status = 'error';
      }

      return {
        status,
        responseTime: Date.now() - start,
        details: {
          heapUsed: memory.heapUsed,
          rss: memory.rss,
          maxHeapBytes: env.PRESSURE_MAX_HEAP_BYTES,
          maxRssBytes: env.PRESSURE_MAX_RSS_BYTES,
          usage: Number((usage * 100).toFixed(2)),
        },
      };
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'memory check failed';

      return {
        status: 'error',
        responseTime: Date.now() - start,
        error: message,
      };
    }
  }
}
