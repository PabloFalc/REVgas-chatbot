import { z } from 'zod';
import { emptyAsUndefined } from './empty-as-undefined';

export const whatsappEnv = {
  WHATSAPP_MODE: z.preprocess(emptyAsUndefined, z.enum(['live', 'fake']).optional()),
  WHATSAPP_API_URL: z.preprocess(emptyAsUndefined, z.url().default('https://graph.facebook.com')),
  WHATSAPP_API_VERSION: z.preprocess(
    emptyAsUndefined,
    z
      .string()
      .regex(/^v\d+\.\d+$/)
      .default('v23.0'),
  ),
  WHATSAPP_ACCESS_TOKEN: z.preprocess(emptyAsUndefined, z.string().min(32).optional()),
  WHATSAPP_PHONE_NUMBER_ID: z.preprocess(emptyAsUndefined, z.string().regex(/^\d+$/).optional()),
  WHATSAPP_APP_SECRET: z.preprocess(emptyAsUndefined, z.string().min(32).optional()),
  WHATSAPP_VERIFY_TOKEN: z.preprocess(emptyAsUndefined, z.string().min(16).optional()),
  WHATSAPP_TIMEOUT_MS: z.preprocess(
    emptyAsUndefined,
    z.coerce.number().int().positive().default(10_000),
  ),
  WHATSAPP_ALLOWED_SENDERS: z
    .string()
    .default('')
    .transform(value =>
      value
        .split(',')
        .map(sender => sender.trim())
        .filter(Boolean),
    )
    .pipe(z.array(z.string().regex(/^\d+$/, 'Use só os dígitos do wa_id, ex.: 5586999990000'))),
};
