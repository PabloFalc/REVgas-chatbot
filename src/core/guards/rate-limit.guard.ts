import { ThrottlerStorageRedisService } from '@nest-lab/throttler-storage-redis';
import { type ExecutionContext, Injectable } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, type ThrottlerLimitDetail, ThrottlerModule } from '@nestjs/throttler';
import type Redis from 'ioredis';
import { env } from 'src/config/env';
import { CacheModule } from 'src/infra/cache/cache.module';
import { REDIS } from 'src/infra/cache/redis.client';
import { ThrottlerError } from '../errors/throttler.error';

@Injectable()
class RateLimitGuard extends ThrottlerGuard {
  protected override throwThrottlingException(
    _context: ExecutionContext,
    details: ThrottlerLimitDetail,
  ): Promise<void> {
    throw new ThrottlerError(details.timeToBlockExpire);
  }
}

const rateLimit = {
  provide: APP_GUARD,
  useClass: RateLimitGuard,
};

const throttler = ThrottlerModule.forRootAsync({
  imports: [CacheModule],
  inject: [REDIS],
  useFactory: (redis: Redis) => ({
    throttlers: [
      {
        name: 'default',
        ttl: 60_000,
        limit: env.RATE_LIMIT_ENABLED ? 50 : 9999,
        blockDuration: 60_000,
      },
    ],
    storage: new ThrottlerStorageRedisService(redis),
  }),
});

export { HEALTH_THROTTLE, WEBHOOK_THROTTLE } from './rate-limit.constants';
export { RateLimitGuard, rateLimit, throttler };
