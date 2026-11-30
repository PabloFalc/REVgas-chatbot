import { z } from 'zod';
import { emptyAsUndefined } from './empty-as-undefined';

export const storeEnv = {
  VIACEP_MODE: z.preprocess(emptyAsUndefined, z.enum(['live', 'fake']).optional()),
  VIACEP_API_URL: z.preprocess(emptyAsUndefined, z.url().default('https://viacep.com.br/ws')),
  VIACEP_TIMEOUT_MS: z.preprocess(
    emptyAsUndefined,
    z.coerce.number().int().positive().default(5_000),
  ),

  STORE_CITY: z.preprocess(emptyAsUndefined, z.string().min(1).default('Teresina')),
  STORE_STATE: z.preprocess(emptyAsUndefined, z.string().length(2).default('PI')),
  STORE_PHONE: z.preprocess(emptyAsUndefined, z.string().min(1).optional()),
  MVP_NOTICE: z.stringbool().default(true),
};
