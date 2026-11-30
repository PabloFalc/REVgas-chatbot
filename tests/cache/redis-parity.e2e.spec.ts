import { randomUUID } from 'node:crypto';
import { redis } from 'src/infra/cache/redis.client';
import { RedisService } from 'src/infra/cache/redis.service';
import { CACHE_BEHAVIORS } from '../support/infra/cache/testing/cache-behaviors';

describe('RedisService contra o contrato do fake de cache (e2e)', () => {
  const client = redis();
  const logger = { setContext: () => undefined, error: () => undefined };
  const service = new RedisService(client, logger as never);
  const prefixes: string[] = [];

  afterAll(async () => {
    for (const prefix of prefixes) await service.clear(prefix);
    await client.quit();
  });

  it.each(CACHE_BEHAVIORS)('$name', async ({ run }) => {
    const prefix = `e2e:cache-parity:${randomUUID()}`;
    prefixes.push(prefix, `${prefix}-outro`);

    await run({
      cache: service,
      prefix,
      ttlOf: key => client.ttl(`${prefix}:${key}`),
    });
  });
});
