import type { PinoLogger } from 'nestjs-pino';
import { CatalogRefresher, REFRESH_INTERVAL_MS } from 'src/modules/catalog/catalog.refresher';
import { CACHE_TTL_SECONDS, type CatalogRepository } from 'src/modules/catalog/catalog.repository';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const envMock = vi.hoisted(() => ({ SCHEDULERS_ENABLED: true }));
vi.mock('src/config/env', () => ({ env: envMock }));

const build = () => {
  const refresh = vi.fn(async (): Promise<string[]> => []);
  const logger = {
    setContext: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  } as unknown as PinoLogger;
  const refresher = new CatalogRefresher({ refresh } as unknown as CatalogRepository, logger);
  return { refresher, refresh, logger };
};

describe('CatalogRefresher', () => {
  beforeEach(() => {
    envMock.SCHEDULERS_ENABLED = true;
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('refreshes on boot and again on every interval, before the cache expires', async () => {
    const { refresher, refresh } = build();

    refresher.onApplicationBootstrap();
    await vi.advanceTimersByTimeAsync(0);
    expect(refresh).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(REFRESH_INTERVAL_MS);
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(REFRESH_INTERVAL_MS * 3).toBeLessThan(CACHE_TTL_SECONDS * 1000);

    refresher.onModuleDestroy();
    await vi.advanceTimersByTimeAsync(REFRESH_INTERVAL_MS);
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it('does nothing when schedulers are disabled', async () => {
    envMock.SCHEDULERS_ENABLED = false;
    const { refresher, refresh } = build();

    refresher.onApplicationBootstrap();
    await vi.advanceTimersByTimeAsync(REFRESH_INTERVAL_MS);

    expect(refresh).not.toHaveBeenCalled();
  });

  it('skips a tick while the previous one is still running', async () => {
    const { refresher, refresh } = build();
    let finish: (value: string[]) => void = () => undefined;
    refresh.mockReturnValueOnce(new Promise(resolve => (finish = resolve)));

    const first = refresher.tick();
    await refresher.tick();
    finish([]);
    await first;

    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('warns with the failed keys and logs errors without throwing', async () => {
    const { refresher, refresh, logger } = build();
    refresh.mockResolvedValueOnce(['deals']);
    await refresher.tick();
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ failed: ['deals'] }),
      'Catálogo atualizado em parte',
    );

    refresh.mockRejectedValueOnce(new Error('boom'));
    await expect(refresher.tick()).resolves.toBeUndefined();
    expect(logger.error).toHaveBeenCalledOnce();
  });
});
