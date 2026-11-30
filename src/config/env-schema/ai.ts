import { z } from 'zod';
import { emptyAsUndefined } from './empty-as-undefined';

export const aiEnv = {
  LLM_MODE: z.preprocess(emptyAsUndefined, z.enum(['live', 'fake']).optional()),
  LLM_API_URL: z.preprocess(
    emptyAsUndefined,
    z.url().default('https://generativelanguage.googleapis.com/v1beta/openai'),
  ),
  LLM_API_KEY: z.preprocess(emptyAsUndefined, z.string().optional()),
  LLM_MODEL: z.preprocess(emptyAsUndefined, z.string().min(1).default('gemini-3.5-flash')),
  LLM_TIMEOUT_MS: z.preprocess(emptyAsUndefined, z.coerce.number().int().positive().default(8_000)),

  EMBEDDING_API_URL: z.preprocess(emptyAsUndefined, z.url().optional()),
  EMBEDDING_API_KEY: z.preprocess(emptyAsUndefined, z.string().optional()),
  EMBEDDING_MODEL: z.preprocess(
    emptyAsUndefined,
    z.string().min(1).default('gemini-embedding-001'),
  ),
  EMBEDDING_DIMENSIONS: z.preprocess(
    emptyAsUndefined,
    z.coerce.number().int().positive().default(768),
  ),
  EMBEDDING_BATCH_SIZE: z.preprocess(
    emptyAsUndefined,
    z.coerce.number().int().min(1).max(100).default(16),
  ),

  AI_CALLS_PER_PHONE_HOUR: z.preprocess(
    emptyAsUndefined,
    z.coerce.number().int().min(1).default(30),
  ),

  KNOWLEDGE_DIR: z.preprocess(emptyAsUndefined, z.string().min(1).default('knowledge/base')),
  KNOWLEDGE_TOP_K: z.preprocess(
    emptyAsUndefined,
    z.coerce.number().int().min(1).max(10).default(3),
  ),
  KNOWLEDGE_MIN_SIMILARITY: z.preprocess(
    emptyAsUndefined,
    z.coerce.number().min(0).max(1).default(0.7),
  ),
  KNOWLEDGE_MIN_SIMILARITY_TEXT: z.preprocess(
    emptyAsUndefined,
    z.coerce.number().min(0).max(1).default(0.6),
  ),
};
