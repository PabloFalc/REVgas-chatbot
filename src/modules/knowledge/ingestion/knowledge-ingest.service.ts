import { Injectable } from '@nestjs/common';
import { createLogger } from '../../../config/plugins/pino.config';
import { KnowledgeIngestError } from '../../../core/errors/knowledge.errors';
import { KNOWLEDGE_VECTOR_DIMENSIONS } from '../../../infra/database/schemas/knowledge/knowledge-chunks.table';
import type { IndexedChunk, KnowledgeDocument, StoredChunk } from '../contracts/knowledge.types';
import { KnowledgeRepository } from '../search/knowledge.repository';
import { chunkDocuments } from './chunker';
import { EmbeddingGateway } from './embedding.gateway';
import { type IngestPlan, planIngest } from './ingest-plan';

export interface IngestReport {
  model: string;
  added: number;
  updated: number;
  unchanged: number;
  removed: number;
}

export interface IngestOptions {
  force?: boolean;
}

const FAKE_MODEL = 'fake';
const INGEST_OPERATION = 'kb-ingest';
const INGEST_TIMEOUT_MS = 30_000;

@Injectable()
export class KnowledgeIngestService {
  private readonly logger = createLogger('Knowledge');

  constructor(
    private readonly repository: KnowledgeRepository,
    private readonly embeddings: EmbeddingGateway,
  ) {}

  async ingest(documents: KnowledgeDocument[], options: IngestOptions = {}): Promise<IngestReport> {
    this.assertTableDimensions();

    const chunks = chunkDocuments(documents);
    if (chunks.length === 0) {
      throw new KnowledgeIngestError('Nenhuma seção encontrada na base');
    }

    const model = this.embeddings.model;
    const dimensions = this.embeddings.dimensions;
    const indexed = await this.repository.listIndex();
    this.assertKeepsLiveVectors(model, indexed, options.force);

    const plan = planIngest(chunks, indexed, model, dimensions);
    const report: IngestReport = { model, ...plan.counts };

    await this.applyPlan(plan, model, dimensions);

    this.logger.info({ component: 'knowledge', ...report }, 'Base ingerida');
    return report;
  }

  private assertTableDimensions(): void {
    if (this.embeddings.dimensions !== KNOWLEDGE_VECTOR_DIMENSIONS) {
      throw new KnowledgeIngestError(
        `O cliente de embedding gera ${this.embeddings.dimensions} dimensões, mas a tabela usa ${KNOWLEDGE_VECTOR_DIMENSIONS}. É preciso uma migration para trocar a dimensão.`,
      );
    }
  }

  private assertKeepsLiveVectors(model: string, indexed: IndexedChunk[], force?: boolean): void {
    const replacesLiveVectors =
      model === FAKE_MODEL && indexed.some(item => item.model !== FAKE_MODEL);
    if (replacesLiveVectors && !force) {
      throw new KnowledgeIngestError(
        'Base indexada com outro modelo; o modo fake substituiria os vetores reais. Use --force para continuar.',
      );
    }
  }

  private async applyPlan(plan: IngestPlan, model: string, dimensions: number): Promise<void> {
    const { changed, remove } = plan;
    if (changed.length === 0 && remove.length === 0) return;

    const vectors =
      changed.length > 0
        ? await this.embeddings.embed(
            changed.map(chunk => chunk.embeddingText),
            INGEST_OPERATION,
            INGEST_TIMEOUT_MS,
          )
        : [];

    const upsert: StoredChunk[] = changed.map((chunk, index) => ({
      key: chunk.key,
      source: chunk.source,
      title: chunk.title,
      content: chunk.content,
      searchText: chunk.searchText,
      hash: chunk.hash,
      model,
      dimensions,
      embedding: vectors[index],
    }));

    await this.repository.apply({ upsert, remove });
  }
}
