import type { RedisService } from 'src/infra/cache/redis.service';
import { expect } from 'vitest';

export type CacheUnderTest = Pick<
  RedisService,
  | 'get'
  | 'set'
  | 'setIfAbsent'
  | 'exists'
  | 'delete'
  | 'deleteIfEquals'
  | 'expireIfEquals'
  | 'setKeepTtl'
  | 'increment'
  | 'scheduleAdd'
  | 'scheduleDue'
  | 'scheduleClaim'
  | 'scheduleRemove'
  | 'clear'
  | 'scanKeys'
>;

export type CacheBehaviorContext = {
  cache: CacheUnderTest;
  prefix: string;
  ttlOf(key: string): Promise<number>;
};

export type CacheBehavior = {
  name: string;
  run(context: CacheBehaviorContext): Promise<void>;
};

export const CACHE_BEHAVIORS: CacheBehavior[] = [
  {
    name: 'get devolve null para chave ausente e o valor gravado como JSON',
    async run({ cache, prefix }) {
      await expect(cache.get({ prefix, key: 'a' })).resolves.toBeNull();
      await cache.set({ prefix, key: 'a', value: { n: 1, list: ['x'] } });
      await expect(cache.get({ prefix, key: 'a' })).resolves.toEqual({ n: 1, list: ['x'] });
    },
  },
  {
    name: 'set com ttl grava o prazo em segundos e set sem ttl remove o prazo',
    async run({ cache, prefix, ttlOf }) {
      await cache.set({ prefix, key: 'a', value: 1, ttl: 900 });
      expect(await ttlOf('a')).toBe(900);

      await cache.set({ prefix, key: 'a', value: 2 });
      expect(await ttlOf('a')).toBe(-1);
      expect(await ttlOf('ausente')).toBe(-2);
    },
  },
  {
    name: 'setIfAbsent grava só quando a chave não existe e não troca o valor nem o prazo',
    async run({ cache, prefix, ttlOf }) {
      await expect(cache.setIfAbsent({ prefix, key: 'a', value: 'dono', ttl: 120 })).resolves.toBe(
        true,
      );
      await expect(cache.setIfAbsent({ prefix, key: 'a', value: 'outro', ttl: 30 })).resolves.toBe(
        false,
      );
      await expect(cache.get({ prefix, key: 'a' })).resolves.toBe('dono');
      expect(await ttlOf('a')).toBe(120);
    },
  },
  {
    name: 'exists e delete refletem a presença da chave',
    async run({ cache, prefix }) {
      await expect(cache.exists({ prefix, key: 'a' })).resolves.toBe(false);
      await cache.set({ prefix, key: 'a', value: 1 });
      await expect(cache.exists({ prefix, key: 'a' })).resolves.toBe(true);
      await cache.delete({ prefix, key: 'a' });
      await expect(cache.exists({ prefix, key: 'a' })).resolves.toBe(false);
    },
  },
  {
    name: 'deleteIfEquals apaga só quando o valor confere',
    async run({ cache, prefix }) {
      await cache.set({ prefix, key: 'lock', value: 'token-1' });

      await expect(cache.deleteIfEquals({ prefix, key: 'lock', value: 'token-2' })).resolves.toBe(
        false,
      );
      await expect(cache.get({ prefix, key: 'lock' })).resolves.toBe('token-1');
      await expect(cache.deleteIfEquals({ prefix, key: 'lock', value: 'token-1' })).resolves.toBe(
        true,
      );
      await expect(cache.deleteIfEquals({ prefix, key: 'lock', value: 'token-1' })).resolves.toBe(
        false,
      );
    },
  },
  {
    name: 'expireIfEquals renova o prazo só quando o valor confere',
    async run({ cache, prefix, ttlOf }) {
      await cache.set({ prefix, key: 'lock', value: 'token-1', ttl: 30 });

      await expect(
        cache.expireIfEquals({ prefix, key: 'lock', value: 'token-2', ttl: 120 }),
      ).resolves.toBe(false);
      expect(await ttlOf('lock')).toBe(30);
      await expect(
        cache.expireIfEquals({ prefix, key: 'lock', value: 'token-1', ttl: 120 }),
      ).resolves.toBe(true);
      expect(await ttlOf('lock')).toBe(120);
      await expect(cache.get({ prefix, key: 'lock' })).resolves.toBe('token-1');

      await expect(
        cache.expireIfEquals({ prefix, key: 'ausente', value: 'token-1', ttl: 120 }),
      ).resolves.toBe(false);
      await expect(cache.exists({ prefix, key: 'ausente' })).resolves.toBe(false);
    },
  },
  {
    name: 'setKeepTtl troca o valor sem mexer no prazo e não cria chave ausente',
    async run({ cache, prefix, ttlOf }) {
      await cache.set({ prefix, key: 'order', value: { step: 1 }, ttl: 900 });
      await cache.setKeepTtl({ prefix, key: 'order', value: { step: 2 } });

      await expect(cache.get({ prefix, key: 'order' })).resolves.toEqual({ step: 2 });
      expect(await ttlOf('order')).toBe(900);

      await cache.setKeepTtl({ prefix, key: 'ausente', value: 1 });
      await expect(cache.exists({ prefix, key: 'ausente' })).resolves.toBe(false);
    },
  },
  {
    name: 'increment conta e prende o prazo na primeira chamada',
    async run({ cache, prefix, ttlOf }) {
      await expect(cache.increment({ prefix, key: 'n', ttl: 3600 })).resolves.toBe(1);
      expect(await ttlOf('n')).toBe(3600);
      await expect(cache.increment({ prefix, key: 'n', ttl: 3600 })).resolves.toBe(2);
      await expect(cache.increment({ prefix, key: 'n', ttl: 3600 })).resolves.toBe(3);
    },
  },
  {
    name: 'increment repara o prazo de contador sem TTL',
    async run({ cache, prefix, ttlOf }) {
      await cache.set({ prefix, key: 'n', value: 5 });

      await expect(cache.increment({ prefix, key: 'n', ttl: 60 })).resolves.toBe(6);
      expect(await ttlOf('n')).toBe(60);
    },
  },
  {
    name: 'agenda devolve os vencidos em ordem, respeita o limite e o claim vale uma vez',
    async run({ cache, prefix }) {
      const set = `${prefix}:agenda`;
      await cache.scheduleAdd({ set, member: 'b', at: 2000 });
      await cache.scheduleAdd({ set, member: 'a', at: 1000 });
      await cache.scheduleAdd({ set, member: 'c', at: 9000 });

      await expect(cache.scheduleDue({ set, upTo: 5000, limit: 50 })).resolves.toEqual([
        { member: 'a', at: 1000 },
        { member: 'b', at: 2000 },
      ]);
      await expect(cache.scheduleDue({ set, upTo: 5000, limit: 1 })).resolves.toEqual([
        { member: 'a', at: 1000 },
      ]);

      await expect(cache.scheduleClaim({ set, member: 'a', at: 999 })).resolves.toBe(false);
      await expect(cache.scheduleClaim({ set, member: 'a', at: 1000 })).resolves.toBe(true);
      await expect(cache.scheduleClaim({ set, member: 'a', at: 1000 })).resolves.toBe(false);

      await cache.scheduleRemove({ set, member: 'b' });
      await expect(cache.scheduleDue({ set, upTo: 99_999, limit: 50 })).resolves.toEqual([
        { member: 'c', at: 9000 },
      ]);
    },
  },
  {
    name: 'reagendar o mesmo membro troca o horário',
    async run({ cache, prefix }) {
      const set = `${prefix}:agenda`;
      await cache.scheduleAdd({ set, member: 'a', at: 1000 });
      await cache.scheduleAdd({ set, member: 'a', at: 7000 });

      await expect(cache.scheduleDue({ set, upTo: 5000, limit: 50 })).resolves.toEqual([]);
      await expect(cache.scheduleDue({ set, upTo: 8000, limit: 50 })).resolves.toEqual([
        { member: 'a', at: 7000 },
      ]);
    },
  },
  {
    name: 'scanKeys e clear enxergam só as chaves do prefixo',
    async run({ cache, prefix }) {
      await cache.set({ prefix, key: 'a', value: 1 });
      await cache.set({ prefix, key: 'b', value: 1 });
      await cache.set({ prefix: `${prefix}-outro`, key: 'a', value: 1 });

      expect((await cache.scanKeys(prefix)).sort()).toEqual([`${prefix}:a`, `${prefix}:b`]);
      await cache.clear(prefix);
      await expect(cache.scanKeys(prefix)).resolves.toEqual([]);
      await expect(cache.exists({ prefix: `${prefix}-outro`, key: 'a' })).resolves.toBe(true);
      await cache.clear(`${prefix}-outro`);
    },
  },
];
