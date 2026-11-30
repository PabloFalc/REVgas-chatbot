import type { PinoLogger } from 'nestjs-pino';
import type { RedisService } from 'src/infra/cache/redis.service';
import { FakeWhatsappClient } from 'src/integrations/whatsapp/fake-whatsapp.client';
import { parseWebhook } from 'src/integrations/whatsapp/webhook/webhook.parser';
import { ConversationService } from 'src/modules/conversation/conversation.service';
import type { OrderState } from 'src/modules/conversation/flow/flow.types';
import { msg } from 'src/modules/conversation/flow/messages/messages';
import type { FlowToolsService } from 'src/modules/conversation/flow-tools/flow-tools';
import { MessagingGateway } from 'src/modules/conversation/messaging.gateway';
import {
  ConversationRepository,
  LOCK_PREFIX,
} from 'src/modules/conversation/state/conversation.repository';
import type {
  DeskMirrorService,
  ForwardResult,
} from 'src/modules/handoff/desk/desk-mirror.service';
import type { EmergencyResult, HandoffService } from 'src/modules/handoff/handoff.service';
import type { BotEventsRepository } from 'src/modules/metrics/bot-events.repository';
import { describe, expect, it, vi } from 'vitest';
import { createFakeCache } from '../../../support/infra/cache/testing/fake-cache';
import { webhookPayload } from '../../../support/integrations/whatsapp/testing/webhook.testing';
import { createFakeTools } from '../../../support/modules/conversation/flow/testing/fake-tools';
import { mockOf } from '../../../support/testing/mock-of';

const PHONE = '5586999991234';
const SALE_ID = 4521;

const address = {
  street: 'Rua das Flores',
  number: '120',
  neighborhood: 'Centro',
  city: 'Teresina',
  state: 'PI',
};

const summary: OrderState = {
  step: 'summary',
  revision: 1,
  purchaseStarted: true,
  customer: { id: 1, name: 'Maria da Silva', tagId: null },
  addresses: [address],
  address,
  product: { id: 1, name: 'Botijão P13' },
  quantity: 1,
  payment: { type: 'PIX', label: 'Pix' },
  quote: { unitPrice: 110, total: 110 },
};

const confirmHook = (id: string) =>
  webhookPayload({
    messages: [
      {
        from: PHONE,
        id,
        timestamp: '1760000000',
        type: 'interactive',
        interactive: {
          type: 'button_reply',
          button_reply: { id: 'summary:confirm:1', title: 'x' },
        },
      },
    ],
  });

function setup() {
  const cache = createFakeCache();
  const logger = {
    setContext: vi.fn(),
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  };
  const repository = new ConversationRepository(
    cache as unknown as RedisService,
    logger as unknown as PinoLogger,
  );
  const sales: unknown[] = [];
  const flowTools = mockOf<FlowToolsService>()({
    forPhone: vi.fn(() =>
      createFakeTools({
        createSale: async sale => {
          sales.push(sale);
          return SALE_ID;
        },
      }),
    ),
  });
  const handoff = mockOf<HandoffService>()({
    routeFor: vi.fn(async () => 'bot' as 'bot' | 'queued' | 'agent'),
    flagEmergency: vi.fn(async () => 'delivered' as EmergencyResult),
    registerQueueReply: vi.fn(async () => 1),
    canLeaveQueue: vi.fn(async () => true),
    leaveQueue: vi.fn(async () => 'left' as 'left' | 'kept' | 'not_queued'),
    noteWindowClosedFor: vi.fn(async () => undefined),
    notePendingSale: vi.fn(async () => true),
  });
  const mirror = mockOf<DeskMirrorService>()({
    forwardToAgent: vi.fn(async () => 'delivered' as ForwardResult),
    recordTurn: vi.fn(async () => undefined),
    mirrorOutgoing: vi.fn(async () => undefined),
  });
  const events = mockOf<BotEventsRepository>()({ record: vi.fn() });
  const whatsapp = new FakeWhatsappClient();
  const service = new ConversationService(
    repository,
    new MessagingGateway(whatsapp),
    flowTools,
    handoff,
    mirror,
    logger as unknown as PinoLogger,
    events,
  );
  return { service, repository, cache, whatsapp, sales, logger };
}

describe('jornada da venda com falhas depois da criação no ERP', () => {
  it('WhatsApp rejeita a confirmação e a liberação do lock falha: uma venda só e sem aviso de instabilidade', async () => {
    const { service, repository, cache, whatsapp, sales, logger } = setup();
    await repository.saveOrder(PHONE, summary);
    whatsapp.failNext('rejected');
    vi.spyOn(cache, 'deleteIfEquals').mockRejectedValue(new Error('falha sintética ao soltar'));

    await service.handle(parseWebhook(confirmHook('wamid.JOURNEY1')));

    expect(sales).toHaveLength(1);
    expect(JSON.stringify(whatsapp.sent)).not.toContain(msg.unavailable);
    expect(JSON.stringify(logger.error.mock.calls)).toContain('Falha ao liberar o lock');
    await expect(cache.exists({ prefix: LOCK_PREFIX, key: PHONE })).resolves.toBe(true);
  });
});
