import type { Redis } from 'ioredis';

export async function* scanKeyPages(redis: Redis, prefix: string): AsyncGenerator<string[]> {
  let cursor = '0';
  do {
    const [next, keys] = await redis.scan(cursor, 'MATCH', `${prefix}:*`, 'COUNT', 100);
    yield keys;
    cursor = next;
  } while (cursor !== '0');
}
