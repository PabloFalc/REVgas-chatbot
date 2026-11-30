import { Logger } from '@nestjs/common';
import type { env as Env } from 'src/config/env';
import type * as RedisClient from 'src/infra/cache/redis.client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Handlers = Record<string, (...args: unknown[]) => void>;

const created = vi.hoisted(() => ({
  instances: [] as Array<{ options: Record<string, unknown>; handlers: Record<string, unknown> }>,
}));

vi.mock('ioredis', () => ({
  default: class FakeRedis {
    handlers: Handlers = {};
    constructor(public options: Record<string, unknown>) {
      created.instances.push(this);
    }
    on(event: string, handler: (...args: unknown[]) => void) {
      this.handlers[event] = handler;
      return this;
    }
  },
}));

const CLIENT_PATH = 'src/infra/cache/redis.client';
const ENV_PATH = 'src/config/env';

async function load(): Promise<typeof RedisClient> {
  vi.resetModules();
  created.instances.length = 0;
  return import(CLIENT_PATH);
}

async function loadEnv(): Promise<{ env: typeof Env }> {
  return import(ENV_PATH);
}

describe('redis()', () => {
  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('cria uma única conexão e a reutiliza', async () => {
    const { redis } = await load();

    const first = redis();
    const second = redis();

    expect(second).toBe(first);
    expect(created.instances).toHaveLength(1);
  });

  it('conecta com host, porta, db e limite de tentativas do ambiente', async () => {
    const { redis } = await load();
    const { env } = await loadEnv();

    redis();

    const [{ options }] = created.instances;
    expect(options).toMatchObject({
      host: env.REDIS_HOST,
      port: env.REDIS_PORT,
      db: env.REDIS_DB,
      maxRetriesPerRequest: 3,
    });
  });

  it.each([
    [false, undefined],
    [true, {}],
  ])('com REDIS_TLS=%s passa tls=%j', async (enabled, expected) => {
    const { redis } = await load();
    const { env } = await loadEnv();
    const original = env.REDIS_TLS;
    try {
      env.REDIS_TLS = enabled;
      redis();
      expect(created.instances[0].options.tls).toEqual(expected);
    } finally {
      env.REDIS_TLS = original;
    }
  });

  it('reconecta com espera de 50 ms por tentativa, no máximo 2 s', async () => {
    const { redis } = await load();
    redis();
    const { retryStrategy } = created.instances[0].options as {
      retryStrategy: (times: number) => number;
    };

    expect(retryStrategy(1)).toBe(50);
    expect(retryStrategy(10)).toBe(500);
    expect(retryStrategy(1000)).toBe(2000);
    expect(Logger.prototype.warn).toHaveBeenCalledWith(
      'Redis retry attempt #1 - reconnecting in 50ms',
    );
  });

  it('registra os eventos de conexão no log', async () => {
    const { redis } = await load();
    redis();
    const handlers = created.instances[0].handlers as Handlers;

    handlers.connect();
    handlers.close();
    handlers.reconnecting();
    handlers.error(new Error('ECONNRESET'));

    expect(Logger.prototype.log).toHaveBeenCalledWith('Redis connected');
    expect(Logger.prototype.warn).toHaveBeenCalledWith('Redis connection closed');
    expect(Logger.prototype.warn).toHaveBeenCalledWith('Redis reconnecting');
    expect(Logger.prototype.error).toHaveBeenCalledWith('ECONNRESET', expect.any(String));
  });

  it('o provider do Nest entrega a mesma conexão', async () => {
    const { redis, redisClient, REDIS } = await load();

    expect(redisClient.provide).toBe(REDIS);
    expect(redisClient.useFactory()).toBe(redis());
  });
});
