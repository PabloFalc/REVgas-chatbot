import 'reflect-metadata';
import { Throttle } from '@nestjs/throttler';
import { describe, expect, it } from 'vitest';

const LIMIT_KEY = 'THROTTLER:LIMITdefault';
const TTL_KEY = 'THROTTLER:TTLdefault';

describe('QE-004: ciclo de import do rate-limit.guard', () => {
  it('o método de controle decorado com HEALTH_THROTTLE recebe o limite (valida a leitura)', async () => {
    const guard = await import('src/core/guards/rate-limit.guard.js');

    class Control {
      @Throttle(guard.HEALTH_THROTTLE)
      check() {}
    }

    expect(Reflect.getMetadata(LIMIT_KEY, Control.prototype.check)).toBe(
      guard.HEALTH_THROTTLE.default.limit,
    );
  });

  it('QE-004 o HealthController sai decorado com o limite do health', async () => {
    const guard = await import('src/core/guards/rate-limit.guard.js');
    const { HealthController } = await import('src/infra/health/health.controller.js');

    const method = HealthController.prototype.check;

    expect(Reflect.getMetadata(LIMIT_KEY, method)).toBe(guard.HEALTH_THROTTLE.default.limit);
    expect(Reflect.getMetadata(TTL_KEY, method)).toBe(guard.HEALTH_THROTTLE.default.ttl);
  });
});
