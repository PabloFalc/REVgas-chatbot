import { Module } from '@nestjs/common';
import { CacheModule } from '../../infra/cache/cache.module';
import { LlmModule } from '../../integrations/llm/llm.module';
import { AiUsageRepository } from './ai-usage.repository';
import { AssistantGateway } from './assistant.gateway';

@Module({
  imports: [LlmModule, CacheModule],
  providers: [AssistantGateway, AiUsageRepository],
  exports: [AssistantGateway, AiUsageRepository],
})
export class AssistantModule {}
