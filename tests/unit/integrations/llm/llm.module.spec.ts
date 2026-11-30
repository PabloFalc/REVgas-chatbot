import { Test } from '@nestjs/testing';
import {
  EMBEDDING_CLIENT,
  type EmbeddingClient,
} from 'src/integrations/llm/embedding/embedding.client';
import { LLM_CLIENT, type LlmClient } from 'src/integrations/llm/llm.client';
import { LlmModule } from 'src/integrations/llm/llm.module';
import { describe, expect, it } from 'vitest';

describe('LlmModule', () => {
  it('resolve LLM_CLIENT', async () => {
    const moduleRef = await Test.createTestingModule({ imports: [LlmModule] }).compile();
    const client = moduleRef.get<LlmClient>(LLM_CLIENT);
    expect(typeof client.generateText).toBe('function');
    expect(typeof client.generateObject).toBe('function');
  });

  it('resolve EMBEDDING_CLIENT', async () => {
    const moduleRef = await Test.createTestingModule({ imports: [LlmModule] }).compile();
    const client = moduleRef.get<EmbeddingClient>(EMBEDDING_CLIENT);
    expect(typeof client.embed).toBe('function');
    expect(client.dimensions).toBeGreaterThan(0);
  });
});
