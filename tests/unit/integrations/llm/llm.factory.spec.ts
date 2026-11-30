import { describe, expect, it, vi } from 'vitest';
import { FakeEmbeddingClient } from 'src/integrations/llm/embedding/fake-embedding.client';
import { OpenAiCompatibleEmbeddingClient } from 'src/integrations/llm/embedding/openai-compatible-embedding.client';
import { FakeLlmClient } from 'src/integrations/llm/fake-llm.client';
import { createEmbeddingClient, createLlmClient } from 'src/integrations/llm/llm.factory';
import { OpenAiCompatibleLlmClient } from 'src/integrations/llm/openai-compatible-llm.client';
import type { EmbeddingConfig } from 'src/integrations/llm/shared/embedding.config';
import type { LlmConfig } from 'src/integrations/llm/shared/llm.config';

const config = (overrides: Partial<LlmConfig> = {}): LlmConfig => ({
  mode: 'fake',
  baseUrl: 'https://llm.test/v1',
  apiKey: 'chave-de-teste',
  model: 'modelo-de-teste',
  timeoutMs: 1000,
  ...overrides,
});

const logger = () => ({ info: vi.fn(), warn: vi.fn() });

describe('createLlmClient', () => {
  it('mode fake → FakeLlmClient', () => {
    expect(createLlmClient(config())).toBeInstanceOf(FakeLlmClient);
  });

  it('mode live → OpenAiCompatibleLlmClient', () => {
    expect(createLlmClient(config({ mode: 'live' }))).toBeInstanceOf(OpenAiCompatibleLlmClient);
  });

  it('fake em produção loga um aviso', () => {
    const log = logger();
    createLlmClient(config(), { logger: log, nodeEnv: 'production' });
    expect(log.warn).toHaveBeenCalledOnce();
  });

  it('fake fora de produção não avisa', () => {
    const log = logger();
    createLlmClient(config(), { logger: log, nodeEnv: 'development' });
    expect(log.warn).not.toHaveBeenCalled();
  });
});

const embeddingConfig = (overrides: Partial<EmbeddingConfig> = {}): EmbeddingConfig => ({
  mode: 'fake',
  baseUrl: 'https://llm.test/v1',
  apiKey: 'chave-de-teste',
  model: 'modelo-emb',
  dimensions: 768,
  batchSize: 16,
  timeoutMs: 1000,
  ...overrides,
});

describe('createEmbeddingClient', () => {
  it("mode fake → FakeEmbeddingClient com model 'fake' e a dimensão configurada", () => {
    const client = createEmbeddingClient(embeddingConfig({ dimensions: 64, model: 'm' }));
    expect(client).toBeInstanceOf(FakeEmbeddingClient);
    expect(client.dimensions).toBe(64);
    expect(client.model).toBe('fake');
  });

  it('mode live → OpenAiCompatibleEmbeddingClient', () => {
    const client = createEmbeddingClient(embeddingConfig({ mode: 'live' }));
    expect(client).toBeInstanceOf(OpenAiCompatibleEmbeddingClient);
    expect(client.model).toBe('modelo-emb');
    expect(client.dimensions).toBe(768);
  });

  it('fake em produção loga um aviso', () => {
    const log = logger();
    createEmbeddingClient(embeddingConfig(), { logger: log, nodeEnv: 'production' });
    expect(log.warn).toHaveBeenCalledOnce();
  });

  it('fake fora de produção não avisa', () => {
    const log = logger();
    createEmbeddingClient(embeddingConfig(), { logger: log, nodeEnv: 'development' });
    expect(log.warn).not.toHaveBeenCalled();
  });
});
