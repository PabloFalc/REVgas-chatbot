import type { PinoLogger } from 'nestjs-pino';
import type { BotEventsRepository } from 'src/modules/metrics/bot-events.repository';
import type { SaleAttemptsRepository } from 'src/modules/order/sale-attempts/sale-attempts.repository';
import {
  SaleAttemptsSweeper,
  SWEEP_DELAY_MS,
  SWEEP_INTERVAL_MS,
} from 'src/modules/order/sale-attempts/sale-attempts.sweeper';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const envMock = vi.hoisted(() => ({ SCHEDULERS_ENABLED: true }));
vi.mock('src/config/env', () => ({ env: envMock }));

const build = () => {
  const sweepStale = vi.fn(
    async (
      _errorKind: 'restart' | 'stale',
    ): Promise<{ cycleId: string; isSimulated: boolean }[]> => [],
  );
  const record = vi.fn();
  const logger = {
    setContext: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  } as unknown as PinoLogger;
  const sweeper = new SaleAttemptsSweeper(
    { sweepStale } as unknown as SaleAttemptsRepository,
    { record } as unknown as BotEventsRepository,
    logger,
  );
  return { sweeper, sweepStale, record, logger };
};

describe('SaleAttemptsSweeper', () => {
  beforeEach(() => {
    envMock.SCHEDULERS_ENABLED = true;
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('varre 60 s depois do boot como restart', async () => {
    const { sweeper, sweepStale } = build();

    sweeper.onApplicationBootstrap();
    await vi.advanceTimersByTimeAsync(SWEEP_DELAY_MS - 1);
    expect(sweepStale).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(sweepStale.mock.calls).toEqual([['restart']]);
    expect(SWEEP_DELAY_MS).toBe(60_000);
    sweeper.onModuleDestroy();
  });

  it('varre de novo a cada intervalo e para no destroy', async () => {
    const { sweeper, sweepStale, record } = build();
    sweepStale.mockResolvedValue([{ cycleId: 'ciclo-1', isSimulated: false }]);

    sweeper.onApplicationBootstrap();
    await vi.advanceTimersByTimeAsync(SWEEP_INTERVAL_MS * 2);

    expect(SWEEP_INTERVAL_MS).toBe(300_000);
    expect(sweepStale.mock.calls).toEqual([['restart'], ['stale'], ['stale']]);
    expect(record).toHaveBeenCalledTimes(3);

    sweeper.onModuleDestroy();
    await vi.advanceTimersByTimeAsync(SWEEP_INTERVAL_MS * 3);
    expect(sweepStale).toHaveBeenCalledTimes(3);
  });

  it('não varre quando o módulo é destruído antes do prazo', async () => {
    const { sweeper, sweepStale } = build();

    sweeper.onApplicationBootstrap();
    sweeper.onModuleDestroy();
    await vi.advanceTimersByTimeAsync(SWEEP_INTERVAL_MS);

    expect(sweepStale).not.toHaveBeenCalled();
  });

  it('não agenda a varredura com SCHEDULERS_ENABLED desligado', async () => {
    envMock.SCHEDULERS_ENABLED = false;
    const { sweeper, sweepStale } = build();

    sweeper.onApplicationBootstrap();
    await vi.advanceTimersByTimeAsync(SWEEP_INTERVAL_MS);

    expect(sweepStale).not.toHaveBeenCalled();
  });

  it('emite um evento e um aviso por tentativa marcada, sem dado pessoal', async () => {
    const { sweeper, sweepStale, record, logger } = build();
    sweepStale.mockResolvedValueOnce([
      { cycleId: 'ciclo-1', isSimulated: true },
      { cycleId: 'ciclo-2', isSimulated: false },
    ]);

    await sweeper.sweep();

    expect(record.mock.calls).toEqual([
      [{ name: 'sale_outcome_unknown', cycleId: 'ciclo-1', reason: 'other', isSimulated: true }],
      [{ name: 'sale_outcome_unknown', cycleId: 'ciclo-2', reason: 'other', isSimulated: false }],
    ]);
    expect(logger.warn).toHaveBeenCalledTimes(2);
    expect(logger.warn).toHaveBeenCalledWith(
      {
        component: 'sale_attempt',
        event: 'sale_attempt_swept',
        cycleId: 'ciclo-1',
        erpSaleId: null,
      },
      expect.any(String),
    );
  });

  it('engole a falha do repositório e loga só o nome do erro', async () => {
    const { sweeper, sweepStale, record, logger } = build();
    sweepStale.mockRejectedValueOnce(new Error('senha do banco no texto do driver'));

    await expect(sweeper.sweep()).resolves.toBeUndefined();

    expect(record).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledOnce();
    expect(JSON.stringify(vi.mocked(logger.error).mock.calls)).not.toContain('senha');
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'sale_attempt_sweep_failed', error: 'Error' }),
      expect.any(String),
    );
  });
});
