import { Module } from '@nestjs/common';
import { env } from '../../config/env';
import { DatabaseModule } from '../../infra/database/database.module';
import { LlmModule } from '../../integrations/llm/llm.module';
import { AnswerGateway } from './answer/answer.gateway';
import { EmbeddingGateway } from './ingestion/embedding.gateway';
import { KnowledgeIngestService } from './ingestion/knowledge-ingest.service';
import { KNOWLEDGE_CONFIG, resolveKnowledgeConfig } from './knowledge.config';
import { KnowledgeService } from './knowledge.service';
import { KnowledgeRepository } from './search/knowledge.repository';

@Module({
  imports: [DatabaseModule, LlmModule],
  providers: [
    KnowledgeRepository,
    EmbeddingGateway,
    AnswerGateway,
    KnowledgeIngestService,
    KnowledgeService,
    { provide: KNOWLEDGE_CONFIG, useFactory: () => resolveKnowledgeConfig(env) },
  ],
  exports: [KnowledgeIngestService, KnowledgeService],
})
export class KnowledgeModule {}
