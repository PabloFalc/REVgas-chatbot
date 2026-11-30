import type Redis from 'ioredis';
import { RedisHealthService } from 'src/infra/cache/redis.health';
import type { HealthRegistryService } from 'src/infra/health/services/registry.service';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

function build(redis: Partial<Record<'set' | 'get', ReturnType<typeof vi.fn>>>) {
  const registry = { register: vi.fn() };
  const service = new RedisHealthService(
    redis as unknown as Redis,
    registry as unknown as HealthRegistryService,
  );
  return { service, registry };
}

describe('RedisHealthService', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('registra o check no registro de saúde ao iniciar o módulo', () => {
    const { service, registry } = build({});

    service.onModuleInit();

    expect(service.name).toBe('cache');
    expect(registry.register).toHaveBeenCalledWith(service);
  });

  it('fica ok quando grava e lê a chave de teste com prazo de 5 s', async () => {
    const set = vi.fn().mockResolvedValue('OK');
    const get = vi.fn().mockResolvedValue('ok');
    const { service } = build({ set, get });

    const result = await service.check();

    expect(result.status).toBe('ok');
    expect(set).toHaveBeenCalledWith(expect.stringMatching(/^health:cache:/), 'ok', 'EX', 5);
    expect(get).toHaveBeenCalledWith(set.mock.calls[0][0]);
  });

  it('dá erro quando o valor lido não confere', async () => {
    const { service } = build({
      set: vi.fn().mockResolvedValue('OK'),
      get: vi.fn().mockResolvedValue(null),
    });

    await expect(service.check()).resolves.toMatchObject({
      status: 'error',
      error: 'Redis read/write validation failed',
    });
  });

  it('dá erro com a mensagem do Redis quando a gravação falha', async () => {
    const { service } = build({ set: vi.fn().mockRejectedValue(new Error('ECONNREFUSED')) });

    await expect(service.check()).resolves.toMatchObject({
      status: 'error',
      error: 'ECONNREFUSED',
    });
  });

  it('usa a mensagem padrão quando a falha não é um Error', async () => {
    const { service } = build({ set: vi.fn().mockRejectedValue('quebrou') });

    await expect(service.check()).resolves.toMatchObject({
      status: 'error',
      error: 'Redis health check failed',
    });
  });

  it('dá erro de timeout quando o Redis não responde em 200 ms', async () => {
    const { service } = build({ set: vi.fn(() => new Promise(() => undefined)) });

    const pending = service.check();
    await vi.advanceTimersByTimeAsync(200);

    await expect(pending).resolves.toMatchObject({ status: 'error', error: 'Redis timeout' });
  });

  it('não dá timeout antes de 200 ms', async () => {
    let finish: (value: string) => void = () => undefined;
    const set = vi.fn(() => new Promise<string>(resolve => (finish = resolve)));
    const { service } = build({ set, get: vi.fn().mockResolvedValue('ok') });

    const pending = service.check();
    await vi.advanceTimersByTimeAsync(199);
    finish('OK');

    await expect(pending).resolves.toMatchObject({ status: 'ok' });
  });
});
