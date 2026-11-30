import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CACHE_BEHAVIORS } from '../../../../support/infra/cache/testing/cache-behaviors';
import { createFakeCache } from '../../../../support/infra/cache/testing/fake-cache';
import { createManualClock } from '../../../../support/infra/cache/testing/fake-clock';

afterEach(() => {
  vi.useRealTimers();
});

describe('createFakeCache', () => {
  describe('mesmo comportamento do RedisService', () => {
    it.each(CACHE_BEHAVIORS)('$name', async ({ run }) => {
      const cache = createFakeCache({ clock: createManualClock() });

      await run({
        cache,
        prefix: 'teste',
        ttlOf: async key => cache.ttl({ prefix: 'teste', key }),
      });
    });
  });

  describe('expiração pelo relógio injetado', () => {
    it('a chave vale até o último milissegundo do prazo e some no instante em que ele vence', async () => {
      const clock = createManualClock();
      const cache = createFakeCache({ clock });
      await cache.set({ prefix: 'p', key: 'k', value: 1, ttl: 900 });

      await cache.advance(899_999);
      await expect(cache.get({ prefix: 'p', key: 'k' })).resolves.toBe(1);
      expect(await cache.ttl({ prefix: 'p', key: 'k' })).toBe(1);

      await cache.advance(1);
      await expect(cache.get({ prefix: 'p', key: 'k' })).resolves.toBeNull();
      await expect(cache.exists({ prefix: 'p', key: 'k' })).resolves.toBe(false);
      expect(await cache.ttl({ prefix: 'p', key: 'k' })).toBe(-2);
    });

    it('chave sem prazo não expira', async () => {
      const cache = createFakeCache({ clock: createManualClock() });
      await cache.set({ prefix: 'p', key: 'k', value: 1 });

      await cache.advance(10 * 365 * 86_400_000);

      await expect(cache.get({ prefix: 'p', key: 'k' })).resolves.toBe(1);
    });

    it('setIfAbsent volta a gravar depois que a chave expira', async () => {
      const cache = createFakeCache({ clock: createManualClock() });
      const params = { prefix: 'lock', key: '55', ttl: 120 };
      await expect(cache.setIfAbsent({ ...params, value: 'a' })).resolves.toBe(true);
      await cache.advance(119_000);
      await expect(cache.setIfAbsent({ ...params, value: 'b' })).resolves.toBe(false);

      await cache.advance(1_000);

      await expect(cache.setIfAbsent({ ...params, value: 'b' })).resolves.toBe(true);
      await expect(cache.get({ prefix: 'lock', key: '55' })).resolves.toBe('b');
    });

    it('deleteIfEquals do dono antigo não apaga a chave do novo dono', async () => {
      const cache = createFakeCache({ clock: createManualClock() });
      const params = { prefix: 'lock', key: '55', ttl: 120 };
      await cache.setIfAbsent({ ...params, value: 'antigo' });
      await cache.advance(120_000);
      await cache.setIfAbsent({ ...params, value: 'novo' });

      await expect(cache.deleteIfEquals({ ...params, value: 'antigo' })).resolves.toBe(false);
      await expect(cache.get({ prefix: 'lock', key: '55' })).resolves.toBe('novo');
    });

    it('setKeepTtl mantém o prazo original e não cria a chave que já expirou', async () => {
      const cache = createFakeCache({ clock: createManualClock() });
      await cache.set({ prefix: 'order', key: '55', value: { step: 1 }, ttl: 900 });
      await cache.advance(600_000);

      await cache.setKeepTtl({ prefix: 'order', key: '55', value: { step: 2 } });
      expect(await cache.ttl({ prefix: 'order', key: '55' })).toBe(300);

      await cache.advance(300_000);
      await cache.setKeepTtl({ prefix: 'order', key: '55', value: { step: 3 } });
      await expect(cache.exists({ prefix: 'order', key: '55' })).resolves.toBe(false);
    });

    it('increment recomeça do 1 depois que o contador expira', async () => {
      const cache = createFakeCache({ clock: createManualClock() });
      const params = { prefix: 'cpf', key: '55', ttl: 3_600 };
      await cache.increment(params);
      await cache.advance(1_000_000);
      await expect(cache.increment(params)).resolves.toBe(2);

      await cache.advance(3_600_000);

      await expect(cache.increment(params)).resolves.toBe(1);
    });

    it('clear e scanKeys ignoram chaves expiradas', async () => {
      const cache = createFakeCache({ clock: createManualClock() });
      await cache.set({ prefix: 'p', key: 'velha', value: 1, ttl: 10 });
      await cache.set({ prefix: 'p', key: 'nova', value: 1, ttl: 100 });

      await cache.advance(10_000);

      await expect(cache.scanKeys('p')).resolves.toEqual(['p:nova']);
    });

    it('withPrefix aplica o prefixo e a expiração', async () => {
      const cache = createFakeCache({ clock: createManualClock() });
      const scoped = cache.withPrefix('p');
      await scoped.set({ prefix: 'ignorado', key: 'k', value: 1, ttl: 5 });

      await expect(cache.get({ prefix: 'p', key: 'k' })).resolves.toBe(1);
      await cache.advance(5_000);
      await expect(scoped.exists({ prefix: 'p', key: 'k' })).resolves.toBe(false);
    });
  });

  describe('com os timers falsos do Vitest', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });

    it('lê o Date.now e avança junto com advanceTimersByTime', async () => {
      const cache = createFakeCache();
      await cache.set({ prefix: 'p', key: 'k', value: 1, ttl: 60 });

      await vi.advanceTimersByTimeAsync(59_999);
      await expect(cache.exists({ prefix: 'p', key: 'k' })).resolves.toBe(true);
      await vi.advanceTimersByTimeAsync(1);
      await expect(cache.exists({ prefix: 'p', key: 'k' })).resolves.toBe(false);
    });

    it('advance move os timers falsos e o relógio do cache ao mesmo tempo', async () => {
      const cache = createFakeCache();
      const fired = vi.fn();
      setTimeout(fired, 1_000);
      await cache.set({ prefix: 'p', key: 'k', value: 1, ttl: 2 });

      await cache.advance(1_000);
      expect(fired).toHaveBeenCalledOnce();
      await expect(cache.exists({ prefix: 'p', key: 'k' })).resolves.toBe(true);
      await cache.advance(1_000);
      await expect(cache.exists({ prefix: 'p', key: 'k' })).resolves.toBe(false);
    });
  });
});
