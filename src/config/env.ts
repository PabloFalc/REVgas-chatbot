import 'dotenv/config';
import { z } from 'zod';
import { aiEnv } from './env-schema/ai';
import { deskEnv } from './env-schema/desk';
import { revgasEnv } from './env-schema/revgas';
import { serverEnv } from './env-schema/server';
import { storeEnv } from './env-schema/store';
import { whatsappEnv } from './env-schema/whatsapp';

export const envConfigSchema = z
  .object({
    ...serverEnv,
    ...revgasEnv,
    ...whatsappEnv,
    ...aiEnv,
    ...storeEnv,
    ...deskEnv,
  })
  .refine(value => value.NODE_ENV !== 'production' || !!value.CORS_ORIGIN, {
    path: ['CORS_ORIGIN'],
    message: 'CORS_ORIGIN é obrigatório em produção',
  })
  .refine(value => value.NODE_ENV !== 'production' || !value.CORS_ORIGIN?.includes('*'), {
    path: ['CORS_ORIGIN'],
    message: 'CORS_ORIGIN não pode conter "*" em produção',
  })
  .refine(value => value.NODE_ENV !== 'production' || !!value.REDIS_PASSWORD, {
    path: ['REDIS_PASSWORD'],
    message: 'REDIS_PASSWORD é obrigatório em produção',
  })
  .refine(value => value.NODE_ENV !== 'production' || value.SCHEDULERS_ENABLED, {
    path: ['SCHEDULERS_ENABLED'],
    message: 'SCHEDULERS_ENABLED não pode ser false em produção',
  })
  .refine(value => value.NODE_ENV !== 'production' || value.RATE_LIMIT_ENABLED, {
    path: ['RATE_LIMIT_ENABLED'],
    message: 'RATE_LIMIT_ENABLED não pode ser false em produção',
  })
  .refine(value => value.NODE_ENV !== 'production' || value.PRESSURE_ENABLED, {
    path: ['PRESSURE_ENABLED'],
    message: 'PRESSURE_ENABLED não pode ser false em produção',
  })
  .refine(value => value.REVGAS_MODE !== 'live' || value.REVGAS_ALLOW_LIVE_SALES, {
    path: ['REVGAS_ALLOW_LIVE_SALES'],
    message:
      'REVGAS_MODE=live cria vendas reais na RevGás; confirme com REVGAS_ALLOW_LIVE_SALES=true',
  })
  .refine(
    value =>
      value.NODE_ENV !== 'production' ||
      value.REVGAS_MODE === 'live' ||
      value.WHATSAPP_ALLOWED_SENDERS.length > 0,
    {
      path: ['WHATSAPP_ALLOWED_SENDERS'],
      message:
        'WHATSAPP_ALLOWED_SENDERS é obrigatório em produção com vendas simuladas (REVGAS_MODE hybrid ou fake)',
    },
  );

export const env = envConfigSchema.parse(process.env);

export type Env = z.infer<typeof envConfigSchema>;
