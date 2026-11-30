import { Module } from '@nestjs/common';
import { CacheModule } from 'src/infra/cache/cache.module';
import { ChatwootModule } from 'src/integrations/chatwoot/chatwoot.module';
import { LlmModule } from 'src/integrations/llm/llm.module';
import { RevgasModule } from 'src/integrations/revgas/revgas.module';
import { ViacepModule } from 'src/integrations/viacep/viacep.module';
import { WhatsappModule } from 'src/integrations/whatsapp/whatsapp.module';
import { AddressModule } from '../address/address.module';
import { AssistantModule } from '../assistant/assistant.module';
import { CatalogModule } from '../catalog/catalog.module';
import { CustomerModule } from '../customer/customer.module';
import { HandoffModule } from '../handoff/handoff.module';
import { KnowledgeModule } from '../knowledge/knowledge.module';
import { MetricsModule } from '../metrics/metrics.module';
import { OrderModule } from '../order/order.module';
import { ConversationController } from './conversation.controller';
import { ConversationService } from './conversation.service';
import { DeskEventsService } from './desk/desk-events.service';
import { DeskWebhookController } from './desk/desk-webhook.controller';
import { FlowToolsService } from './flow-tools/flow-tools';
import { MessagingGateway } from './messaging.gateway';
import { ReminderScheduler } from './reminder.scheduler';
import { ConversationRepository } from './state/conversation.repository';

@Module({
  imports: [
    WhatsappModule,
    CacheModule,
    CustomerModule,
    CatalogModule,
    OrderModule,
    AddressModule,
    AssistantModule,
    RevgasModule,
    LlmModule,
    ViacepModule,
    HandoffModule,
    ChatwootModule,
    KnowledgeModule,
    MetricsModule,
  ],
  controllers: [ConversationController, DeskWebhookController],
  providers: [
    ConversationService,
    DeskEventsService,
    ConversationRepository,
    MessagingGateway,
    FlowToolsService,
    ReminderScheduler,
  ],
})
export class ConversationModule {}
