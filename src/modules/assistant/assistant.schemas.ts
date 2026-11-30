import { z } from 'zod';

export const interpretationSchema = z.object({
  intent: z.enum([
    'order_status',
    'order',
    'question',
    'price',
    'handoff',
    'off_topic',
    'offense',
    'other',
  ]),
  products: z.array(z.string()).nullable(),
  quantity: z.number().int().min(1).nullable(),
  payment: z.string().nullable(),
  address: z.string().nullable(),
  newAddress: z.boolean().nullable(),
  topic: z
    .enum(['hours', 'payments', 'general', 'invite', 'capabilities', 'delivery_fee'])
    .nullable(),
  unknownProduct: z.string().nullable(),
  confidence: z.number().min(0).max(1),
});

export const nameReadingSchema = z.object({
  name: z.string().nullable(),
  isPersonName: z.boolean(),
});

export type ParsedInterpretation = z.infer<typeof interpretationSchema>;
