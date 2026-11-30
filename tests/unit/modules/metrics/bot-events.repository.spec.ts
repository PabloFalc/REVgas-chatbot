import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { PinoLogger } from 'nestjs-pino';
import { env } from 'src/config/env';
import type * as schema from 'src/infra/database/schemas';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BotEventsRepository } from 'src/modules/metrics/bot-events.repository';

function setup(simulated = true) {
  const values = vi.fn(() => Promise.resolve());
  const where = vi.fn(() => Promise.resolve());
  const db = { insert: vi.fn(() => ({ values })), delete: vi.fn(() => ({ where })) };
  const logger = { setContext: vi.fn(), warn: vi.fn() };
  const repository = new BotEventsRepository(
    db as unknown as NodePgDatabase<typeof schema>,
    logger as unknown as PinoLogger,
    simulated,
  );
  return { repository, db, values, where, logger };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('BotEventsRepository', () => {
  it('grava um evento com horário da aplicação', async () => {
    const { repository, values } = setup();
    expect(repository.record({ name: 'turn', durationMs: 12 })).toBeUndefined();
    expect(values).toHaveBeenCalledWith({
      name: 'turn',
      durationMs: 12,
      isSimulated: true,
      occurredAt: expect.any(Date),
    });
  });

  it('grava o handoff_id e a duração dos eventos do ciclo humano', () => {
    const { repository, values } = setup();
    const handoffId = '0b6f6c1e-2d1c-4e53-9a43-5b1f1f3e7a10';
    repository.record({ name: 'handoff_resolved', handoffId, durationMs: 600_000 });
    expect(values).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'handoff_resolved', handoffId, durationMs: 600_000 }),
    );
  });

  it('grava o modo efetivo da venda em cada evento', () => {
    for (const isSimulated of [true, false]) {
      const { repository, values } = setup(isSimulated);
      repository.record({ name: 'order_cancelled' });
      expect(values).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ isSimulated }));
    }
  });

  it('grava o segmento de purchase_started na coluna reason sem dado pessoal', () => {
    const { repository, values } = setup();
    const cycleId = '6f1c1b0e-2d3c-4f4a-8a55-0d2f7a9b1c11';
    repository.record({ name: 'purchase_started', cycleId, reason: 'recurring' });
    expect(values).toHaveBeenCalledExactlyOnceWith({
      name: 'purchase_started',
      cycleId,
      reason: 'recurring',
      isSimulated: true,
      occurredAt: expect.any(Date),
    });
  });

  it('isola rejeição do insert sem registrar dados', async () => {
    const { repository, values, logger } = setup();
    values.mockRejectedValueOnce(new Error('dado privado'));
    expect(repository.record({ name: 'turn', durationMs: 12 })).toBeUndefined();
    await Promise.resolve();
    expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
      { error: 'Error' },
      'Falha ao gravar métrica',
    );
  });

  it('isola exceção síncrona do insert', () => {
    const { repository, db, logger } = setup();
    db.insert.mockImplementationOnce(() => {
      throw new Error('dado privado');
    });
    expect(() => repository.record({ name: 'turn', durationMs: 12 })).not.toThrow();
    expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
      { error: 'Error' },
      'Falha ao gravar métrica',
    );
  });

  it('não grava nem remove eventos quando desabilitado', async () => {
    vi.spyOn(env, 'METRICS_ENABLED', 'get').mockReturnValue(false);
    const { repository, db } = setup();
    repository.record({ name: 'turn', durationMs: 12 });
    await repository.prune();
    expect(db.insert).not.toHaveBeenCalled();
    expect(db.delete).not.toHaveBeenCalled();
  });

  it('remove eventos pela data de retenção', async () => {
    const { repository, db, where } = setup();
    await repository.prune();
    expect(db.delete).toHaveBeenCalledOnce();
    expect(where).toHaveBeenCalledOnce();
  });
});
