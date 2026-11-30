import { z } from 'zod';
import { emptyAsUndefined } from './empty-as-undefined';

export const serverEnv = {
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().default(3100),
  HOST: z.string().default('0.0.0.0'),
  LOG_LEVEL: z.preprocess(
    emptyAsUndefined,
    z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).optional(),
  ),
  LOG_FILE: z.preprocess(emptyAsUndefined, z.string().min(1).optional()),

  CORS_ORIGIN: z.preprocess(emptyAsUndefined, z.string().min(1).optional()),

  TRUSTED_PROXY: z.preprocess(emptyAsUndefined, z.string().optional()),

  DOC_TOKEN: z.preprocess(emptyAsUndefined, z.string().optional()),

  DATABASE_URL: z.url(),
  METRICS_ENABLED: z.stringbool().default(true),
  METRICS_RETENTION_DAYS: z.coerce.number().int().positive().default(180),
  METRICS_QUEUE_SNAPSHOT_SECONDS: z.coerce.number().int().min(30).default(300),
  DB_POOL_MAX: z.coerce.number().default(20),
  DB_IDLE_TIMEOUT_MS: z.coerce.number().default(30_000),
  DB_CONNECTION_TIMEOUT_MS: z.coerce.number().default(5_000),
  DB_STATEMENT_TIMEOUT_MS: z.coerce.number().default(10_000),

  REDIS_HOST: z.string().default('127.0.0.1'),
  REDIS_PORT: z.coerce.number().default(6379),
  REDIS_PASSWORD: z.preprocess(emptyAsUndefined, z.string().optional()),
  REDIS_TLS: z.stringbool().default(false),
  REDIS_DB: z.coerce.number().int().min(0).max(15).default(0),

  SCHEDULERS_ENABLED: z.stringbool().default(true),
  RATE_LIMIT_ENABLED: z.stringbool().default(true),
  PRESSURE_ENABLED: z.stringbool().default(true),
  PRESSURE_MAX_HEAP_BYTES: z.coerce.number().default(500_000_000),
  PRESSURE_MAX_RSS_BYTES: z.coerce.number().default(800_000_000),
};
