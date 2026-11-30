import type { Redis } from 'ioredis';
import type { PinoLogger } from 'nestjs-pino';
import { RedisService } from 'src/infra/cache/redis.service';
import { describe, expect, it, vi } from 'vitest';

function build(del: ReturnType<typeof vi.fn>) {
  const logger = { setContext: vi.fn(), error: vi.fn() };
  const service = new RedisService({ del } as unknown as Redis, logger as unknown as PinoLogger);
  return { service, logger };
}

describe('RedisService.delete', () => {
  it('apaga a chave com prefixo', async () => {
    const del = vi.fn().mockResolvedValue(1);
    const { service } = build(del);
    await service.delete({ prefix: 'p', key: 'k' });
    expect(del).toHaveBeenCalledWith('p:k');
  });

  it('propaga o erro do Redis', async () => {
    const del = vi.fn().mockRejectedValue(new Error('boom'));
    const { service } = build(del);
    await expect(service.delete({ prefix: 'p', key: 'k' })).rejects.toThrow('boom');
  });

  it('withPrefix expõe delete', async () => {
    const del = vi.fn().mockResolvedValue(1);
    const { service } = build(del);
    await service.withPrefix('p').delete({ prefix: 'p', key: 'k' });
    expect(del).toHaveBeenCalledWith('p:k');
  });
});

describe('RedisService get, set e exists', () => {
  function buildFailing() {
    const boom = vi.fn().mockRejectedValue(new Error('boom'));
    const logger = { setContext: vi.fn(), error: vi.fn() };
    const service = new RedisService(
      { get: boom, set: boom, setex: boom, exists: boom } as unknown as Redis,
      logger as unknown as PinoLogger,
    );
    return { service, logger };
  }

  it('propagam o erro do Redis em vez de devolver vazio', async () => {
    const { service, logger } = buildFailing();
    await expect(service.get({ prefix: 'p', key: 'k' })).rejects.toThrow('boom');
    await expect(service.set({ prefix: 'p', key: 'k', value: 1 })).rejects.toThrow('boom');
    await expect(service.set({ prefix: 'p', key: 'k', value: 1, ttl: 60 })).rejects.toThrow('boom');
    await expect(service.exists({ prefix: 'p', key: 'k' })).rejects.toThrow('boom');
    expect(logger.error).not.toHaveBeenCalled();
  });
});

describe('RedisService.deleteIfEquals', () => {
  function buildEval(evalFn: ReturnType<typeof vi.fn>) {
    const logger = { setContext: vi.fn(), error: vi.fn() };
    const service = new RedisService(
      { eval: evalFn } as unknown as Redis,
      logger as unknown as PinoLogger,
    );
    return { service, logger };
  }

  it('executa o script Lua com a chave com prefixo e o valor serializado', async () => {
    const evalFn = vi.fn().mockResolvedValue(1);
    const { service } = buildEval(evalFn);

    await expect(service.deleteIfEquals({ prefix: 'p', key: 'k', value: 'tok' })).resolves.toBe(
      true,
    );

    expect(evalFn).toHaveBeenCalledWith(
      "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end",
      1,
      'p:k',
      '"tok"',
    );
  });

  it('devolve false quando o valor não confere', async () => {
    const { service } = buildEval(vi.fn().mockResolvedValue(0));
    await expect(service.deleteIfEquals({ prefix: 'p', key: 'k', value: 'x' })).resolves.toBe(
      false,
    );
  });

  it('loga o erro do Redis e devolve false', async () => {
    const { service, logger } = buildEval(vi.fn().mockRejectedValue(new Error('boom')));
    await expect(service.deleteIfEquals({ prefix: 'p', key: 'k', value: 'x' })).resolves.toBe(
      false,
    );
    expect(logger.error).toHaveBeenCalled();
  });

  it('loga só nome e mensagem do erro, sem o comando com a chave e o valor', async () => {
    const error = Object.assign(new Error('boom'), {
      command: { name: 'eval', args: ['p:5586999990000', '"12345678909"'] },
    });
    const { service, logger } = buildEval(vi.fn().mockRejectedValue(error));

    await service.deleteIfEquals({ prefix: 'p', key: '5586999990000', value: '12345678909' });

    const [fields] = logger.error.mock.calls[0];
    expect(fields).toEqual({
      component: 'cache',
      error: { name: 'Error', message: 'boom' },
      prefix: 'p',
    });
  });
});

describe('RedisService.expireIfEquals', () => {
  function buildEval(evalFn: ReturnType<typeof vi.fn>) {
    const logger = { setContext: vi.fn(), error: vi.fn() };
    const service = new RedisService(
      { eval: evalFn } as unknown as Redis,
      logger as unknown as PinoLogger,
    );
    return { service, logger };
  }

  it('executa o script Lua com a chave com prefixo, o valor serializado e o prazo', async () => {
    const evalFn = vi.fn().mockResolvedValue(1);
    const { service } = buildEval(evalFn);

    await expect(
      service.expireIfEquals({ prefix: 'p', key: 'k', value: 'tok', ttl: 120 }),
    ).resolves.toBe(true);

    expect(evalFn).toHaveBeenCalledWith(
      "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('expire', KEYS[1], ARGV[2]) else return 0 end",
      1,
      'p:k',
      '"tok"',
      120,
    );
  });

  it('devolve false quando o valor não confere', async () => {
    const { service } = buildEval(vi.fn().mockResolvedValue(0));
    await expect(
      service.expireIfEquals({ prefix: 'p', key: 'k', value: 'x', ttl: 120 }),
    ).resolves.toBe(false);
  });

  it('propaga o erro do Redis para quem renova decidir', async () => {
    const { service } = buildEval(vi.fn().mockRejectedValue(new Error('boom')));
    await expect(
      service.expireIfEquals({ prefix: 'p', key: 'k', value: 'x', ttl: 120 }),
    ).rejects.toThrow('boom');
  });
});

describe('RedisService primitivas novas', () => {
  function buildWith(redis: Record<string, unknown>) {
    const logger = { setContext: vi.fn(), error: vi.fn() };
    return new RedisService(redis as unknown as Redis, logger as unknown as PinoLogger);
  }

  it('setKeepTtl grava com KEEPTTL e XX', async () => {
    const set = vi.fn().mockResolvedValue('OK');
    await buildWith({ set }).setKeepTtl({ prefix: 'p', key: 'k', value: { a: 1 } });
    expect(set).toHaveBeenCalledWith('p:k', '{"a":1}', 'KEEPTTL', 'XX');
  });

  it('increment executa incremento e reparo de TTL no mesmo script', async () => {
    const evalFn = vi.fn().mockResolvedValueOnce(1).mockResolvedValueOnce(2);
    const service = buildWith({ eval: evalFn });

    await expect(service.increment({ prefix: 'p', key: 'k', ttl: 3600 })).resolves.toBe(1);
    await expect(service.increment({ prefix: 'p', key: 'k', ttl: 3600 })).resolves.toBe(2);

    expect(evalFn).toHaveBeenCalledTimes(2);
    expect(evalFn).toHaveBeenCalledWith(
      "local count = redis.call('incr', KEYS[1]); if count == 1 or redis.call('ttl', KEYS[1]) == -1 then redis.call('expire', KEYS[1], ARGV[1]) end; return count",
      1,
      'p:k',
      3600,
    );
  });

  it('increment propaga falha do script', async () => {
    const evalFn = vi.fn().mockRejectedValue(new Error('boom'));
    const service = buildWith({ eval: evalFn });

    await expect(service.increment({ prefix: 'p', key: 'k', ttl: 3600 })).rejects.toThrow('boom');
  });

  it('scheduleAdd chama zadd', async () => {
    const zadd = vi.fn().mockResolvedValue(1);
    await buildWith({ zadd }).scheduleAdd({ set: 's', member: 'm', at: 1000 });
    expect(zadd).toHaveBeenCalledWith('s', 1000, 'm');
  });

  it('scheduleRemove chama zrem', async () => {
    const zrem = vi.fn().mockResolvedValue(1);
    await buildWith({ zrem }).scheduleRemove({ set: 's', member: 'm' });
    expect(zrem).toHaveBeenCalledWith('s', 'm');
  });

  it('scheduleDue converte WITHSCORES em pares', async () => {
    const zrangebyscore = vi.fn().mockResolvedValue(['5586', '1000', '5587', '2000']);
    const result = await buildWith({ zrangebyscore }).scheduleDue({
      set: 's',
      upTo: 5000,
      limit: 50,
    });
    expect(result).toEqual([
      { member: '5586', at: 1000 },
      { member: '5587', at: 2000 },
    ]);
    expect(zrangebyscore).toHaveBeenCalledWith('s', '-inf', 5000, 'WITHSCORES', 'LIMIT', 0, 50);
  });

  it('scheduleClaim devolve true só quando o eval remove', async () => {
    const evalFn = vi.fn().mockResolvedValueOnce(1).mockResolvedValueOnce(0);
    const service = buildWith({ eval: evalFn });
    await expect(service.scheduleClaim({ set: 's', member: 'm', at: 1000 })).resolves.toBe(true);
    expect(evalFn).toHaveBeenCalledWith(expect.stringContaining('zscore'), 1, 's', 'm', '1000');
    await expect(service.scheduleClaim({ set: 's', member: 'm', at: 1000 })).resolves.toBe(false);
  });
});

describe('RedisService leitura e gravação', () => {
  function buildWith(redis: Record<string, unknown>) {
    const logger = { setContext: vi.fn(), error: vi.fn(), info: vi.fn() };
    const service = new RedisService(redis as unknown as Redis, logger as unknown as PinoLogger);
    return { service, logger };
  }

  it('get devolve null quando a chave não existe e o JSON gravado quando existe', async () => {
    const get = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce('{"a":[1,2]}');
    const { service } = buildWith({ get });

    await expect(service.get({ prefix: 'p', key: 'k' })).resolves.toBeNull();
    await expect(service.get({ prefix: 'p', key: 'k' })).resolves.toEqual({ a: [1, 2] });
    expect(get).toHaveBeenCalledWith('p:k');
  });

  it('get sem prefixo usa a chave pura', async () => {
    const get = vi.fn().mockResolvedValue('1');
    const { service } = buildWith({ get });

    await service.get({ prefix: '', key: 'k' });

    expect(get).toHaveBeenCalledWith('k');
  });

  it('set com ttl usa setex e sem ttl usa set simples', async () => {
    const set = vi.fn().mockResolvedValue('OK');
    const setex = vi.fn().mockResolvedValue('OK');
    const { service } = buildWith({ set, setex });

    await service.set({ prefix: 'p', key: 'k', value: { n: 1 }, ttl: 60 });
    await service.set({ prefix: 'p', key: 'k', value: { n: 2 } });

    expect(setex).toHaveBeenCalledExactlyOnceWith('p:k', 60, '{"n":1}');
    expect(set).toHaveBeenCalledExactlyOnceWith('p:k', '{"n":2}');
  });

  it('setIfAbsent devolve true só quando o Redis responde OK, com ou sem ttl', async () => {
    const set = vi
      .fn()
      .mockResolvedValueOnce('OK')
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce('OK')
      .mockResolvedValueOnce(null);
    const { service } = buildWith({ set });

    await expect(service.setIfAbsent({ prefix: 'p', key: 'k', value: 1, ttl: 30 })).resolves.toBe(
      true,
    );
    await expect(service.setIfAbsent({ prefix: 'p', key: 'k', value: 1, ttl: 30 })).resolves.toBe(
      false,
    );
    await expect(service.setIfAbsent({ prefix: 'p', key: 'k', value: 1 })).resolves.toBe(true);
    await expect(service.setIfAbsent({ prefix: 'p', key: 'k', value: 1 })).resolves.toBe(false);

    expect(set).toHaveBeenNthCalledWith(1, 'p:k', '1', 'EX', 30, 'NX');
    expect(set).toHaveBeenNthCalledWith(3, 'p:k', '1', 'NX');
  });

  it('exists devolve true só quando o Redis conta uma chave', async () => {
    const exists = vi.fn().mockResolvedValueOnce(1).mockResolvedValueOnce(0);
    const { service } = buildWith({ exists });

    await expect(service.exists({ prefix: 'p', key: 'k' })).resolves.toBe(true);
    await expect(service.exists({ prefix: 'p', key: 'k' })).resolves.toBe(false);
  });

  it('setKeepTtl propaga o erro do Redis', async () => {
    const { service } = buildWith({ set: vi.fn().mockRejectedValue(new Error('boom')) });

    await expect(service.setKeepTtl({ prefix: 'p', key: 'k', value: 1 })).rejects.toThrow('boom');
  });

  it('scheduleDue devolve lista vazia quando nada venceu', async () => {
    const { service } = buildWith({ zrangebyscore: vi.fn().mockResolvedValue([]) });

    await expect(service.scheduleDue({ set: 's', upTo: 10, limit: 5 })).resolves.toEqual([]);
  });
});

describe('RedisService.clear e scanKeys', () => {
  function buildScan(scan: ReturnType<typeof vi.fn>, unlink = vi.fn().mockResolvedValue(1)) {
    const logger = { setContext: vi.fn(), error: vi.fn(), info: vi.fn() };
    const service = new RedisService(
      { scan, unlink } as unknown as Redis,
      logger as unknown as PinoLogger,
    );
    return { service, logger, unlink };
  }

  it('clear percorre as páginas do scan e apaga só as chaves achadas', async () => {
    const scan = vi
      .fn()
      .mockResolvedValueOnce(['7', ['p:a', 'p:b']])
      .mockResolvedValueOnce(['0', []]);
    const { service, unlink } = buildScan(scan);

    await service.clear('p');

    expect(scan).toHaveBeenNthCalledWith(1, '0', 'MATCH', 'p:*', 'COUNT', 100);
    expect(scan).toHaveBeenNthCalledWith(2, '7', 'MATCH', 'p:*', 'COUNT', 100);
    expect(unlink).toHaveBeenCalledExactlyOnceWith('p:a', 'p:b');
  });

  it('clear loga o erro do Redis em vez de propagar', async () => {
    const { service, logger } = buildScan(vi.fn().mockRejectedValue(new Error('boom')));

    await expect(service.clear('p')).resolves.toBeUndefined();

    expect(logger.error).toHaveBeenCalledWith(
      { component: 'cache', error: { name: 'Error', message: 'boom' } },
      'Cache clear error',
    );
  });

  it('scanKeys junta as páginas e remove chaves repetidas', async () => {
    const scan = vi
      .fn()
      .mockResolvedValueOnce(['3', ['p:a', 'p:b']])
      .mockResolvedValueOnce(['0', ['p:b', 'p:c']]);
    const { service } = buildScan(scan);

    await expect(service.scanKeys('p')).resolves.toEqual(['p:a', 'p:b', 'p:c']);
  });
});

describe('RedisService.withPrefix', () => {
  it('delega todas as operações com o prefixo e limpa pelo prefixo', async () => {
    const redis = {
      get: vi.fn().mockResolvedValue('1'),
      set: vi.fn().mockResolvedValue('OK'),
      setex: vi.fn().mockResolvedValue('OK'),
      exists: vi.fn().mockResolvedValue(1),
      del: vi.fn().mockResolvedValue(1),
      eval: vi.fn().mockResolvedValue(1),
      scan: vi.fn().mockResolvedValue(['0', []]),
    };
    const logger = { setContext: vi.fn(), error: vi.fn() };
    const scoped = new RedisService(
      redis as unknown as Redis,
      logger as unknown as PinoLogger,
    ).withPrefix('p');

    await scoped.get({ prefix: 'x', key: 'k' });
    await scoped.set({ prefix: 'x', key: 'k', value: 1, ttl: 5 });
    await scoped.setIfAbsent({ prefix: 'x', key: 'k', value: 1 });
    await expect(scoped.exists({ prefix: 'x', key: 'k' })).resolves.toBe(true);
    await expect(scoped.deleteIfEquals({ prefix: 'x', key: 'k', value: 1 })).resolves.toBe(true);
    await scoped.clear('qualquer');

    expect(redis.get).toHaveBeenCalledWith('p:k');
    expect(redis.setex).toHaveBeenCalledWith('p:k', 5, '1');
    expect(redis.set).toHaveBeenCalledWith('p:k', '1', 'NX');
    expect(redis.exists).toHaveBeenCalledWith('p:k');
    expect(redis.eval).toHaveBeenCalledWith(expect.any(String), 1, 'p:k', '1');
    expect(redis.scan).toHaveBeenCalledWith('0', 'MATCH', 'p:*', 'COUNT', 100);
  });
});

describe('RedisService.onApplicationShutdown', () => {
  it('fecha a conexão e registra o sinal', async () => {
    const quit = vi.fn().mockResolvedValue('OK');
    const logger = { setContext: vi.fn(), error: vi.fn(), info: vi.fn() };
    const service = new RedisService({ quit } as unknown as Redis, logger as unknown as PinoLogger);

    await service.onApplicationShutdown('SIGTERM');
    await service.onApplicationShutdown();

    expect(quit).toHaveBeenCalledTimes(2);
    expect(logger.info).toHaveBeenNthCalledWith(
      1,
      { component: 'cache' },
      'Encerrando conexão Redis (SIGTERM)',
    );
    expect(logger.info).toHaveBeenNthCalledWith(
      2,
      { component: 'cache' },
      'Encerrando conexão Redis (shutdown)',
    );
  });
});
